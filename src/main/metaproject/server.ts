/** The two servers metaIDE can work with, behind one interface. Nothing outside this file asks which one it is. */
import type { Session } from 'electron';
import type { MetaprojectCompany, MetaprojectOrigin, MetaprojectRemoteProject, RemoteProjectRef } from '@shared/metaproject-contract';
import type { BoardRules } from './board-rules';
import { MetaprojectClient, type CreateRemote } from './client';
import { NextClient } from './next-client';
import { authenticateNext } from './next-sign-in';
import type { TicketClient } from './next-tickets';
import { detectServer } from './server-detection';
import type { SessionTransport } from './session-service';
import { authenticateWeb, chromiumRequest, createPartition, WebFailure, type AuthenticationResult, type WebRequest } from './web-session';

/** What the rest of metaIDE needs from a signed-in account. */
export interface ProjectClient {
  start(): void;
  listProjects(): Promise<MetaprojectRemoteProject[]>;
  /** Confirms current access. A server that decides where its boards are answers with that path. */
  checkProject(project: RemoteProjectRef): Promise<void> | Promise<string>;
  createProject(input: CreateRemote): Promise<MetaprojectRemoteProject>;
  /** The companies this person may create projects in, on a server that has companies. */
  companies?(): Promise<MetaprojectCompany[]>;
  /** Tickets, on a server that lets the IDE work with them. */
  readonly tickets?: TicketClient;
  /** Says so where the server has no Chat, so that nothing in the IDE offers it. */
  readonly chat?: false;
  /** Asks a server that can run with or without Chat which it is at the moment. */
  hasChat?(): Promise<boolean>;
  /** How the board page of this server behaves, unless it is the earlier one's. */
  readonly board?: BoardRules;
}

export interface MetaprojectServer extends Pick<SessionTransport, 'authenticate' | 'client'> {
  logout(signal: AbortSignal): Promise<unknown>;
}

interface Connection { readonly origin: MetaprojectOrigin; readonly jar: Session; readonly request: WebRequest }

/** Ask on every sign-in: another server can answer at the same address from one moment to the next. */
export async function recognizeServer(connection: Connection, signal: AbortSignal): Promise<MetaprojectServer> {
  const kind = await detectServer(connection.origin, connection.request, signal);
  if (typeof kind === 'object' && await answersForItself(kind.movedTo, signal)) return movedServer(kind.movedTo);
  return kind === 'next' ? nextServer(connection) : classicServer(connection);
}

/** Asked over its own connection, which knows neither cookies nor the password. */
async function answersForItself(origin: MetaprojectOrigin, signal: AbortSignal): Promise<boolean> {
  const jar = createPartition(origin);
  try { return await detectServer(origin, chromiumRequest(jar, origin), signal) === 'next'; }
  finally { void Promise.allSettled([jar.clearStorageData(), jar.closeAllConnections()]); }
}

function movedServer(origin: MetaprojectOrigin): MetaprojectServer {
  const moved: AuthenticationResult = { ok: false, reason: 'moved', origin };
  return { authenticate: async () => moved, client: () => { throw new WebFailure('stale'); }, logout: async () => undefined };
}

function classicServer({ origin, jar, request }: Connection): MetaprojectServer {
  return {
    authenticate: (credentials, signal) => authenticateWeb(origin, request, credentials, signal),
    client: ({ actor, ...options }) => {
      if (actor.id === null) throw new WebFailure('protocol');
      return new MetaprojectClient({ ...options, origin, request, jar, userId: actor.id });
    },
    logout: signal => request({ path: '/auth/logout', signal }),
  };
}

function nextServer({ origin, request }: Connection): MetaprojectServer {
  return {
    authenticate: (credentials, signal) => authenticateNext(origin, request, credentials, signal),
    client: ({ signal, rejected }) => new NextClient({ origin, request, signal, rejected }),
    logout: signal => request({ path: '/api/auth/sign-out', method: 'POST', json: {}, sameOrigin: true, signal }),
  };
}
