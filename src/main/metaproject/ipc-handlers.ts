/** Scoped composition and transport handling for the trusted main renderer. */
import { app, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent, type Session } from 'electron';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { IpcContract, IpcEventName, IpcEvents } from '@shared/ipc-contract';
import { epoch, metaprojectRequests as requests, type MetaprojectOrigin, type MetaprojectResult } from '@shared/metaproject-contract';
import type { ProjectsRepo } from '@main/repos/projects-repo';
import type { RootsRepo } from '@main/repos/roots-repo';
import type { SettingsRepo } from '@main/repos/settings-repo';
import { AssignmentService, movedOrigins } from './assignment-service';
import { AssignmentOperations } from './assignment-operations';
import { BoardController } from './board-controller';
import { createBoardGuest } from './board-view';
import { MetaprojectClient } from './client';
import { RememberedAccount } from './remembered-account';
import { failure, failureReason, SessionService, type SessionTransport } from './session-service';
import { TicketService } from './ticket-service';
import { authenticationFailure, chromiumRequest, createPartition, WebFailure } from './web-session';
import { recognizeServer, type MetaprojectServer } from './server';
import { bridgeMetaprojectMessageToAgentBus } from './chat-bridge';
import type { ChatService } from '@main/chat/service';

export interface MetaprojectKeyring {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
}

export interface MetaprojectIpcOptions {
  readonly ipcMain: IpcMain;
  readonly settings: SettingsRepo;
  readonly projects: ProjectsRepo;
  readonly roots: RootsRepo;
  readonly allowLoopbackHttp: boolean;
  readonly keyring: MetaprojectKeyring;
  readonly owner: () => BrowserWindow | null;
  readonly authorize: (event: IpcMainInvokeEvent) => BrowserWindow | null;
  readonly send: <E extends IpcEventName>(channel: E, payload: IpcEvents[E]) => void;
  readonly openExternal: (url: string) => Promise<void>;
  /** Phase B: metaproject → local agent bus bridge. Optional so tests and
   *  startup paths that have no ChatService yet still compose; when absent
   *  @agent mentions in metaproject messages are not routed to the PTY. */
  readonly chat?: () => ChatService | null;
}

export interface MetaprojectLifecycle {
  start(): void;
  dispose(): void;
  detachBoard(): void;
  projectContextChanged(): void;
  projectAuthorityChanged(): void;
}

type Scope = { ownerId: number; frame: object; owns(): boolean; contextCurrent(): boolean };
type HandlerResult<T> = Promise<T> | T;

function sessionTransport(origin: MetaprojectOrigin, jars: WeakMap<SessionTransport, Session>): SessionTransport {
  const jar = createPartition(origin);
  const request = chromiumRequest(jar, origin);
  let server: MetaprojectServer | undefined;
  const transport: SessionTransport = {
    async authenticate(credentials, signal) {
      try { server = await recognizeServer({ origin, jar, request }, signal); }
      catch (error) { return authenticationFailure(error); }
      return server.authenticate(credentials, signal);
    },
    client(options) {
      if (!server) throw new WebFailure('stale');
      return server.client(options);
    },
    async retire(logout) {
      try { if (logout) await server?.logout(AbortSignal.timeout(2500)); }
      finally { await Promise.allSettled([jar.clearStorageData(), jar.clearCache(), jar.closeAllConnections()]); }
    },
  };
  jars.set(transport, jar);
  return transport;
}

