/** The tickets that branch names point at. Nothing here reports an error: the IDE knows a ticket or stays silent. */
import { useCallback, useEffect, useRef } from 'react';
import { api } from '@renderer/api';
import type { MetaprojectAssignment, MetaprojectTicket } from '@shared/metaproject-contract';
import { parseBranchTicketKey } from '@shared/ticket-key';
import { useOptionalMetaprojectSession } from './session';
import { useLoad, type Load } from './useAssignment';

export type LinkedFolder = Extract<MetaprojectAssignment, { kind: 'linked' | 'origin-mismatch' }>;
type Tickets = ReadonlyMap<string, MetaprojectTicket>;

const none: Tickets = new Map();
/** Tells every place that shows a ticket to look again, after this window has changed one. */
const CHANGED = 'metaproject-tickets-changed';
export function ticketsChanged(): void { window.dispatchEvent(new Event(CHANGED)); }
/** What main takes in one question. Past that, a branch only lacks its title. */
const MOST = 100;

export function linkedFolder(assignment: Load<MetaprojectAssignment>): LinkedFolder | null {
  return assignment.kind === 'loaded' && assignment.value.kind === 'linked' ? assignment.value : null;
}

export function ticketKeyOf(branch: string | null | undefined): string | undefined {
  return branch ? parseBranchTicketKey(branch)?.identifier : undefined;
}

/** `null` keys ask nothing. An empty list still tells whether the server has tickets at all, as `offered`. */
export function useTickets(folder: LinkedFolder | null, keys: readonly string[] | null) {
  const snapshot = useOptionalMetaprojectSession()?.snapshot;
  const epoch = snapshot?.phase === 'signed-in' ? snapshot.epoch : null;
  const projectId = folder?.projectId ?? null;
  const asked = keys && [...new Set(keys)].slice(0, MOST).join(' ');
  const place = projectId === null || epoch === null ? null : `${epoch}:${projectId}:${folder?.revision}`;
  const scope = place === null || asked === null ? null : `${place}:${asked}`;
  const last = useRef<{ place: string; tickets: Tickets } | null>(null);
  const load = useCallback(async (): Promise<Load<Tickets>> => {
    if (place === null || projectId === null || epoch === null) return { kind: 'loading' };
    const result = await api.invoke('metaproject:tickets-find', { projectId, epoch, keys: asked ? asked.split(' ') : [] });
    if (result.ok) {
      const tickets = new Map(result.value.map((found) => [found.asked, found.ticket]));
      last.current = { place, tickets };
      return { kind: 'loaded', value: tickets };
    }
    // A computer that just woke up has no network yet. What was true a moment ago is the better answer then.
    const outOfReach = result.reason === 'network' || result.reason === 'throttled';
    return outOfReach && last.current?.place === place ? { kind: 'loaded', value: last.current.tickets } : { kind: 'error', reason: result.reason };
  }, [place, projectId, epoch, asked]);
  const { state, refresh } = useLoad(scope, load);
  // Coming back to the window is the moment somebody may have moved a ticket elsewhere.
  useEffect(() => {
    const moments = ['focus', 'online', CHANGED];
    for (const moment of moments) window.addEventListener(moment, refresh);
    return () => { for (const moment of moments) window.removeEventListener(moment, refresh); };
  }, [refresh]);
  // A list that grew by one branch keeps the titles it has until the answer is there.
  const known = state.kind === 'loading' && last.current?.place === place ? last.current.tickets : null;
  const tickets = state.kind === 'loaded' ? state.value : known;
  return { tickets: tickets ?? none, offered: tickets !== null, refresh };
}
