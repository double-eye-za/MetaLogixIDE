/**
 * The "while you were away" inbox: the latest Claude notice per shell that its user had no chance to
 * see (the shell was not on screen when it was raised). Pure: no Electron, the clock is injected.
 * One entry per shell; a newer notice replaces an older one. An entry stays until the user looks at
 * the shell, the shell exits, or the user dismisses it.
 */
import type { ShellKey } from '@main/claude-hooks/session-registry';
import type { MissedNotice } from '@shared/missed-notices';

/** What a caller supplies; the store stamps the time. */
export type MissedNoticeDraft = Omit<MissedNotice, 'at'>;

/** What a change listener is told. */
export interface MissedChange {
  /** Every entry now, newest first. */
  notices: MissedNotice[];
  /** True when a notice was recorded (as opposed to cleared). */
  added: boolean;
}

const keyOf = (shell: ShellKey): string => `${shell.projectId}:${shell.shellIndex}`;

/** The inbox store. */
export class MissedNotices {
  private readonly entries = new Map<string, MissedNotice>();
  private readonly listeners = new Set<(change: MissedChange) => void>();

  constructor(private readonly now: () => number) {}

  /** Records (or replaces) the shell's entry. */
  record(draft: MissedNoticeDraft): void {
    const key = keyOf(draft);
    this.entries.set(key, { ...draft, at: this.now() });
    this.emit(true);
  }

  /** Removes the shell's entry; true when there was one. */
  dismiss(shell: ShellKey): boolean {
    if (!this.entries.delete(keyOf(shell))) return false;
    this.emit(false);
    return true;
  }

  /** Removes every entry whose shell matches `pred`; true when any was removed. */
  dismissWhere(pred: (shell: ShellKey) => boolean): boolean {
    let removed = false;
    for (const [key, n] of [...this.entries]) {
      if (pred(n)) { this.entries.delete(key); removed = true; }
    }
    if (removed) this.emit(false);
    return removed;
  }

  /** Removes every entry. */
  clearAll(): void {
    if (this.entries.size === 0) return;
    this.entries.clear();
    this.emit(false);
  }

  /** Every entry, newest first. */
  list(): MissedNotice[] {
    return [...this.entries.values()].sort((a, b) => b.at - a.at);
  }

  /** Number of entries. */
  count(): number {
    return this.entries.size;
  }

  /** Calls `listener` after every change; returns an unsubscribe function. */
  onChange(listener: (change: MissedChange) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(added: boolean): void {
    const change: MissedChange = { notices: this.list(), added };
    for (const l of [...this.listeners]) {
      try { l(change); } catch (err) { console.warn('[missed-notices] listener failed', { cause: err }); }
    }
  }
}