/** Register only the dedicated Metaproject channels and keep their owner checks independent of generic IPC. */
export function registerMetaprojectIpc(options: MetaprojectIpcOptions): MetaprojectLifecycle {
  const { settings, send } = options;
  const account = new RememberedAccount({
    read: () => settings.readMetaprojectPrivate('metaproject_restore_grant_v1'),
    write: (grant, origin) => settings.writeMetaprojectPrivate({ metaproject_restore_grant_v1: grant, ...(origin ? { metaproject_base_url: origin } : {}) }),
    legacyUsername: () => settings.get('metaproject_last_username'),
  }, options.keyring, options.allowLoopbackHttp);
  const jars = new WeakMap<SessionTransport, Session>();
  const session = new SessionService({
    configuredOrigin: String(settings.get('metaproject_base_url') ?? ''), allowLoopback: options.allowLoopbackHttp, account,
    transport: origin => sessionTransport(origin, jars),
    publish: state => { board.invalidate(state.epoch); send('metaproject:session-changed', state); },
    chat: (epoch, event, payload) => send('metaproject:chat-event', { epoch, event, payload }),
    moved: (from, to) => settings.writeMetaprojectPrivate({ metaproject_moved_origins_v1: { ...movedOrigins(settings), [from]: to } }),
  });
  const assignment = new AssignmentService({
    projects: options.projects, roots: options.roots, settings, session, allowLoopback: options.allowLoopbackHttp,
    changed: projectId => { board.drop(projectId); send('metaproject:assignment-changed', { projectId }); },
  });
  const board = new BoardController({ assignments: assignment, session, openExternal: options.openExternal,
    guest(ownerId, live, events) {
      const owner = options.owner();
      const jar = jars.get(live.transport);
      if (!owner || owner.isDestroyed() || owner.id !== ownerId || !jar) throw new WebFailure('stale');
      return createBoardGuest(owner, jar, live.origin, events, live.client.board);
    },
    state: state => send('metaproject:board-state', state),
    candidate: candidate => send('metaproject:board-external-candidate', candidate),
    returnFocus: viewId => send('metaproject:board-return-focus', { viewId }),
  });
  let context = 0;
  const bound = bindOwner(options, () => context);
  registerSessionHandlers(bound, session);
  registerAssignmentHandlers(bound, assignment);
  registerTicketHandlers(bound, new TicketService({ assignments: assignment, session }));
  registerBoardHandlers(bound, board);
  registerChatHandlers(bound, session, options.chat ?? (() => null));
  assignment.captureLegacy();
  return {
    start: () => session.start(),
    dispose: () => { board.drop(); session.dispose(); bound.dispose(); },
    detachBoard: () => { context += 1; board.drop(); },
    projectContextChanged: () => { context += 1; board.drop(); },
    projectAuthorityChanged: () => board.projectAuthorityChanged(),
  };
}

function bindOwner(options: MetaprojectIpcOptions, context: () => number) {
  const channels = new Set<string>();
  function raw<I, O>(channel: string, schema: z.ZodType<I>, handle: (input: I, scope: Scope) => HandlerResult<O>, reject?: (reason: 'invalid-input' | 'stale') => O): void {
    channels.add(channel);
    options.ipcMain.handle(channel, async (event, input: unknown) => {
      const owner = options.authorize(event);
      const frame = event.senderFrame;
      const parsed = schema.safeParse(input);
      if (!owner || !frame || !parsed.success) {
        const reason = owner && frame ? 'invalid-input' : 'stale';
        if (reject) return reject(reason);
        throw new WebFailure(reason);
      }
      const generation = context();
      const owns = (): boolean => options.authorize(event) === owner && event.senderFrame === frame;
      return handle(parsed.data, { ownerId: owner.id, frame, owns, contextCurrent: () => owns() && context() === generation });
    });
  }
  function result<I, O>(channel: string, schema: z.ZodType<I>, handle: (input: I, scope: Scope) => HandlerResult<MetaprojectResult<O>>): void {
    raw(channel, schema, async (input, scope) => {
      try { return await handle(input, scope); }
      catch (error) { return failure(failureReason(error)); }
    }, failure);
  }
  return { raw, result, dispose: () => { for (const channel of channels) options.ipcMain.removeHandler(channel); } };
}

