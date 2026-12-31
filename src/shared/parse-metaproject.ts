/** Lossless assignment edits for single-document YAML whose root is a block mapping. */
import { isMap, isScalar, LineCounter, parseAllDocuments, type Pair } from 'yaml';
import { remoteProjectId, remoteProjectUid, type RemoteProjectId, type RemoteProjectRef } from './metaproject-contract';

export interface MetaprojectLink {
  projectId: string | null;
  boardUrl: string | null;
}

const KEY_RE = /^\s*([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*?)\s*(?:#.*)?$/;

function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Forgiving legacy display extractor; never use it to authorize an assignment edit. */
export function parseMetaproject(text: string): MetaprojectLink {
  let projectId: string | null = null;
  let boardUrl: string | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const m = KEY_RE.exec(rawLine);
    if (!m?.[1]) continue;
    const key = m[1].toLowerCase();
    const value = unquote(m[2] ?? '');
    if (!value) continue;
    if (key === 'project_id')      projectId = value;
    else if (key === 'board_url')  boardUrl = value;
  }
  return { projectId, boardUrl };
}

type Field = 'project_id' | 'metaproject_origin';
type Entry = { field: Field; index: number; prefix: string; value: string; quote: string; suffix: string };
type AssignmentLink = { id: RemoteProjectRef; origin: string };
interface AssignmentDocument {
  readonly projectId: RemoteProjectRef | null;
  readonly origin: string | null;
  readonly entries: readonly Entry[];
  readonly lines: readonly string[];
  readonly bom: string;
}
const rootKey = /^([a-zA-Z_][a-zA-Z0-9_-]*):(?:[ \t]+|$)/;

/** Canonicalize supported legacy prefixes and safe positive decimal IDs. */
export function parseRemoteProjectId(input: string): RemoteProjectId | null {
  const match = /^(?:[A-Za-z]+-)?([0-9]+)$/.exec(input);
  if (!match) return null;
  const result = remoteProjectId.safeParse(Number(match[1]));
  return result.success ? result.data : null;
}

/** What a link can name: a number from the current server or a text id from the new one. */
function parseRemoteProjectRef(input: string): RemoteProjectRef | null {
  return remoteProjectUid.safeParse(input).data ?? parseRemoteProjectId(input);
}

function fieldOf(key: string): Field | null {
  const lower = key.toLowerCase();
  return lower === 'project_id' || lower === 'metaproject_origin' ? lower : null;
}

function readEntry(field: Field, index: number, prefix: string, remaining: string): Entry | null {
  const parts = /^(?:(["'])([^"'\\\s]+)\1|([^"'\\\s]+))([ \t]*(?:[ \t]#.*)?)$/.exec(remaining);
  const value = parts?.[2] ?? parts?.[3];
  if (!value || /^[!&*|>@`{}[\],#%?:]/.test(value)) return null;
  return { field, index, prefix, value, quote: parts?.[1] ?? '', suffix: parts?.[4] ?? '' };
}

/** An assignment field must be a plain root key at column 1 with a single-line scalar value on the same line. */
function rootEntry(pair: Pair, field: Field, lines: readonly string[], counter: LineCounter): Entry | null {
  const { key, value } = pair;
  if (!isScalar(key) || key.type !== 'PLAIN' || !key.range || key.anchor || key.tag) return null;
  if (!isScalar(value) || !value.range || value.anchor || value.tag) return null;
  if (!['PLAIN', 'QUOTE_DOUBLE', 'QUOTE_SINGLE'].includes(value.type ?? '')) return null;
  const at = counter.linePos(key.range[0]);
  if (at.col !== 1 || counter.linePos(value.range[1]).line !== at.line) return null;
  const index = at.line - 1;
  const line = (lines[index] ?? '').replace(/\r?\n$/, '');
  const match = rootKey.exec(line);
  if (!match || match[1] !== key.source) return null;
  return readEntry(field, index, match[0], line.slice(match[0].length));
}

/**
 * A real YAML parser checks the whole document, so lists, flow collections, block scalars and
 * nested data are accepted when well formed. Only root-level fields we can place exactly are edited.
 */
function assignmentEntries(text: string, lines: readonly string[]): Entry[] | null {
  // Directives and explicit document ends would make appended lines land outside the document.
  if (/^(?:\.\.\.|%)/m.test(text)) return null;
  const counter = new LineCounter();
  const parsed = parseAllDocuments(text, { lineCounter: counter, uniqueKeys: true, strict: true, prettyErrors: false });
  if (!Array.isArray(parsed) || parsed.length > 1) return null;
  const doc = parsed[0];
  if (!doc) return [];
  if (doc.errors.length || doc.warnings.length) return null;
  const root = doc.contents;
  if (root === null) return [];
  if (!isMap(root) || root.flow || root.anchor || root.tag) return null;
  const entries: Entry[] = [];
  const seen = new Set<Field>();
  for (const pair of root.items) {
    const key = pair.key;
    // Merge keys and non-scalar keys could smuggle in a root project_id the line edit cannot see.
    if (!isScalar(key) || key.value === '<<') return null;
    const field = typeof key.value === 'string' ? fieldOf(key.value) : null;
    if (!field) continue;
    if (seen.has(field)) return null;
    seen.add(field);
    const entry = rootEntry(pair, field, lines, counter);
    if (!entry) return null;
    entries.push(entry);
  }
  return entries;
}

/** Validate the whole document, including unchanged nested data, before exposing editable bytes. */
export function parseAssignmentDocument(input: string): AssignmentDocument | null {
  const bom = input.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = input.slice(bom.length);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u2028\u2029\uFEFF]|\r(?!\n)/.test(text)) return null;
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const entries = assignmentEntries(text, lines);
  if (!entries) return null;
  const sourceId = entries.find(entry => entry.field === 'project_id');
  const origin = entries.find(entry => entry.field === 'metaproject_origin')?.value ?? null;
  const projectId = sourceId ? parseRemoteProjectRef(sourceId.value) : null;
  if ((sourceId || origin) && projectId === null) return null;
  return { lines, entries, origin, projectId, bom };
}

/** Replace/remove just the two assignment fields, retaining unrelated bytes and comment text. */
export function editMetaprojectAssignment(doc: AssignmentDocument, link: AssignmentLink | null): string {
  const lines = [...doc.lines];
  const newline = lines.find(line => line.endsWith('\n'))?.endsWith('\r\n') ? '\r\n' : '\n';
  for (const entry of doc.entries) editAssignmentLine(lines, entry, link);
  const base = lines.join('');
  if (!link) return doc.bom + base;
  const missing = [`project_id: ${link.id}`, `metaproject_origin: ${link.origin}`].filter((_, index) =>
    !doc.entries.some(entry => entry.field === (index === 0 ? 'project_id' : 'metaproject_origin')));
  if (!missing.length) return doc.bom + base;
  return doc.bom + base + (base && !base.endsWith('\n') ? newline : '') + missing.join(newline) + newline;
}

function editAssignmentLine(lines: string[], entry: Entry, link: AssignmentLink | null): void {
  const ending = /\r?\n$/.exec(lines[entry.index] ?? '')?.[0] ?? '';
  if (link) {
    const value = entry.field === 'project_id' ? link.id : link.origin;
    lines[entry.index] = `${entry.prefix}${entry.quote}${value}${entry.quote}${entry.suffix}${ending}`;
    return;
  }
  const comment = entry.suffix.trimStart();
  lines[entry.index] = comment ? `${comment}${ending}` : '';
}
