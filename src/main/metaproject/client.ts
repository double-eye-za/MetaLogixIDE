/** Protected Metaproject REST and identity-verified direct Chat WebSocket. */
import { io, NodeWebSocket, type Socket } from 'socket.io-client';
import type { Session } from 'electron';
import { z } from 'zod';
import { accountId, metaprojectRemoteProject, type MetaprojectOrigin, type RemoteProjectRef } from '@shared/metaproject-contract';
import { projectList, projectListCap, requireWebBody, webJson, WebFailure, type WebMutation, type WebRequest } from './web-session';
import { mutateChat, type ChatMutation } from './chat-mutations';

const id = z.number().int().positive();
const channel = z.object({ id, project_id: id.nullable(), name: z.string().max(1024), is_private: z.boolean() });
const user = z.object({ id, username: z.string().max(254), display_name: z.string().nullish().transform(value => value ?? undefined), avatar_url: z.string().max(4096).nullish().transform(value => value ?? null) });
const attachment = z.object({ id, filename: z.string().max(1024), file_size: z.number().int().nonnegative(), mime_type: z.string().max(256).nullish() });
const reactionEmoji = z.string().min(1).max(32);
const reactionsMap = z.record(reactionEmoji, z.array(z.object({ user_id: id, username: z.string().max(254), created_at: z.string().max(128).nullish() })));
const message = z.object({ id, channel_id: id, project_id: id.nullish(), user_id: id, user_name: z.string().optional(), user: user.nullable().optional().transform(value => value ?? undefined), message: z.string().max(64 * 1024), created_at: z.string().max(128), parent_message_id: id.nullable(), is_deleted: z.boolean().optional(), attachments: z.array(attachment).optional(), pinned_at: z.string().max(128).nullish(), reactions: reactionsMap.optional() });
const channels = z.object({ success: z.literal(true), channels: z.array(channel) });
const createdChannel = z.object({ success: z.literal(true), channel: channel.passthrough() });
const messages = z.object({ success: z.literal(true), messages: z.array(message) });
const users = z.object({ success: z.literal(true), users: z.array(user.pick({ id: true, username: true })) });
const project = z.object({ success: z.literal(true), project: metaprojectRemoteProject });
const identity = z.object({ status: z.literal('success'), user_id: accountId });
const socketMessage = z.object({ channel_id: id, message });
const socketDeleted = z.object({ channel_id: id, message_id: id });
const channelJoined = z.object({ channel_id: id });
type Join = { result: Promise<{ ok: true }>; finish(error?: WebFailure): void };
type GlobalSend = { readonly channelId: number; readonly message: string; readonly parentMessageId?: number | null };
const globalSendEvent = 'send_channel_message';
export interface CreateRemote { name: string; description?: string; projectType?: 'kanban' | 'sprint' | 'dcad'; company?: string }
interface ClientOptions {
  origin: MetaprojectOrigin;
  jar: Pick<Session, 'getUserAgent'> & { cookies: Pick<Session['cookies'], 'get'> };
  request: WebRequest;
  signal: AbortSignal;
  userId: number;
  changed(connected: boolean): void;
  rejected(): void;
  forward(event: string, payload: unknown): void;
}

/** Connects only while its lease is alive and samples the current jar on every handshake. */
export class MetaprojectClient {
  private socket: Socket | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private backoff = 1500;
  private probeAt = 0;
  private verified = false;
  private readonly joins = new Map<number, Join>();

  constructor(private readonly options: ClientOptions) {
    options.signal.addEventListener('abort', () => this.stop(), { once: true });
  }

  /** Start the single owned direct Chat connection. */
  start(): void { void this.connect(); }

  private stop(): void {
    clearTimeout(this.retry);
    clearTimeout(this.timer);
    this.verified = false;
    const socket = this.socket;
    this.socket = null;
    for (const join of this.joins.values()) join.finish(new WebFailure('network'));
    socket?.disconnect();
  }

