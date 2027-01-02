/** Tickets for a folder: only while it is linked to the signed-in server, and only if that server offers them. */
import type { FoundTicket, MetaprojectResult, MetaprojectTicket, RemoteProjectRef, TicketChoices, ValidMetaprojectRequest } from '@shared/metaproject-contract';
import { remoteRef } from '@shared/metaproject-ref';
import type { AssignmentService } from './assignment-service';
import type { TicketClient } from './next-tickets';
import { failure, failureFrom, ok, type SessionService } from './session-service';

interface TicketOptions {
  assignments: Pick<AssignmentService, 'get'>;
  session: Pick<SessionService, 'snapshot' | 'client'>;
}
type Folder = { readonly projectId: number; readonly epoch: number };

export class TicketService {
  constructor(private readonly options: TicketOptions) {}

  find({ keys, ...folder }: ValidMetaprojectRequest<'metaproject:tickets-find'>): Promise<MetaprojectResult<FoundTicket[]>> {
    return this.ask(folder, (tickets, project) => tickets.find(keys, project));
  }

  list({ words, ...folder }: ValidMetaprojectRequest<'metaproject:tickets-list'>): Promise<MetaprojectResult<TicketChoices>> {
    return this.ask(folder, (tickets, project) => tickets.list(project, words || undefined));
  }

  start({ ticket, ...folder }: ValidMetaprojectRequest<'metaproject:tickets-start'>): Promise<MetaprojectResult<MetaprojectTicket>> {
    return this.ask(folder, tickets => tickets.start(ticket));
  }

  private async ask<T>({ projectId, epoch }: Folder, work: (tickets: TicketClient, project: RemoteProjectRef) => Promise<T>): Promise<MetaprojectResult<T>> {
    const { assignments, session } = this.options;
    const live = session.client(epoch);
    if (!live) return failure(session.snapshot().epoch === epoch ? 'signed-out' : 'stale');
    const { tickets } = live.client;
    if (!tickets) return failure('unavailable');
    const assignment = assignments.get(projectId);
    if (!assignment.ok) return assignment;
    if (assignment.value.kind !== 'linked') return failure('unavailable');
    try {
      const value = await work(tickets, remoteRef(assignment.value));
      return session.client(epoch) === live ? ok(value) : failure('stale');
    } catch (error) { return failureFrom(error); }
  }
}
