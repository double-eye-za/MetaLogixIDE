/** Converts confirmed Claude notification history into OS alerts without reading dot state. */
import { classifyHookEvent, type HookEvent } from '@main/claude-hooks/hook-event';
import type { ShellKey } from '@main/claude-hooks/session-registry';
import type { AppliedHook } from './claude-hook-history';
import type { AgentState } from '@shared/agent-state';
import type { NotificationHandle, NotificationsPort } from './os-notifications';
import type { MissedNoticeDraft } from './missed-notices';
import {
  finishedHeadline, firstReplyLine, needsInputHeadline, noticePlace, toolRequest, type ShellTab,
} from './notification-content';

/** The two toggles the notifier reads. */
export type ClaudeNotifyToggle = 'notify_claude_needs_input' | 'notify_claude_finished';

/** A classified notification, as a paired machine receives it. */
export interface ClaudeNotice {
  kind: 'needs-input' | 'finished';
  body: string;
}

/** The setting that enables notices of this kind, here or on the machine that receives them. */
export function toggleFor(kind: ClaudeNotice['kind']): ClaudeNotifyToggle {
  return kind === 'needs-input' ? 'notify_claude_needs_input' : 'notify_claude_finished';
}

/** Injected ports. `forward` returns true once the fleet's active IDE instance took the notice, which skips the local one. */
export interface ClaudeNotifierDeps {
  forward: (shell: ShellKey, notice: ClaudeNotice) => boolean;
  notifications: NotificationsPort;
  isViewing: (shell: ShellKey) => boolean;
  navigate: (shell: ShellKey) => void;
  settings: { get(key: ClaudeNotifyToggle): boolean };
  projectName: (projectId: number) => string | null;
  /** The shell's tab position and label; omitted or null leaves the tab out of the title. */
  shellTab?: (shell: ShellKey) => ShellTab | null;
  /** First text of Claude's last reply in the transcript; omitted or null uses the fixed finished body. */
  lastReply?: (transcriptPath: string) => Promise<string | null>;
  /** The missed-notices inbox: notices raised here while the shell was not on screen are kept until seen. */
  missed?: { record(draft: MissedNoticeDraft): void; dismiss(shell: ShellKey): unknown };
  /** Whether needs-input pop-ups stay on screen until dismissed; omitted means no. */
  stickyNeedsInput?: () => boolean;
  /** Clock for turn durations; defaults to `Date.now`. */
  now?: () => number;
}

/** What a notice is about, for its title. */
interface NoticeDraft extends ClaudeNotice {
  /** What follows the place in the title, separator included ("— Claude needs permission", "· 2m 38s"); empty for none. */
  headline: string;
}

const MAX_BODY_CHARS = 200;
const NEEDS_INPUT_FALLBACK = 'Claude needs your input';
const FINISHED_BODY = 'Claude finished and is waiting for you';
/** A tool request older than this is not attributed to a permission prompt. */
const TOOL_FRESH_MS = 2 * 60_000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

const shellKeyString = (shell: ShellKey): string => `${shell.projectId}:${shell.shellIndex}`;

function needsInputBody(message: string | null): string {
  const clean = (message ?? '').replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  if (clean === '') return NEEDS_INPUT_FALLBACK;
  return Array.from(clean).slice(0, MAX_BODY_CHARS).join('');
}

function isFinishedTurn(event: HookEvent, from: AgentState, to: AgentState): boolean {
  return event.backgroundTaskCount === 0 && from === 'busy' && to === 'idle';
}

interface ShellTurn {
  startedAt: number | null;
  tool: { name: string; target: string | null; at: number } | null;
}

/** Shows Claude needs-input / finished notifications; see the module docblock. */
export class ClaudeNotifier {
  private readonly outstanding = new Map<string, NotificationHandle>();

  constructor(private readonly deps: ClaudeNotifierDeps) {}

  private readonly turns = new Map<string, ShellTurn>();

  /** Processes an authenticated hook independently of screen-based status. */
  handle(applied: AppliedHook): void {
    const { hook } = applied;
    this.track(applied);
    const draft = this.draftFor(applied);
    if (!draft) return;
    const path = hook.event.transcriptPath;
    if (draft.kind === 'finished' && path && this.deps.lastReply) {
      // The reply line is worth a short wait; the notice still goes out if the read fails.
      void this.deps.lastReply(path)
        .then((reply) => (reply ? firstReplyLine(reply) : null))
        .catch(() => null)
        .then((line) => this.deliver(hook.shell, line ? { ...draft, body: line } : draft));
      return;
    }
    this.deliver(hook.shell, draft);
  }

