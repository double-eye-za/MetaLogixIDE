/** The tickets that branch names point at. Nothing here reports an error: the IDE knows a ticket or stays silent. */
import { useCallback, useRef } from 'react';
import { api } from '@renderer/api';
import type { MetaprojectAssignment, MetaprojectTicket } from '@shared/metaproject-contract';
import { parseBranchTicketKey } from '@shared/ticket-key';
import { useOptionalMetaprojectSession } from './session';
import { useLoad, type Load } from './useAssignment';

export type LinkedFolder = Extract<MetaprojectAssignment, { kind: 'linked' | 'origin-mismatch' }>;
type Tickets = ReadonlyMap<string, MetaprojectTicket>;

const none: Tickets = new Map();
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
  const scope = projectId === null || epoch === null || asked === null ? null : `${epoch}:${projectId}:${folder?.revision}:${asked}`;
  const last = useRef<{ scope: string; tickets: Tickets } | null>(null);
  const load = useCallback(async (): Promise<Load<Tickets>> => {
    if (scope === null || projectId === null || epoch === null) return { kind: 'loading' };
    const result = await api.invoke('metaproject:tickets-find', { projectId, epoch, keys: asked ? asked.split(' ') : [] });
    if (result.ok) {
      const tickets = new Map(result.value.map((found) => [found.asked, found.ticket]));
      last.current = { scope, tickets };
      return { kind: 'loaded', value: tickets };
    }
    // A computer that just woke up has no network yet. What was true a moment ago is the better answer then.
    const outOfReach = result.reason === 'network' || result.reason === 'throttled';
    return outOfReach && last.current?.scope === scope ? { kind: 'loaded', value: last.current.tickets } : { kind: 'error', reason: result.reason };
  }, [scope, projectId, epoch, asked]);
  const { state, refresh } = useLoad(scope, load);
  const loaded = state.kind === 'loaded';
  return { tickets: loaded ? state.value : none, offered: loaded, refresh };
}