type Binder = ReturnType<typeof bindOwner>;
function registerSessionHandlers({ raw, result }: Binder, session: SessionService): void {
  raw('metaproject:session-status', requests['metaproject:session-status'], () => session.snapshot());
  result('metaproject:session-login', requests['metaproject:session-login'], input => session.login(input));
  result('metaproject:session-code', requests['metaproject:session-code'], input => session.confirmCode(input));
  raw('metaproject:session-cancel', requests['metaproject:session-cancel'], ({ attemptId }) => session.cancel(attemptId));
  result('metaproject:session-retry', requests['metaproject:session-retry'], input => session.retry(input.epoch));
  result('metaproject:session-logout', requests['metaproject:session-logout'], input => session.logout(input.epoch));
  result('metaproject:session-origin', requests['metaproject:session-origin'], input => session.changeOrigin(input.epoch, input.origin));
}

function registerAssignmentHandlers({ result }: Binder, assignment: AssignmentService): void {
  const operations = new AssignmentOperations();
  result('metaproject:assignment-get', requests['metaproject:assignment-get'], input => assignment.get(input.projectId));
  result('metaproject:assignment-list', requests['metaproject:assignment-list'], input => assignment.list(input.epoch));
  result('metaproject:assignment-companies', requests['metaproject:assignment-companies'], input => assignment.companies(input.epoch));
  result('metaproject:assignment-save', requests['metaproject:assignment-save'], (input, scope) => operations.run(input, scope, owns => assignment.save(input, owns)));
  result('metaproject:assignment-remove', requests['metaproject:assignment-remove'], (input, scope) => operations.run(input, scope, owns => assignment.remove(input, owns)));
  result('metaproject:assignment-create', requests['metaproject:assignment-create'], (input, scope) => operations.run(input, scope, owns => assignment.create(input, owns)));
  result('metaproject:assignment-cancel', requests['metaproject:assignment-cancel'], (input, scope) => operations.cancel(input, scope.frame));
}

function registerTicketHandlers({ result }: Binder, tickets: TicketService): void {
  result('metaproject:tickets-find', requests['metaproject:tickets-find'], input => tickets.find(input));
  result('metaproject:tickets-list', requests['metaproject:tickets-list'], input => tickets.list(input));
  result('metaproject:tickets-start', requests['metaproject:tickets-start'], input => tickets.start(input));
}

function registerBoardHandlers({ result }: Binder, board: BoardController): void {
  result('metaproject:board-open', requests['metaproject:board-open'], (input, scope) => board.open(input, scope.ownerId));
  result('metaproject:board-layout', requests['metaproject:board-layout'], (input, scope) => board.layout(scope.ownerId, input.viewId, input.bounds));
  result('metaproject:board-focus', requests['metaproject:board-focus'], (input, scope) => board.focus(scope.ownerId, input.viewId));
  result('metaproject:board-close', requests['metaproject:board-close'], (input, scope) => board.close(scope.ownerId, input.viewId));
  result('metaproject:board-browser', requests['metaproject:board-browser'], input => board.browser(input));
  result('metaproject:board-external', requests['metaproject:board-external'], (input, scope) => board.external(scope.ownerId, input.viewId, input.candidateId));
  result('metaproject:board-dismiss-external', requests['metaproject:board-dismiss-external'], (input, scope) => board.dismissExternal(scope.ownerId, input.viewId, input.candidateId));
}

const positive = z.number().int().positive();
const chatMessage = z.string().min(1).max(64 * 1024);
const chatChannel = { epoch, channelId: positive };
const chatProject = { ...chatChannel, projectId: positive };
const chatWithMessage = { ...chatProject, messageId: positive };
const attachmentName = z.string().min(1).max(180).refine(name => !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name));
type ChatChannel = Extract<keyof IpcContract, `metaproject:${string}`>;