  private deliver(shell: ShellKey, draft: NoticeDraft): void {
    const content: ClaudeNotice = { kind: draft.kind, body: draft.body };
    // The IDE instance in use gets the notice, under its own toggles and its own view. Only when that is
    // this machine do the local toggles and the local view apply: an unattended machine often still has
    // the shell on screen in a focused window, and that must not swallow the notice.
    if (this.deps.forward(shell, content)) return;
    if (!this.deps.settings.get(toggleFor(content.kind))) return;
    // A notice for a shell on screen needs no toast and nothing to catch up on.
    if (this.deps.isViewing(shell)) return;
    this.record(shell, draft);
    if (!this.deps.notifications.isSupported()) return;
    this.show(shell, draft.headline, content.body, content.kind === 'needs-input' && (this.deps.stickyNeedsInput?.() ?? false));
  }

  /** Keeps the notice in the missed-notices inbox, labelled with the shell's project and tab. */
  private record(shell: ShellKey, draft: NoticeDraft): void {
    if (!this.deps.missed) return;
    const projectName = this.deps.projectName(shell.projectId) ?? `#${shell.projectId}`;
    const tab = this.deps.shellTab?.(shell) ?? null;
    this.deps.missed.record({
      projectId: shell.projectId, shellIndex: shell.shellIndex, projectName,
      place: noticePlace(projectName, tab), tabLabel: tab?.label ?? null,
      kind: draft.kind, headline: draft.headline, body: draft.body,
    });
  }

  /** Remembers when the shell's turn started and the last tool Claude reached for. */
  private track({ hook: { shell, event } }: AppliedHook): void {
    const key = shellKeyString(shell);
    const now = (this.deps.now ?? Date.now)();
    const turn = this.turns.get(key) ?? { startedAt: null, tool: null };
    if (event.hookEventName === 'UserPromptSubmit') { turn.startedAt = now; turn.tool = null; }
    if (event.hookEventName === 'PreToolUse' && event.toolName) turn.tool = { name: event.toolName, target: event.toolTarget, at: now };
    this.turns.set(key, turn);
  }

  private draftFor(applied: AppliedHook): NoticeDraft | null {
    const { hook: { shell, event }, from, to } = applied;
    const kind = classifyHookEvent(event);
    const turn = this.turns.get(shellKeyString(shell));
    if (kind === 'needs-input' && to === 'blocked') {
      const now = (this.deps.now ?? Date.now)();
      const tool = turn?.tool && now - turn.tool.at <= TOOL_FRESH_MS ? turn.tool : null;
      const ask = event.notificationType === 'permission_prompt' && tool ? toolRequest(tool.name, tool.target) : null;
      return { kind, headline: `— ${needsInputHeadline(event.notificationType)}`, body: ask ?? needsInputBody(event.message) };
    }
    if (kind === 'finished' && isFinishedTurn(event, from, to)) {
      const startedAt = turn?.startedAt ?? null;
      const duration = startedAt === null ? null : (this.deps.now ?? Date.now)() - startedAt;
      if (turn) { turn.startedAt = null; turn.tool = null; }
      const took = finishedHeadline(duration);
      return { kind, headline: took === null ? '' : `· ${took}`, body: FINISHED_BODY };
    }
    return null;
  }

  /** Closes and forgets the shell's outstanding notification (AC26). */
  shellExited(shell: ShellKey): void {
    const key = shellKeyString(shell);
    this.outstanding.get(key)?.close();
    this.outstanding.delete(key);
    this.turns.delete(key);
    this.deps.missed?.dismiss({ projectId: shell.projectId, shellIndex: shell.shellIndex });
  }

  private show(shell: ShellKey, headline: string, body: string, sticky: boolean): void {
    const key = shellKeyString(shell);
    this.outstanding.get(key)?.close();
    const name = this.deps.projectName(shell.projectId) ?? `#${shell.projectId}`;
    const target = { ...shell };
    const handle = this.deps.notifications.show({
      title: `${noticePlace(name, this.deps.shellTab?.(shell) ?? null)}${headline ? ` ${headline}` : ''}`,
      body,
      onClick: () => this.deps.navigate(target),
      sticky,
    });
    this.outstanding.set(key, handle);
  }
}

/** Drops hook-confirmed shells from the generic notifier's done list (AC18); other shells pass unchanged (AC19). */
export function withoutHookConfirmed<T extends ShellKey>(done: readonly T[], isConfirmed: (shell: ShellKey) => boolean): T[] {
  return done.filter((d) => !isConfirmed(d));
}