  private async connect(): Promise<void> {
    const { jar, signal, origin } = this.options;
    if (signal.aborted) return;
    try {
      const cookies = await jar.cookies.get({ url: `${origin}/socket.io/?EIO=4&transport=websocket`, name: 'session' });
      if (signal.aborted) return;
      const [cookie] = cookies;
      if (cookies.length !== 1 || !cookie?.httpOnly || !/^[\x21-\x3a\x3c-\x7e]+$/.test(cookie.value)) throw new WebFailure('protocol');
      this.bind(io(origin, {
        autoConnect: false, forceNew: true, transports: [NodeWebSocket], upgrade: false, reconnection: false, timeout: 10_000,
        extraHeaders: { Cookie: `session=${cookie.value}`, Origin: origin, 'User-Agent': jar.getUserAgent() },
      }));
    } catch { this.reconnect(); }
  }

  private bind(socket: Socket): void {
    this.socket = socket;
    const disconnect = (): void => {
      if (this.socket !== socket) return;
      const wasVerified = this.verified;
      this.stop();
      this.options.changed(false);
      if (wasVerified) this.options.forward('disconnect', undefined);
      this.reconnect();
    };
    const ready = (): void => this.verify(socket);
    socket.on('connected', (raw: unknown) => {
      const result = identity.safeParse(raw);
      if (this.socket !== socket || !result.success) return;
      if (result.data.user_id !== this.options.userId) { this.options.rejected(); return; }
      if (socket.connected) ready();
      else socket.once('connect', ready);
    });
    socket.on('disconnect', disconnect);
    socket.on('connect_error', disconnect);
    socket.on('channel_joined', (raw: unknown) => {
      if (this.socket !== socket || !this.verified) return;
      const joined = channelJoined.safeParse(raw);
      if (joined.success) this.joins.get(joined.data.channel_id)?.finish();
    });
    this.forwardSocket(socket);
    this.timer = setTimeout(disconnect, 10_000);
    socket.connect();
  }

  private verify(socket: Socket): void {
    if (this.socket !== socket || this.verified) return;
    clearTimeout(this.timer);
    this.verified = true;
    this.backoff = 1500;
    this.options.changed(true);
    this.options.forward('connect', undefined);
  }

  private forwardSocket(socket: Socket): void {
    const events = { channel_message: socketMessage, channel_message_edited: socketMessage, channel_message_deleted: socketDeleted };
    for (const [event, schema] of Object.entries(events)) {
      socket.on(event, (payload: unknown) => {
        if (this.socket !== socket || !this.verified) return;
        const valid = schema.safeParse(payload);
        if (valid.success) this.options.forward(event, valid.data);
      });
    }
    socket.on('chat_error', () => {
      if (this.socket === socket && this.verified) this.options.forward('chat_error', { error: 'Chat operation failed' });
    });
  }

  private reconnect(): void {
    if (this.options.signal.aborted) return;
    if (Date.now() >= this.probeAt) {
      this.probeAt = Date.now() + 20_000;
      void this.listProjects().catch(() => undefined);
    }
    const delay = Math.min(15_000, this.backoff + Math.random() * 500);
    this.backoff = Math.min(15_000, this.backoff * 2);
    this.retry = setTimeout(() => this.start(), delay);
  }

  /** Wait for the reference's room-specific confirmation on the current verified socket. */
  async joinChannel(channelId: number): Promise<{ ok: true }> {
    const socket = this.socket;
    if (!this.verified || !socket?.connected) throw new WebFailure('network');
    const pending = this.joins.get(channelId);
    if (pending) return pending.result;
    if (this.joins.size >= 256) throw new WebFailure('conflict');
    const join = this.pendingJoin(channelId);
    this.joins.set(channelId, join);
    try { socket.emit('join_channel', { channel_id: channelId }); }
    catch { join.finish(new WebFailure('network')); }
    return join.result;
  }

