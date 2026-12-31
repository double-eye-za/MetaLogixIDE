/** Tickets on the new server. A server from before it had them is asked once per sign-in and then left alone. */
import { z } from 'zod';
import { ticketColumnKind, ticketKey, type FoundTicket, type MetaprojectDetail, type MetaprojectOrigin, type MetaprojectTicket, type RemoteProjectRef, type RemoteProjectUid, type TicketChoices } from '@shared/metaproject-contract';
import { isTicketPage } from './board-rules';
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
/** A folder can hold many branches. Their tickets are asked for a few at a time. */
const AT_ONCE = 4;

const text = z.string().max(4096);
// Only what the IDE shows. The server also sends dates, steps and more, and may add to it.
const ticket = z.object({
  id: z.string().min(1).max(128), key: ticketKey, title: text, project: text,
  column: z.object({ name: text, kind: ticketColumnKind }),
  who: text.nullable(), mine: z.boolean(),
  address: z.string().refine(isTicketPage),
});
const one = z.object({ ticket });
const several = z.object({ tickets: z.array(ticket) });
type Ticket = z.output<typeof ticket>;

export class NextTickets implements TicketClient {
  private offered: Promise<boolean> | undefined;

  constructor(private readonly connection: Connection) {}

  find(keys: readonly string[], project: RemoteProjectRef): Promise<FoundTicket[]> {
    return this.connection.live(async () => {
      await this.mustBeOffered();
      const uid = await this.connection.uid(project);
      const found: FoundTicket[] = [];
      for (let next = 0; next < keys.length; next += AT_ONCE) {
        const answers = await Promise.all(keys.slice(next, next + AT_ONCE).map(async asked => ({ asked, ticket: await this.byKey(asked, uid) })));
        for (const { asked, ticket } of answers) if (ticket) found.push({ asked, ticket: shown(ticket) });
      }
      return found;
    });
  }

  list(project: RemoteProjectRef, words?: string): Promise<TicketChoices> {
    return this.connection.live(async () => {
      await this.mustBeOffered();
      const uid = await this.connection.uid(project);
      const what: Record<string, string> = words ? { q: words } : { mine: '1' };
      const [here, everywhere] = await Promise.all([this.read({ ...what, project: uid }, several), this.read(what, several)]);
      const known = new Set(here.tickets.map(({ id }) => id));
      return { here: here.tickets.map(shown), elsewhere: everywhere.tickets.filter(({ id }) => !known.has(id)).map(shown) };
    });
  }

  start(id: string): Promise<MetaprojectTicket> {
    const { origin, request, signal, live } = this.connection;
    return live(async () => {
      const reply = await request({ path: `${path}/start`, method: 'POST', json: { ticket: id }, sameOrigin: true, signal });
      const refused = whyNotStarted(reply);
      if (refused) throw new WebFailure('denied', undefined, refused);
      return shown(webJson(reply, origin, one).ticket);
    });
  }

  page(key: string, project: RemoteProjectRef): Promise<string> {
    return this.connection.live(async () => {
      await this.mustBeOffered();
      const found = await this.byKey(key, await this.connection.uid(project));
      if (!found) throw new WebFailure('not-found');
      return found.address;
    });
  }

  /** A missing ticket and a server without tickets both answer 404. My own list is never missing, so it tells them apart. */
  private async mustBeOffered(): Promise<void> {
    this.offered ??= this.isOffered();
    if (!await this.offered) throw new WebFailure('unavailable');
  }

  private async isOffered(): Promise<boolean> {
    try { await this.read({ mine: '1' }, several); return true; }
    catch (error) {
      if (isMissing(error)) return false;
      // Nothing was learned about the server, so the next question may ask again.
      this.offered = undefined;
      throw error;
    }
  }

  private async byKey(key: string, project: string): Promise<Ticket | null> {
    try { return (await this.read({ key, project }, one)).ticket; }
    catch (error) {
      if (isMissing(error)) return null;
      throw error;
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
  if (reply.status === 409) return word === 'paused' ? 'work-paused' : 'not-started';
  return undefined;
}

function isMissing(error: unknown): boolean { return error instanceof WebFailure && error.reason === 'not-found'; }

/** The address stays in main, which alone decides what the board view loads. */
function shown({ id, key, title, project, column, who, mine }: Ticket): MetaprojectTicket {
  return { id, key, title, project, column, who, mine };
}
