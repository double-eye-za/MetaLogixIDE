/** Moves a ticket to the first column of work and says how that went. */
import { useCallback } from 'react';
import { api } from '@renderer/api';
import { toast } from '@renderer/hooks/useToasts';
import type { MetaprojectTicket } from '@shared/metaproject-contract';
import { useMetaprojectSession } from './session';
import { TICKET_COPY as COPY, ticketFailure } from './ticket-copy';
import { ticketsChanged } from './useTickets';

export function isNotStarted({ column }: Pick<MetaprojectTicket, 'column'>): boolean {
  return column.kind === 'backlog' || column.kind === 'todo';
}

/** `failed` is the headline for a no. What the person did before it may have worked. */
export function useStartTicket(projectId: number): (ticket: Pick<MetaprojectTicket, 'id' | 'key'>, failed: string) => Promise<void> {
  const { current } = useMetaprojectSession();
  return useCallback(async ({ id }, failed) => {
    const refused = (detail: string): void => { toast(failed, { kind: 'warning', detail }); };
    const now = current();
    if (now?.phase !== 'signed-in') { refused(ticketFailure({ reason: 'signed-out' })); return; }
    try {
      const result = await api.invoke('metaproject:tickets-start', { projectId, epoch: now.epoch, ticket: id });
      if (!result.ok) { refused(ticketFailure(result)); return; }
      toast(COPY.moved(result.value.key, result.value.column.name), { kind: 'success' });
      ticketsChanged();
    } catch { refused(ticketFailure({ reason: 'unavailable' })); }
  }, [projectId, current]);
}
