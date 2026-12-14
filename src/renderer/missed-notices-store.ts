/**
 * Renderer-side mirror of the main process's "While you were away" inbox, plus whether its panel is
 * open. A small external store so the status bar bell, the panel, tab markers and the taskbar icon
 * all read one source. Main stays the owner: every change arrives as `missed-notices:changed`.
 */
import { useSyncExternalStore } from 'react';
import { api } from '@renderer/api';
import type { MissedNotice } from '@shared/missed-notices';

let notices: readonly MissedNotice[] = [];
let panelOpen = false;
let started = false;
const listeners = new Set<() => void>();

function emit(): void { for (const l of listeners) l(); }

function setNotices(next: readonly MissedNotice[]): void {
  notices = next;
  // An empty inbox has nothing to show, so the panel closes itself.
  if (next.length === 0) panelOpen = false;
  emit();
}

/** Starts listening to main once; safe to call repeatedly. */
function start(): void {
  if (started) return;
  started = true;
  api.on?.('missed-notices:changed', ({ notices: next }) => setNotices(next ?? []));
  api.on?.('missed-notices:open-panel', () => setMissedPanelOpen(true));
  // Partial API stand-ins (unit tests, early boot) may not answer; an empty inbox is the safe reading.
  void (async () => {
    const res = await api.invoke?.('missed-notices:list', undefined);
    if (res?.notices) setNotices(res.notices);
  })().catch(() => {});
}

function subscribe(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Opens or closes the panel; opening an empty inbox is ignored. */
export function setMissedPanelOpen(open: boolean): void {
  const next = open && notices.length > 0;
  if (next === panelOpen) return;
  panelOpen = next;
  emit();
}

/** Every missed notice, newest first. */
export function useMissedNotices(): readonly MissedNotice[] {
  return useSyncExternalStore(subscribe, () => notices, () => notices);
}

/** Whether the panel is open. */
export function useMissedPanelOpen(): boolean {
  return useSyncExternalStore(subscribe, () => panelOpen, () => panelOpen);
}

/** True while the shell has an unseen notice. */
export function useShellUnseen(projectId: number, shellIndex: number): boolean {
  return useSyncExternalStore(subscribe, () => notices.some((n) => n.projectId === projectId && n.shellIndex === shellIndex), () => false);
}

/** True while any shell of the project has an unseen notice. */
export function useProjectUnseen(projectId: number): boolean {
  return useSyncExternalStore(subscribe, () => notices.some((n) => n.projectId === projectId), () => false);
}
