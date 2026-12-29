import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOptionalMetaprojectSession } from './session';

export interface ChatPinsApi {
  readonly pinned: ReadonlySet<number>;
  /** Pin order (first pin → first in top band). */
  readonly order: readonly number[];
  readonly toggle: (channelId: number) => void;
}

const empty: ChatPinsApi = { pinned: new Set(), order: [], toggle: () => {} };

function storageKey(actorId: number): string {
  return `metaide.chat.pinned-channels.${actorId}`;
}

function readPins(actorId: number): number[] {
  try {
    const raw = window.localStorage.getItem(storageKey(actorId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  } catch { return []; }
}

function writePins(actorId: number, order: number[]): void {
  try { window.localStorage.setItem(storageKey(actorId), JSON.stringify(order)); } catch { /* quota or disabled */ }
}

/**
 * Per-actor channel pins persisted to localStorage. BranchesPanel reads this to sort pinned channel
 * rows to the top of their group, with the star button on each row toggling membership.
 */
export function useChatPins(): ChatPinsApi {
  const session = useOptionalMetaprojectSession();
  const actorId = session?.snapshot?.phase === 'signed-in' ? session.snapshot.actor.id : null;
  const [order, setOrder] = useState<number[]>([]);

  useEffect(() => {
    if (actorId === null) { setOrder([]); return; }
    setOrder(readPins(actorId));
  }, [actorId]);

  const toggle = useCallback((channelId: number) => {
    if (actorId === null) return;
    setOrder((prior) => {
      const next = prior.includes(channelId) ? prior.filter((n) => n !== channelId) : [...prior, channelId];
      writePins(actorId, next);
      return next;
    });
  }, [actorId]);

  return useMemo<ChatPinsApi>(() => {
    if (actorId === null) return empty;
    return { pinned: new Set(order), order, toggle };
  }, [actorId, order, toggle]);
}