  private pendingJoin(channelId: number): Join {
    let finish: Join['finish'] = () => undefined;
    const result = new Promise<{ ok: true }>((resolve, reject) => {
      const timer = setTimeout(() => finish(new WebFailure('network')), 5_000);
      finish = error => {
        clearTimeout(timer);
        this.joins.delete(channelId);
        if (error) reject(error);
        else resolve({ ok: true });
      };
    });
    return { result, finish: error => finish(error) };
  }

  /** Return acceptance only from one origin-bound, protected Chat mutation. */
  mutateChat(input: ChatMutation): Promise<{ ok: true }> {
    return mutateChat((path, schema, mutation) => this.read(path, schema, mutation), input);
  }

  /** Submit once on the same verified socket after a protected workspace membership read; not a delivery acknowledgement. */
  async sendGlobalMessage(input: GlobalSend, current: () => boolean): Promise<{ submitted: true }> {
    this.assertSendOwner(current);
    const socket = this.writableSocket();
    const visible = await this.listAllChannels('global');
    this.assertSendOwner(current);
    if (this.writableSocket() !== socket) throw new WebFailure('network');
    if (!visible.some(room => room.id === input.channelId && room.project_id === null)) throw new WebFailure('denied');
    emitGlobalMessage(socket, input);
    return { submitted: true };
  }

  private assertSendOwner(current: () => boolean): void {
    if (this.options.signal.aborted || !current()) throw new WebFailure('stale');
  }

  private writableSocket(): Socket {
    const socket = this.socket;
    if (!this.verified || !socket?.connected) throw new WebFailure('network');
    const engine = socket.io.engine;
    if (engine?.readyState !== 'open' || !engine.transport?.writable) throw new WebFailure('network');
    return socket;
  }

  private async read<T>(path: string, schema: z.ZodType<T>, mutation?: WebMutation): Promise<T> {
    const { jar, origin, request, signal } = this.options;
    try {
      let csrf: string | undefined;
      if (mutation) {
        const values = await jar.cookies.get({ url: new URL(path, origin).href, name: 'csrf_token' });
        csrf = values.length === 1 ? values[0]?.value : undefined;
        if (!csrf || !/^[a-zA-Z0-9._-]{1,2048}$/.test(csrf)) throw new WebFailure('protocol');
      }
      return webJson(await request({ path, signal, ...mutation, csrf, limit: projectListCap }), origin, schema);
    } catch (error) {
      if (error instanceof WebFailure && error.reason === 'expired') this.options.rejected();
      throw error;
    }
  }