function chatHandlers({ raw }: Binder, session: SessionService) {
  return <C extends ChatChannel, I extends { epoch: number }>(channel: C, schema: z.ZodType<I>, act: (client: MetaprojectClient, input: I, owns: () => boolean) => HandlerResult<IpcContract[C]['response']>): void => {
    raw(channel, schema, async (input, scope) => {
      const live = session.client(input.epoch);
      if (!live) throw new WebFailure(session.snapshot().epoch === input.epoch ? 'signed-out' : 'stale');
      const current = (): boolean => scope.owns() && session.client(input.epoch) === live;
      const { client } = live;
      if (!(client instanceof MetaprojectClient)) throw new WebFailure('unavailable');
      try {
        const value = await act(client, input, current);
        if (!current()) throw new WebFailure('stale');
        return value;
      } catch (error) { throw new WebFailure(failureReason(error)); }
    });
  };
}

function registerChatHandlers(binder: Binder, session: SessionService, chatBus: () => ChatService | null): void {
  const chat = chatHandlers(binder, session);
  chat('metaproject:list-channels', z.strictObject({ epoch, projectId: positive }), async (client, input) => ({ channels: await client.listChannels(input.projectId) }));
  chat('metaproject:list-all-channels', z.strictObject({ epoch, scope: z.union([z.enum(['all', 'global']), positive]) }), async (client, input) => ({ channels: await client.listAllChannels(input.scope) }));
  chat('metaproject:list-messages', z.strictObject({ ...chatChannel, projectId: positive, limit: positive.max(100).optional() }), async (client, input) => ({ messages: await client.listMessages(input.projectId, input.channelId, input.limit ?? 50) }));
  chat('metaproject:list-users', z.strictObject({ epoch }), async client => ({ users: await client.listUsers() }));
  chat('metaproject:create-channel', z.strictObject({ epoch, projectId: positive.nullable(), name: z.string().min(1).max(80), description: z.string().max(255).optional(), isPrivate: z.boolean().optional() }), async (client, input) => {
    const channel = await client.createChannel({ projectId: input.projectId, name: input.name, description: input.description, isPrivate: input.isPrivate });
    return { channel: { id: channel.id, project_id: channel.project_id, name: channel.name, is_private: channel.is_private } };
  });
  registerAttachmentHandler(chat, chatBus);
  registerChatMutations(chat, chatBus);
}

function registerAttachmentHandler(chat: ReturnType<typeof chatHandlers>, chatBus: () => ChatService | null): void {
  chat('metaproject:download-attachment', z.strictObject({ epoch, projectId: positive, attachmentId: positive, filename: attachmentName }), async (client, input, current) => {
    const bytes = await client.fetchAttachment(input.projectId, input.attachmentId);
    if (!current()) throw new WebFailure('stale');
    return { path: writeAttachment(bytes, input.filename) };
  });
  const mime = z.string().max(256).regex(/^[\w./+-]{1,120}$/);
  const absolutePath = z.string().min(1).max(4096);
  chat('metaproject:upload-attachment', z.strictObject({
    epoch, projectId: positive, channelId: positive, messageId: positive,
    path: absolutePath, filename: attachmentName, mimeType: mime,
  }), async (client, input, current) => {
    const bytes = readLocalAttachment(input.path);
    if (!current()) throw new WebFailure('stale');
    const ack = await client.uploadAttachment({ projectId: input.projectId, channelId: input.channelId, messageId: input.messageId, filename: input.filename, mimeType: input.mimeType, bytes });
    return { attachment: { id: ack.id, filename: ack.filename, file_size: ack.file_size, mime_type: ack.mime_type ?? null } };
  });
  chat('metaproject:post-message-with-attachments', z.strictObject({
    epoch, projectId: positive, channelId: positive, message: chatMessage, parentMessageId: positive.nullish(),
    attachments: z.array(z.strictObject({ path: absolutePath, filename: attachmentName, mimeType: mime })).max(10),
  }), async (client, input, current) => {
    const { messageId } = await client.postMessage({ projectId: input.projectId, channelId: input.channelId, message: input.message, parentMessageId: input.parentMessageId });
    if (!current()) throw new WebFailure('stale');
    let uploaded = 0;
    for (const att of input.attachments) {
      if (!current()) break;
      const bytes = readLocalAttachment(att.path);
      await client.uploadAttachment({ projectId: input.projectId, channelId: input.channelId, messageId, filename: att.filename, mimeType: att.mimeType, bytes });
      uploaded += 1;
    }
    await bridgeIfAgent(chatBus(), { projectId: input.projectId, body: input.message });
    return { messageId, uploaded };
  });
}

