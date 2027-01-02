import { z } from 'zod';

export const localProjectId = z.number().int().positive().brand<'LocalProjectId'>();
export const remoteProjectId = z.number().int().positive().brand<'MetaprojectProjectId'>();
export const accountId = z.number().int().positive().brand<'MetaprojectAccountId'>();
/** The new server names projects by text. Its form can't be mistaken for one of the earlier numbers. */
export const remoteProjectUid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/).brand<'MetaprojectProjectUid'>();
/** Whatever text the new server names a person by. It is only ever compared. */
export const accountUid = z.string().min(1).max(128).brand<'MetaprojectAccountUid'>();
const remoteProjectRef = z.union([remoteProjectId, remoteProjectUid]);
export const epoch = z.number().int().nonnegative();
/** A ticket's number as people write it: the letters of its project and a count, as in `MPE-633`. */
export const ticketKey = z.string().regex(/^[A-Z][A-Z0-9]{1,9}-[1-9]\d{0,5}$/);
/** The page of one ticket: under its number, or under its id where two companies use the same letters. Nothing lies below it. */
export const ticketAddress = z.string().regex(/^\/ticket\/(?:[A-Z][A-Z0-9]{1,9}-[1-9]\d{0,5}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/);
export const ticketColumnKind = z.enum(['backlog', 'todo', 'progress', 'review', 'testing', 'done', 'canceled']);
const token = z.uuid();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const originInput = z.string().trim().min(1).max(2048);

type LocalProjectId = z.output<typeof localProjectId>;
type RemoteProjectId = z.output<typeof remoteProjectId>;
type RemoteProjectUid = z.output<typeof remoteProjectUid>;
type RemoteProjectRef = z.output<typeof remoteProjectRef>;
type AccountId = z.output<typeof accountId>;
type AccountUid = z.output<typeof accountUid>;
type Origin = string & { readonly __brand: 'MetaprojectOrigin' };
export type { LocalProjectId, RemoteProjectId, RemoteProjectUid, RemoteProjectRef, AccountId, AccountUid, Origin as MetaprojectOrigin };

function parseServiceAuthority(input: unknown): { url: URL; authority: string } | null {
  const parsed = originInput.safeParse(input);
  if (!parsed.success) return null;
  const text = parsed.data;
  if (/[\\\s\u0000-\u001f\u007f]/u.test(text)) return null;
  const absolute = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  const parts = /^https?:\/\/([^/?#]+)\/?$/i.exec(absolute);
  const authority = parts?.[1];
  if (!authority || authority.includes('@') || authority.endsWith(':')) return null;
  const url = URL.parse(absolute);
  if (url === null || !url.hostname) return null;
  return { url, authority };
}

/** WHATWG normalizes the URL; raw authority also gates the dev-only HTTP exception. */
export function parseMetaprojectOrigin(input: unknown, allowLoopbackHttp: boolean): Origin | null {
  const destination = parseServiceAuthority(input);
  if (!destination) return null;
  const { url, authority } = destination;
  const literalLoopback = /^(?:127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/.test(authority);
  if (url.protocol !== 'https:' && !(allowLoopbackHttp && literalLoopback && url.protocol === 'http:')) return null;
  // Exact serialized origin from the validated URL, not the input authority.
  return url.origin as Origin;
}

export const metaprojectRemoteProject = z.object({
  id: remoteProjectId,
  name: z.string().min(1).max(1024),
  identifier: z.string().max(256).nullable().optional(),
});
export const metaprojectActor = z.object({
  id: accountId,
  username: z.string().min(1).max(254),
  display_name: z.string().max(254).nullish(),
});
export type MetaprojectActor =
  | (z.output<typeof metaprojectActor> & { readonly uid?: undefined })
  | { readonly id: null; readonly uid: AccountUid; readonly username: string; readonly display_name?: string };
/** A number or a text id, never both: whatever needs a number can't be handed a text by mistake. */
export type MetaprojectRemoteProject =
  | (z.output<typeof metaprojectRemoteProject> & { readonly uid?: undefined; readonly company?: undefined })
  | { readonly id?: undefined; readonly uid: RemoteProjectUid; readonly name: string; readonly identifier?: string; readonly company?: string };
export interface MetaprojectCompany { readonly id: string; readonly name: string }
export interface MetaprojectTicket {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly project: string;
  readonly column: { readonly name: string; readonly kind: z.output<typeof ticketColumnKind> };
  /** Who has the ticket, by name. */
  readonly who: string | null;
  readonly mine: boolean;
  /** Where the server shows it. Only this leads to the right ticket when its number is not the only one. */
  readonly address: string;
}
/** A ticket that moved to another project answers to its old number too, so both are named. */
export interface FoundTicket { readonly asked: string; readonly ticket: MetaprojectTicket }
export interface TicketChoices { readonly here: readonly MetaprojectTicket[]; readonly elsewhere: readonly MetaprojectTicket[] }
export type RemoteLink =
  | { readonly remoteId: RemoteProjectId; readonly remoteUid?: undefined }
  | { readonly remoteId?: undefined; readonly remoteUid: RemoteProjectUid };

export type MetaprojectFailure =
  | 'invalid-input' | 'invalid-origin' | 'signed-out' | 'rejected' | 'expired'
  | 'denied' | 'not-found' | 'network' | 'throttled' | 'protocol' | 'stale'
  | 'conflict' | 'invalid-file' | 'unavailable' | 'origin-mismatch';
export type PersistenceWarning = 'not-remembered' | 'keychain-not-cleared' | 'forget-incomplete';
/** What a person can do about a failure whose reason alone is too broad. */
export type MetaprojectDetail = 'use-email' | 'password-only' | 'unconfirmed-email' | 'wrong-code' | 'paused' | 'not-created' | 'moved' | 'no-right' | 'not-started';

export type MetaprojectResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: MetaprojectFailure; readonly detail?: MetaprojectDetail };

type SessionScope = { readonly epoch: number; readonly configuredOrigin: string; readonly origin: Origin | null };
export type MetaprojectSessionSnapshot = SessionScope & (
  | { readonly phase: 'signed-out'; readonly reason?: MetaprojectFailure; readonly detail?: MetaprojectDetail; readonly retryRestore?: boolean; readonly warning?: PersistenceWarning }
  | { readonly phase: 'restoring' | 'signing-in' | 'needs-code'; readonly attemptId: string }
  /** `chat` is there only as `false`, on a server that has none. */
  | { readonly phase: 'signed-in'; readonly actor: MetaprojectActor; readonly connected: boolean; readonly remembered: boolean; readonly chat?: false; readonly warning?: PersistenceWarning }
);

type AssignmentTarget = { readonly projectId: number; readonly localName: string; readonly localPath: string };
type VersionedAssignment = AssignmentTarget & { readonly revision: string };
export type MetaprojectAssignment =
  | (VersionedAssignment & { readonly kind: 'unlinked' })
  | (VersionedAssignment & RemoteLink & { readonly kind: 'linked' | 'origin-mismatch'; readonly origin: Origin })
  | (VersionedAssignment & RemoteLink & { readonly kind: 'unconfirmed' })
  | (AssignmentTarget & { readonly kind: 'invalid' | 'unavailable' });

type BoardContext = { readonly projectId: number; readonly revision: string; readonly viewId: string; readonly epoch: number; readonly ticket?: string };
export type MetaprojectBoardState = BoardContext & (
  | { readonly phase: 'loading' | 'ready' }
  | { readonly phase: 'error'; readonly reason: MetaprojectFailure }
);
export type MetaprojectExternalCandidate = BoardContext & { readonly candidateId: string; readonly label: string };

const context = { projectId: localProjectId, revision };
const assignmentMutation = { ...context, operationId: token };
const projectType = z.enum(['kanban', 'sprint', 'dcad']);
const createRemote = { name: z.string().trim().min(1).max(255), description: z.string().max(32768).optional(), projectType: projectType.optional(), company: z.string().min(1).max(1024).optional() };
const boardLease = { viewId: token };
const ticketFolder = { projectId: localProjectId, epoch };
const rect = z.strictObject({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() });
export const metaprojectRequests = {
  'metaproject:session-status': z.undefined(),
  'metaproject:session-login': z.strictObject({ attemptId: token, epoch, username: z.string().trim().min(1).max(254), password: z.string().min(1).max(256), remember: z.boolean() }),
  'metaproject:session-code': z.strictObject({ attemptId: token, epoch, code: z.string().trim().min(1).max(64) }),
  'metaproject:session-cancel': z.strictObject({ attemptId: token }),
  'metaproject:session-retry': z.strictObject({ epoch }),
  'metaproject:session-logout': z.strictObject({ epoch }),
  'metaproject:session-origin': z.strictObject({ epoch, origin: originInput }),
  'metaproject:assignment-get': z.strictObject({ projectId: localProjectId }),
  'metaproject:assignment-list': z.strictObject({ epoch }),
  'metaproject:assignment-companies': z.strictObject({ epoch }),
  'metaproject:assignment-save': z.strictObject({ ...assignmentMutation, epoch, remoteId: remoteProjectRef }),
  'metaproject:assignment-remove': z.strictObject(assignmentMutation),
  'metaproject:assignment-create': z.strictObject({ ...assignmentMutation, epoch, ...createRemote }),
  'metaproject:assignment-cancel': z.strictObject({ operationId: token }),
  'metaproject:tickets-find': z.strictObject({ ...ticketFolder, keys: z.array(ticketKey).max(100) }),
  'metaproject:tickets-list': z.strictObject({ ...ticketFolder, words: z.string().trim().max(200).optional() }),
  'metaproject:tickets-start': z.strictObject({ ...ticketFolder, ticket: z.string().min(1).max(128) }),
  'metaproject:board-open': z.strictObject({ ...context, ...boardLease, epoch, ticket: ticketKey.optional() }),
  'metaproject:board-layout': z.strictObject({ ...boardLease, bounds: rect.nullable() }),
  'metaproject:board-focus': z.strictObject(boardLease),
  'metaproject:board-close': z.strictObject(boardLease),
  'metaproject:board-browser': z.strictObject({ ...context, page: ticketAddress.optional() }),
  'metaproject:board-external': z.strictObject({ ...boardLease, candidateId: token }),
  'metaproject:board-dismiss-external': z.strictObject({ ...boardLease, candidateId: token }),
};

export type AssignmentMutationOutcome =
  | { readonly kind: 'assigned'; readonly assignment: MetaprojectAssignment }
  | { readonly kind: 'committed-reload'; readonly projectId: number };

export type AssignmentCreateOutcome =
  | AssignmentMutationOutcome
  | { readonly kind: 'created-not-assigned'; readonly project: MetaprojectRemoteProject; readonly reason: MetaprojectFailure };

interface Responses {
  'metaproject:session-status': MetaprojectSessionSnapshot;
  'metaproject:session-login': MetaprojectResult<MetaprojectSessionSnapshot>;
  'metaproject:session-code': MetaprojectResult<MetaprojectSessionSnapshot>;
  'metaproject:session-cancel': MetaprojectSessionSnapshot;
  'metaproject:session-retry': MetaprojectResult<MetaprojectSessionSnapshot>;
  'metaproject:session-logout': MetaprojectResult<MetaprojectSessionSnapshot>;
  'metaproject:session-origin': MetaprojectResult<MetaprojectSessionSnapshot>;
  'metaproject:assignment-get': MetaprojectResult<MetaprojectAssignment>;
  'metaproject:assignment-list': MetaprojectResult<{ epoch: number; projects: MetaprojectRemoteProject[] }>;
  'metaproject:assignment-companies': MetaprojectResult<{ epoch: number; companies: MetaprojectCompany[] }>;
  'metaproject:assignment-save': MetaprojectResult<AssignmentMutationOutcome>;
  'metaproject:assignment-remove': MetaprojectResult<AssignmentMutationOutcome>;
  'metaproject:assignment-create': MetaprojectResult<AssignmentCreateOutcome>;
  'metaproject:assignment-cancel': MetaprojectResult<undefined>;
  'metaproject:tickets-find': MetaprojectResult<FoundTicket[]>;
  'metaproject:tickets-list': MetaprojectResult<TicketChoices>;
  'metaproject:tickets-start': MetaprojectResult<MetaprojectTicket>;
  'metaproject:board-open': MetaprojectResult<MetaprojectBoardState>;
  'metaproject:board-layout': MetaprojectResult<undefined>;
  'metaproject:board-focus': MetaprojectResult<undefined>;
  'metaproject:board-close': MetaprojectResult<undefined>;
  'metaproject:board-browser': MetaprojectResult<undefined>;
  'metaproject:board-external': MetaprojectResult<undefined>;
  'metaproject:board-dismiss-external': MetaprojectResult<undefined>;
}

export type MetaprojectChannel = keyof typeof metaprojectRequests;
export type ValidMetaprojectRequest<C extends MetaprojectChannel> = z.output<typeof metaprojectRequests[C]>;
export type MetaprojectIpc = {
  [C in MetaprojectChannel]: { request: z.input<typeof metaprojectRequests[C]>; response: Responses[C] };
};

export interface MetaprojectEvents {
  'metaproject:session-changed': MetaprojectSessionSnapshot;
  'metaproject:assignment-changed': { projectId: number };
  'metaproject:board-state': MetaprojectBoardState;
  'metaproject:board-external-candidate': MetaprojectExternalCandidate;
  'metaproject:board-return-focus': { viewId: string };
}
