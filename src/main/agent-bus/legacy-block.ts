/**
 * Finds and removes an old `# metaide-chat-bus@vN` block in a project's CLAUDE.md or AGENTS.md. The
 * block runs from the first marker line to the end of the file, because metaIDE always wrote it last.
 * It is removable only when that text matches, CRLF normalised to LF for the comparison alone, a block
 * some metaIDE version wrote; removal writes back the bytes before the marker untouched. File access
 * goes through an injected filesystem and is limited to `<project>/CLAUDE.md` and `<project>/AGENTS.md`.
 */
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LEGACY_BLOCKS } from './legacy-blocks';

/** The two project files metaIDE ever wrote a block into. */
export type LegacyFile = 'CLAUDE.md' | 'AGENTS.md';

/** Checked in this order when a project opens. */
export const LEGACY_FILES: readonly LegacyFile[] = ['CLAUDE.md', 'AGENTS.md'];

/** Files larger than this are never read; metaIDE never produced one. */
export const MAX_LEGACY_FILE_BYTES = 1024 * 1024;

/** What a file holds: no block, a block metaIDE wrote (with where it starts), or one changed since. */
export type LegacyBlockState =
  | { kind: 'none' }
  | { kind: 'edited' }
  | { kind: 'removable'; versions: number[]; prefixBytes: number };

/** Result of a removal attempt, shaped like the `agent-bus:legacy-remove` response. */
export type LegacyRemoveResult = { removed: true } | { removed: false; reason: 'edited' | 'missing' };

/** The filesystem the IO helpers use; `read` returns null for a missing, unreadable or oversized file. */
export interface LegacyBlockFs {
  read(path: string): Promise<Buffer | null>;
  write(path: string, data: Uint8Array): Promise<void>;
}

const MARKER_LINE = /(^|\n)# metaide-chat-bus@v\d+[ \t]*\r?(?=\n|$)/;

const KNOWN_TAILS: ReadonlyArray<{ versions: number[]; text: string }> = [
  ...LEGACY_BLOCKS.map((b) => ({ versions: [b.version], text: b.text })),
  // The v2 writer had no upgrade path, so it appended its block after an existing v1 block.
  { versions: [1, 2], text: `${LEGACY_BLOCKS[0]!.text}\n${LEGACY_BLOCKS[1]!.text}` },
];

/** Classifies raw file bytes; the prefix length is in bytes so removal never re-encodes anything. */
export function classifyLegacyBlock(content: Buffer): LegacyBlockState {
  const text = content.toString('utf8');
  const match = MARKER_LINE.exec(text);
  if (!match) return { kind: 'none' };
  const tail = text.slice(match.index + match[1]!.length);
  const normalised = tail.replace(/\r\n/g, '\n');
  const known = KNOWN_TAILS.find((t) => t.text === normalised);
  const tailBytes = Buffer.from(tail, 'utf8');
  const prefixBytes = content.length - tailBytes.length;
  if (!known || prefixBytes < 0 || !content.subarray(prefixBytes).equals(tailBytes)) return { kind: 'edited' };
  return { kind: 'removable', versions: [...known.versions], prefixBytes };
}

/** The file bytes with the block removed, or null when there is no removable block. */
export function stripLegacyBlock(content: Buffer): Buffer | null {
  const state = classifyLegacyBlock(content);
  return state.kind === 'removable' ? content.subarray(0, state.prefixBytes) : null;
}

/** Runtime guard for an untrusted file name from IPC: exactly one of the two names, nothing else. */
export function isLegacyFile(file: unknown): file is LegacyFile {
  return file === 'CLAUDE.md' || file === 'AGENTS.md';
}

function legacyPath(projectPath: string, file: LegacyFile): string {
  if (!isLegacyFile(file)) throw new Error('legacy block: unsupported file name');
  return join(projectPath, file);
}

/** Reads `<project>/<file>` and classifies it; a missing file has no block. */
export async function inspectLegacyFile(fs: LegacyBlockFs, projectPath: string, file: LegacyFile): Promise<LegacyBlockState> {
  const content = await fs.read(legacyPath(projectPath, file));
  return content ? classifyLegacyBlock(content) : { kind: 'none' };
}

/** Re-classifies the file now and, only when the block is an exact match, writes back its prefix. */
export async function removeLegacyBlockFile(fs: LegacyBlockFs, projectPath: string, file: LegacyFile): Promise<LegacyRemoveResult> {
  const path = legacyPath(projectPath, file);
  const content = await fs.read(path);
  const state = content ? classifyLegacyBlock(content) : { kind: 'none' as const };
  if (state.kind === 'none') return { removed: false, reason: 'missing' };
  if (state.kind === 'edited') return { removed: false, reason: 'edited' };
  await fs.write(path, content!.subarray(0, state.prefixBytes));
  return { removed: true };
}

/** Node-backed filesystem; writes in place so the file keeps its mode, inode and any symlink. */
export const nodeLegacyFs: LegacyBlockFs = {
  async read(path) {
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size > MAX_LEGACY_FILE_BYTES) return null;
      return await readFile(path);
    } catch {
      return null;
    }
  },
  async write(path, data) {
    await writeFile(path, data);
  },
};