  /** Read the current account's accessible project list. */
  async listProjects(): Promise<z.output<typeof projectList>['projects']> { return (await this.read('/api/projects', projectList)).projects; }
  /** Check current access and verify the project returned by the fixed route. */
  async checkProject(remoteId: RemoteProjectRef): Promise<void> {
    if (typeof remoteId !== 'number') throw new WebFailure('not-found');
    if ((await this.read(`/api/projects/${remoteId}`, project)).project.id !== remoteId) throw new WebFailure('protocol');
  }
  /** Create one remote project; never retry automatically. */
  async createProject(input: CreateRemote): Promise<z.output<typeof project>['project']> {
    return (await this.read('/api/projects', project, { json: { name: input.name, description: input.description ?? '', project_type: input.projectType ?? 'kanban' } })).project;
  }
  /** Read workspace or scoped Chat channels. */
  async listAllChannels(scope: 'all' | 'global' | number): Promise<z.output<typeof channels>['channels']> { return (await this.read(`/api/chat/channels/?scope=${scope}`, channels)).channels; }
  /** Only a clear "not found" says that the server runs without Chat. Trouble on the way says nothing about it. */
  async hasChat(): Promise<boolean> {
    try { await this.listAllChannels('global'); return true; }
    catch (error) { return !(error instanceof WebFailure && error.reason === 'not-found'); }
  }
  /** Read Chat channels belonging to a remote project. */
  async listChannels(projectId: number): Promise<Array<z.output<typeof channel> & { project_id: number }>> {
    return (await this.read(`/api/projects/${projectId}/chat/channels/`, channels)).channels.map(item => ({ ...item, project_id: item.project_id ?? projectId }));
  }
  /** Read Chat history with the required per-project route. */
  async listMessages(projectId: number, channelId: number, limit: number): Promise<z.output<typeof messages>['messages']> { return (await this.read(`/api/projects/${projectId}/chat/channels/${channelId}/messages/?limit=${limit}`, messages)).messages; }
  /** Read user summaries for Chat mentions. */
  async listUsers(): Promise<z.output<typeof users>['users']> { return (await this.read('/api/users', users)).users; }
  /** Create a Chat channel. A null projectId creates a global/workspace channel; a number scopes it to that project. */
  async createChannel(input: { projectId: number | null; name: string; description?: string; isPrivate?: boolean }): Promise<z.output<typeof createdChannel>['channel']> {
    const payload = await this.read('/api/chat/channels/', createdChannel, { json: { name: input.name, description: input.description ?? '', is_private: input.isPrivate ?? false, project_id: input.projectId } });
    return payload.channel;
  }
  /** Post a text message and return its server-side id. Mirrors mutateChat('send') but keeps the id for attachment flows. */
  async postMessage(input: { projectId: number; channelId: number; message: string; parentMessageId?: number | null }): Promise<{ messageId: number }> {
    const schema = z.object({ success: z.literal(true), message: z.object({ id, channel_id: id }) });
    const path = `/api/projects/${input.projectId}/chat/channels/${input.channelId}/messages/`;
    const reply = await this.read(path, schema, { method: 'POST', json: { message: input.message, parent_message_id: input.parentMessageId ?? null } });
    if (reply.message.channel_id !== input.channelId) throw new WebFailure('protocol');
    return { messageId: reply.message.id };
  }

  /** List the viewer's DM threads for one project. Server returns each thread's participants and per-viewer unread count. */
  async listDms(projectId: number): Promise<{ dms: Array<{ id: number; project_id: number; is_group: boolean; title: string | null; created_at: string | null; participants: Array<{ id: number; username: string; avatar_url?: string | null }>; unread_count?: number }> }> {
    const participant = z.object({ id, username: z.string().max(254), avatar_url: z.string().nullish() });
    const dmThread = z.object({ id, project_id: id, is_group: z.boolean(), title: z.string().max(255).nullable(), created_at: z.string().max(128).nullable(), participants: z.array(participant).max(256), unread_count: z.number().int().nonnegative().optional() });
    const schema = z.object({ dms: z.array(dmThread).max(2048) });
    return this.read(`/api/projects/${projectId}/chat/dms/`, schema);
  }

  /** Full-text search within one channel. Server trims the query and caps the result count. */
  async searchChannel(input: { projectId: number; channelId: number; query: string; limit?: number }): Promise<{ query: string; messages: z.output<typeof message>[] }> {
    const schema = z.object({ query: z.string().max(1024), count: z.number().int().nonnegative(), messages: z.array(message) });
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const path = `/api/projects/${input.projectId}/chat/channels/${input.channelId}/search/?q=${encodeURIComponent(input.query)}&limit=${limit}`;
    const reply = await this.read(path, schema);
    return { query: reply.query, messages: reply.messages };
  }

  /** Toggle one emoji reaction on a message. Server flips add/remove based on current state and returns the full grouped reactions map. */
  async toggleReaction(input: { projectId: number; channelId: number; messageId: number; emoji: string }): Promise<{ added: boolean; reactions: z.output<typeof reactionsMap> }> {
    const schema = z.object({ message_id: id, added: z.boolean(), reactions: reactionsMap });
    const path = `/api/projects/${input.projectId}/chat/channels/${input.channelId}/messages/${input.messageId}/reactions/`;
    const reply = await this.read(path, schema, { method: 'POST', json: { emoji: input.emoji } });
    if (reply.message_id !== input.messageId) throw new WebFailure('protocol');
    return { added: reply.added, reactions: reply.reactions };
  }

