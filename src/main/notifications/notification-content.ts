/**
 * Wording for Claude and command notifications: which project and tab, what happened, and a useful
 * detail (the tool Claude wants to use, or the first line of its reply). Pure: no IO, no clock.
 */

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
const MAX_DETAIL_CHARS = 160;

/** Collapses whitespace, drops control characters and cuts to `max` code points with an ellipsis. */
export function oneLine(text: string, max = MAX_DETAIL_CHARS): string {
  const clean = text.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : clean;
}

/** Where a shell sits among its project's open tabs. */
export interface ShellTab {
  /** 1-based position in the project's tab bar. */
  position: number;
  /** Number of open tabs in the project. */
  count: number;
  /** The tab's label, e.g. "Claude" or "Terminal". */
  label: string;
  /** Claude's name for the session in this tab (e.g. "Fix PR conflicts"), when known. */
  sessionName?: string | null;
}

const MAX_SESSION_NAME_CHARS = 60;

/**
 * "RoadCover (Fix PR conflicts)" when the tab's session name is known, otherwise "RoadCover" for a
 * project's only tab and "RoadCover (tab 2)" when several are open.
 */
export function noticePlace(projectName: string, tab: ShellTab | null): string {
  const name = tab?.sessionName ? oneLine(tab.sessionName, MAX_SESSION_NAME_CHARS) : '';
  if (name) return `${projectName} (${name})`;
  return tab && tab.count > 1 ? `${projectName} (tab ${tab.position})` : projectName;
}

/** Formats a duration as `42s`, `4m 12s` or `1h 5m`. */
export function formatDuration(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${secs % 60}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

/** Title headline for a needs-input notification, by Claude's notification type. */
export function needsInputHeadline(notificationType: string | null): string {
  if (notificationType === 'permission_prompt') return 'Claude needs permission';
  if (notificationType === 'elicitation_dialog' || notificationType === 'elicitation_url_dialog') return 'Claude has a question';
  return 'Claude needs your input';
}

/** Title tail for a finished turn: its duration when known, else null (the title is just the place). */
export function finishedHeadline(durationMs: number | null): string | null {
  return durationMs === null ? null : formatDuration(durationMs);
}

/** The last path segments of a file path, so long absolute paths stay readable. */
function shortPath(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length <= 2 ? parts.join('/') : `…/${parts.slice(-2).join('/')}`;
}

/** "mcp__github__create_issue" → "github: create issue". */
function toolDisplayName(toolName: string): string {
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(toolName);
  if (mcp) return `${mcp[1]}: ${mcp[2]!.replace(/_/g, ' ')}`;
  return toolName;
}

/**
 * What Claude is asking to do, from the tool it was about to use, e.g. "Wants to run: npm test" or
 * "Wants to edit: src/app.ts". Null when there is no tool to describe.
 */
export function toolRequest(toolName: string | null, target: string | null): string | null {
  if (!toolName) return null;
  const t = target ? oneLine(target) : '';
  switch (toolName) {
    case 'Bash': case 'PowerShell': return t ? `Wants to run: ${t}` : 'Wants to run a command';
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return t ? `Wants to edit: ${shortPath(t)}` : 'Wants to edit a file';
    case 'Write': return t ? `Wants to write: ${shortPath(t)}` : 'Wants to write a file';
    case 'Read': return t ? `Wants to read: ${shortPath(t)}` : 'Wants to read a file';
    case 'WebFetch': return t ? `Wants to open: ${t}` : 'Wants to open a web page';
    case 'WebSearch': return t ? `Wants to search the web for: ${t}` : 'Wants to search the web';
    default: return `Wants to use ${oneLine(toolDisplayName(toolName), 60)}${t ? `: ${t}` : ''}`;
  }
}

/** Strips light Markdown so a reply line reads as plain text. */
function plainText(line: string): string {
  return line
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '')
    .replace(/\*\*|__|`+/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}

/** The first meaningful line of a reply (skipping code fences and blank lines), as plain text. */
export function firstReplyLine(text: string): string | null {
  let inFence = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const line = oneLine(plainText(raw));
    if (line.replace(/[\s|:\-–—]/g, '') !== '') return line;
  }
  return null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * The text of Claude's last main-thread reply in a transcript tail (JSONL, may start mid-line),
 * or null. Tool-use-only and subagent turns are skipped.
 */
export function lastReplyText(jsonlTail: string): string | null {
  const lines = jsonlTail.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line.includes('"assistant"') || !line.includes('"text"')) continue;
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { continue; }
    if (!isRecord(raw) || raw.type !== 'assistant' || raw.isSidechain === true || !isRecord(raw.message)) continue;
    const content = raw.message.content;
    const parts = Array.isArray(content) ? content : [];
    const text = parts
      .filter((p): p is { type: 'text'; text: string } => isRecord(p) && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n')
      .trim();
    if (text) return text;
  }
  return null;
}
