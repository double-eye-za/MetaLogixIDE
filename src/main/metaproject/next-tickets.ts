/** Tickets on the new server. One from before it had them is left alone for the session once it has shown that. */
import { z } from 'zod';
import { ticketAddress, ticketColumnKind, ticketKey, type FoundTicket, type MetaprojectDetail, type MetaprojectOrigin, type MetaprojectTicket, type RemoteProjectRef, type RemoteProjectUid, type TicketChoices } from '@shared/metaproject-contract';
import { refusalOf } from './next-refusal';
import { projectListCap, webJson, WebFailure, type WebReply, type WebRequest } from './web-session';

/** What the rest of metaIDE can do with tickets, on a server that offers it. */
export interface TicketClient {
  /** The tickets behind these numbers. One that doesn't exist or may not be seen is left out. */
  find(keys: readonly string[], project: RemoteProjectRef): Promise<FoundTicket[]>;
  /** My open tickets, or everything I may work on that matches the words: this project first, then the others. */
  list(project: RemoteProjectRef, words?: string): Promise<TicketChoices>;
  /** Moves a ticket to the first column of work. */
  start(ticket: string): Promise<MetaprojectTicket>;
  /** Where the server shows this ticket. */
  page(key: string, project: RemoteProjectRef): Promise<string>;
}

interface Connection {
  readonly origin: MetaprojectOrigin;
  readonly request: WebRequest;
  readonly signal: AbortSignal;
  /** Tells the session when the server no longer accepts it. */
  live<T>(work: () => Promise<T>): Promise<T>;
  uid(project: RemoteProjectRef): Promise<RemoteProjectUid>;
}

const path = '/api/tickets';

const text = z.string().max(4096);
// Only what the IDE shows. The server also sends dates, steps and more, and may add to it.
const ticket = z.object({
  id: z.string().min(1).max(128), key: ticketKey, title: text, project: text,
  column: z.object({ name: text, kind: ticketColumnKind }),
  who: text.nullable(), mine: z.boolean(),
  address: ticketAddress,
});
const one = z.object({ ticket });
const several = z.object({ tickets: readable(ticket) });
const byNumber = z.object({ found: readable(z.object({ asked: ticketKey, ticket })) });

export class NextTickets implements TicketClient {
  /** Known from the first answer on. */
  private offered: boolean | undefined;

  constructor(private readonly connection: Connection) {}

  find(keys: readonly string[], project: RemoteProjectRef): Promise<FoundTicket[]> {
    return this.connection.live(async () => {
      if (!keys.length) {
        // No branch names a ticket, yet one may be started from a ticket. The person's own list tells whether there are any.
        if (!this.offered) await this.ask({ mine: '1' }, several);
        return [];
      }
      const { found } = await this.ask({ keys: keys.join(','), project: await this.connection.uid(project) }, byNumber);
      return found.filter(({ asked }) => keys.includes(asked));
    });
  }

  list(project: RemoteProjectRef, words?: string): Promise<TicketChoices> {
    return this.connection.live(async () => {
      const uid = await this.connection.uid(project);
      const what: Record<string, string> = words ? { q: words } : { mine: '1' };
      const [here, everywhere] = await Promise.all([this.ask({ ...what, project: uid }, several), this.ask(what, several)]);
      const known = new Set(here.tickets.map(({ id }) => id));
      return { here: here.tickets, elsewhere: everywhere.tickets.filter(({ id }) => !known.has(id)) };
    });
  }

  start(id: string): Promise<MetaprojectTicket> {
    const { origin, request, signal, live } = this.connection;
    return live(async () => {
      const reply = await request({ path: `${path}/start`, method: 'POST', json: { ticket: id }, sameOrigin: true, signal });
      const refused = whyNotStarted(reply);
      if (refused) throw new WebFailure('denied', undefined, refused);
      return webJson(reply, origin, one).ticket;
    });
  }

  page(key: string, project: RemoteProjectRef): Promise<string> {
    return this.connection.live(async () => {
      if (this.offered === false) throw new WebFailure('unavailable');
      return (await this.read({ key, project: await this.connection.uid(project) }, one)).ticket.address;
    });
  }

  /** For questions a server with tickets answers even when it finds nothing. If the first answer is a 404, it has none. */
  private async ask<T>(query: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
    if (this.offered === false) throw new WebFailure('unavailable');
    try {
      const answer = await this.read(query, schema);
      this.offered = true;
      return answer;
    } catch (error) {
      if (this.offered || !(error instanceof WebFailure) || error.reason !== 'not-found') throw error;
      this.offered = false;
      throw new WebFailure('unavailable');
    }
  }

  private async read<T>(query: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
    const { origin, request, signal } = this.connection;
    return webJson(await request({ path: `${path}?${new URLSearchParams(query).toString()}`, signal, limit: projectListCap }), origin, schema);
  }
}

/** A missing right is about this ticket only. The session stays good, and so it is no reason to sign in again. */
function whyNotStarted(reply: WebReply): MetaprojectDetail | undefined {
  const word = refusalOf(reply);
  if (reply.status === 403 && word === 'rights') return 'no-right';
  if (reply.status === 409) return word === 'paused' ? 'paused' : 'not-started';
  return undefined;
}

/** One entry that can't be read must not take the rest of the list with it. */
function readable<T>(entry: z.ZodType<T>) {
  return z.array(z.unknown()).transform(entries => entries.flatMap(raw => {
    const read = entry.safeParse(raw);
    return read.success ? [read.data] : [];
  }));
}