  /** Pin or unpin one message. Server emits `chat.message.pinned` on success and returns the updated message. */
  async pinMessage(input: { projectId: number; channelId: number; messageId: number; pinned: boolean }): Promise<{ pinned: boolean }> {
    const schema = z.object({ id, channel_id: id, pinned_at: z.string().max(128).nullish() });
    const path = `/api/projects/${input.projectId}/chat/channels/${input.channelId}/messages/${input.messageId}/pin/`;
    const reply = await this.read(path, schema, { method: 'POST', json: { pinned: input.pinned } });
    if (reply.channel_id !== input.channelId || reply.id !== input.messageId) throw new WebFailure('protocol');
    return { pinned: reply.pinned_at != null };
  }

  /** Upload one file as a multipart POST to an existing message; server emits the chat.message.attachment event. */
  async uploadAttachment(input: { projectId: number; channelId: number; messageId: number; filename: string; mimeType: string; bytes: Buffer }): Promise<z.output<typeof attachment>> {
    const body = buildFilePart('file', input.filename, input.mimeType, input.bytes);
    const path = `/api/projects/${input.projectId}/chat/channels/${input.channelId}/messages/${input.messageId}/attachments/`;
    return this.read(path, attachment, { method: 'POST', raw: body });
  }

  /** Download bounded binary data without following redirects. */
  async fetchAttachment(projectId: number, attachmentId: number): Promise<Buffer> {
    const { origin, request, signal } = this.options;
    try {
      const reply = await request({ path: `/api/projects/${projectId}/chat/attachments/${attachmentId}/download`, signal, limit: 25 * 1024 * 1024 });
      return requireWebBody(reply, origin, true);
    } catch (error) {
      if (error instanceof WebFailure && error.reason === 'expired') this.options.rejected();
      throw error;
    }
  }
}

/** Build a one-part `multipart/form-data` body carrying a single file field. Filename + mime type land in the Content-Disposition / Content-Type headers verbatim. */
export function buildFilePart(field: string, filename: string, mimeType: string, bytes: Buffer): { contentType: string; bytes: Buffer } {
  const safeField = field.replace(/[\r\n"]/g, '');
  const safeFile = filename.replace(/[\r\n"\\]/g, '_');
  const safeMime = /^[\w./+-]{1,120}$/.test(mimeType) ? mimeType : 'application/octet-stream';
  const boundary = `----metaide-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${safeField}"; filename="${safeFile}"\r\nContent-Type: ${safeMime}\r\n\r\n`,
    'utf8');
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { contentType: `multipart/form-data; boundary=${boundary}`, bytes: Buffer.concat([head, bytes, tail]) };
}

function emitGlobalMessage(socket: Socket, input: GlobalSend): void {
  const body = { channel_id: input.channelId, message: input.message, parent_message_id: input.parentMessageId ?? null };
  let outgoing = false;
  function dispatched(event: unknown, payload: unknown): void {
    if (event === globalSendEvent && payload === body) outgoing = true;
  }
  socket.onAnyOutgoing(dispatched);
  try { socket.volatile.emit(globalSendEvent, body); }
  catch { throw new WebFailure('network'); }
  finally {
    socket.offAnyOutgoing(dispatched);
    // Socket.IO can buffer even volatile packets when the heartbeat expires on a writable transport.
    const pending = socket.sendBuffer.findIndex(({ data }: { data?: unknown }) => Array.isArray(data) && data[0] === globalSendEvent && data[1] === body);
    if (pending !== -1) socket.sendBuffer.splice(pending, 1);
  }
  if (!outgoing) throw new WebFailure('network');
}