async function bridgeIfAgent(bus: ChatService | null, input: { projectId: number; body: string }): Promise<void> {
  if (!bus) return;
  try { await bridgeMetaprojectMessageToAgentBus({ chat: bus }, input); }
  catch { /* bus failures must never fail the metaproject post */ }
}

const attachmentUploadCap = 25 * 1024 * 1024;

/** Read a renderer-supplied local file for upload. Rejects non-absolute, non-regular, oversize, or symlinked targets. */
function readLocalAttachment(path: string): Buffer {
  if (!isAbsolute(path)) throw new WebFailure('invalid-file');
  let stats;
  try { stats = lstatSync(path); }
  catch { throw new WebFailure('not-found'); }
  if (!stats.isFile()) throw new WebFailure('invalid-file');
  if (stats.size > attachmentUploadCap) throw new WebFailure('invalid-file');
  try { return readFileSync(path); }
  catch { throw new WebFailure('unavailable'); }
}

function registerChatMutations(chat: ReturnType<typeof chatHandlers>, chatBus: () => ChatService | null): void {
  chat('metaproject:join-channel', z.strictObject(chatChannel), (client, input) => client.joinChannel(input.channelId));
  chat('metaproject:send-message', z.strictObject({ ...chatProject, message: chatMessage, parentMessageId: positive.nullish() }), async (client, input) => {
    const result = await client.mutateChat({ ...input, kind: 'send' });
    await bridgeIfAgent(chatBus(), { projectId: input.projectId, body: input.message });
    return result;
  });
  chat('metaproject:send-global-message', z.strictObject({ ...chatChannel, message: chatMessage, parentMessageId: positive.nullish() }), (client, input, current) => client.sendGlobalMessage(input, current));
  chat('metaproject:mark-read', z.strictObject({ ...chatProject, lastMessageId: positive }), (client, input) => client.mutateChat({ ...input, kind: 'mark-read' }));
  chat('metaproject:edit-message', z.strictObject({ ...chatWithMessage, message: chatMessage }), (client, input) => client.mutateChat({ ...input, kind: 'edit' }));
  chat('metaproject:delete-message', z.strictObject(chatWithMessage), (client, input) => client.mutateChat({ ...input, kind: 'delete' }));
  chat('metaproject:pin-message', z.strictObject({ ...chatWithMessage, pinned: z.boolean() }), (client, input) => client.pinMessage({ projectId: input.projectId, channelId: input.channelId, messageId: input.messageId, pinned: input.pinned }));
  chat('metaproject:toggle-reaction', z.strictObject({ ...chatWithMessage, emoji: z.string().min(1).max(32) }), (client, input) => client.toggleReaction({ projectId: input.projectId, channelId: input.channelId, messageId: input.messageId, emoji: input.emoji }));
  chat('metaproject:search-channel', z.strictObject({ ...chatProject, query: z.string().max(1024), limit: positive.max(200).optional() }), (client, input) => client.searchChannel({ projectId: input.projectId, channelId: input.channelId, query: input.query, limit: input.limit ?? 50 }));
  chat('metaproject:list-dms', z.strictObject({ epoch, projectId: positive }), (client, input) => client.listDms(input.projectId));
}

function writeAttachment(bytes: Buffer, filename: string): string {
  const dir = app.getPath('downloads');
  const ext = extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  for (let index = 1; index <= 100; index++) {
    const path = join(dir, index === 1 ? filename : `${stem} (${index})${ext}`);
    try { writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 }); return path; }
    catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw new WebFailure('unavailable');
    }
  }
  throw new WebFailure('conflict');
}
