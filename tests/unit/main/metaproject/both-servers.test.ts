import { EventEmitter } from 'node:events';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { expect, it, vi } from 'vitest';
import { EARLIER_METAPROJECT_ADDRESSES, METAPROJECT_ADDRESS } from '@shared/metaproject-address';
import { registerMetaprojectIpc, type MetaprojectIpcOptions } from '@main/metaproject/ipc-handlers';

const electron = vi.hoisted(() => ({ request: vi.fn(), partition: vi.fn() }));
vi.mock('electron', () => ({ app: {}, net: { request: electron.request }, session: { fromPartition: electron.partition } }));
const socket = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: socket.io, NodeWebSocket: vi.fn() }));

const origin = 'https://example.test';
const uid = '0192f0c1-7a10-7000-8000-00000000002a';
const credentials = { username: 'nora@example.test', password: 'fixture-only', remember: true };
const attemptId = 'c6a1f0a4-6a3e-4f0e-9d6b-2f0c7f0d5a11';

interface Asked { origin: string; method: string; path: string; headers: Record<string, string>; body: string; jar: object }
interface Answer { status: number; type?: string; body?: unknown; location?: string }
type Server = (asked: Asked) => Answer | 'offline';

/** The earlier server: a token on the sign-in page, numbers, and a redirect for everybody it doesn't know. */
function classic(chat = () => true): Server {
  const known = new WeakSet<object>();
  return ({ method, path, headers, jar }) => {
    if (path === '/auth/login' && method === 'GET') return { status: 200, type: 'text/html', body: '<meta name="csrf-token" content="token">' };
    if (path === '/auth/login') {
      if (headers['X-CSRFToken'] !== 'token') return { status: 400, body: {} };
      known.add(jar);
      return { status: 200, body: { success: true, user: { id: 3, username: 'nora' } } };
    }
    if (!known.has(jar)) return { status: 302, location: `/auth/login?next=${encodeURIComponent(path)}` };
    if (path === '/auth/logout') { known.delete(jar); return { status: 302, location: '/' }; }
    if (path === '/api/projects') return { status: 200, body: { success: true, projects: [{ id: 27, name: 'Billing' }] } };
    if (path.startsWith('/api/chat/channels/') && chat()) return { status: 200, body: { success: true, channels: [] } };
    return { status: 404, body: { success: false } };
  };
}

/** The new server: announces itself, checks the origin of every write and knows people by address. */
function next(at = origin): Server {
  const known = new WeakSet<object>();
  return ({ method, path, headers, body, jar }) => {
    if (path === '/api/agents/mcp.json') return { status: 200, body: { mcpServers: { metaproject: { type: 'http', url: `${at}/mcp` } } } };
    if (!path.startsWith('/api/')) return { status: 200, type: 'text/html', body: '<div id="root"></div>' };
    if (method !== 'GET' && (headers.Origin !== at || headers['Content-Type'] !== 'application/json')) return { status: 403, body: { code: 'REFUSED' } };
    if (path === '/api/auth/sign-in/email') {
      const { email, password } = JSON.parse(body) as { email: string; password: string };
      if (email !== credentials.username || password !== credentials.password) return { status: 401, body: { code: 'INVALID_EMAIL_OR_PASSWORD' } };
      known.add(jar);
      return { status: 200, body: { user: {} } };
    }
    if (path === '/api/auth/sign-out') { known.delete(jar); return { status: 200, body: { success: true } }; }
    if (!known.has(jar)) return { status: 401, body: { code: 'REFUSED' } };
    if (path === '/api/projects') return { status: 200, body: { person: { id: 'p-1', name: 'Nora', mail: credentials.username }, companies: [{ id: 'c-1', name: 'North', create: true }], projects: [{ id: uid, key: 'BIL', name: 'Billing', company: 'c-1', address: '/bil/board', former: [27] }] } };
    return { status: 404, body: { error: 'missing' } };
  };
}

function setup(first: Server, address = origin) {
  let server = first;
  const asked: Asked[] = [];
  electron.request.mockReset();
  socket.io.mockReset();
  socket.io.mockImplementation(() => Object.assign(new EventEmitter(), { connect: vi.fn(), disconnect: vi.fn(), connected: false }));
  electron.partition.mockImplementation(() => ({
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), setDevicePermissionHandler: vi.fn(), setDisplayMediaRequestHandler: vi.fn(),
    on: vi.fn(), webRequest: { onBeforeRequest: vi.fn() }, getUserAgent: () => 'fixture',
    cookies: { get: async () => [{ value: 'cookie', httpOnly: true }] },
    clearStorageData: vi.fn(async () => undefined), clearCache: vi.fn(async () => undefined), closeAllConnections: vi.fn(async () => undefined),
  }));
  electron.request.mockImplementation(({ url, method, session }: { url: string; method: string; session: object }) => {
    const bus = new EventEmitter();
    const headers: Record<string, string> = {};
    return {
      on: bus.on.bind(bus), abort: vi.fn(), setHeader: (name: string, value: string) => { headers[name] = value; },
      end: (body = '') => {
        const { pathname, search, origin: at } = new URL(url);
        const entry = { origin: at, method, path: pathname + search, headers, body, jar: session };
        asked.push(entry);
        queueMicrotask(() => {
          const answer = server(entry);
          if (answer === 'offline') { bus.emit('error', new Error('offline')); return; }
          if (answer.location) { bus.emit('redirect', answer.status, method, answer.location); return; }
          const response = Object.assign(new EventEmitter(), { statusCode: answer.status, headers: { 'content-type': answer.type ?? 'application/json' } });
          bus.emit('response', response);
          response.emit('data', Buffer.from(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)));
          response.emit('end');
        });
      },
    };
  });
  const channels = new Map<string, (event: IpcMainInvokeEvent, input?: unknown) => Promise<unknown>>();
  const owner = { id: 1 } as BrowserWindow;
  const trusted = { sender: owner, senderFrame: {} } as unknown as IpcMainInvokeEvent;
  const secrets = new Map<string, string>();
  const stored: Record<string, unknown> = { metaproject_base_url: address };
  const lifecycle = registerMetaprojectIpc({
    ipcMain: { handle: (channel: string, handler: (event: IpcMainInvokeEvent, input?: unknown) => unknown) => { channels.set(channel, async (event, input) => handler(event, input)); }, removeHandler: vi.fn() },
    settings: { get: (key: string) => stored[key] ?? '', readMetaprojectPrivate: (key: string) => stored[key], writeMetaprojectPrivate: (changes: object) => { Object.assign(stored, changes); } },
    keyring: {
      getPassword: async (_service: string, account: string) => secrets.get(account) ?? null,
      setPassword: async (_service: string, account: string, value: string) => { secrets.set(account, value); },
      deletePassword: async (_service: string, account: string) => secrets.delete(account),
    },
    projects: {}, roots: { list: () => [] }, allowLoopbackHttp: false, owner: () => owner, authorize: () => owner, send: vi.fn(), openExternal: vi.fn(),
  } as unknown as MetaprojectIpcOptions);
  const call = async (channel: string, input?: unknown) => channels.get(channel)?.(trusted, input);
  const status = async () => await call('metaproject:session-status') as { epoch: number; phase: string };
  const login = async (values: object = {}) => call('metaproject:session-login', { ...credentials, attemptId, epoch: (await status()).epoch, ...values });
  return { asked, call, status, login, lifecycle, secrets, stored, paths: () => asked.map(entry => `${entry.method} ${entry.path}`), use: (following: Server) => { server = following; } };
}

it('works with the earlier server as before, after one question it has no answer to', async () => {
  const ide = setup(classic());
  await expect(ide.login()).resolves.toMatchObject({ ok: true, value: { phase: 'signed-in', actor: { id: 3, username: 'nora' } } });
  expect(ide.paths()).toEqual(['GET /api/agents/mcp.json', 'GET /auth/login', 'POST /auth/login', 'GET /api/projects', 'GET /api/chat/channels/?scope=global']);
  expect(ide.asked[2]?.headers).toEqual({ Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRFToken': 'token', Referer: `${origin}/auth/login`, Origin: origin });
  await vi.waitFor(() => expect(socket.io).toHaveBeenCalledOnce());
  expect(await ide.status()).not.toHaveProperty('chat');
  const { epoch } = await ide.status();
  await expect(ide.call('metaproject:assignment-companies', { epoch })).resolves.toEqual({ ok: true, value: { epoch, companies: [] } });
  await expect(ide.call('metaproject:list-all-channels', { epoch, scope: 'all' })).resolves.toEqual({ channels: [] });
  const before = ide.asked.length;
  const folder = { epoch, projectId: 7 };
  for (const [channel, input] of [['find', { keys: ['BIL-7'] }], ['list', {}], ['start', { ticket: 'id-1' }]] as const) {
    await expect(ide.call(`metaproject:tickets-${channel}`, { ...folder, ...input })).resolves.toEqual({ ok: false, reason: 'unavailable' });
  }
  expect(ide.asked).toHaveLength(before);
  await ide.call('metaproject:session-logout', { epoch });
  expect(ide.paths().at(-1)).toBe('GET /auth/logout');
  ide.lifecycle.dispose();
});

it('notices that the earlier server runs without chat, and that it has it again after a restart', async () => {
  let chat = false;
  const ide = setup(classic(() => chat));
  await ide.login();
  await vi.waitFor(async () => expect(await ide.status()).toMatchObject({ phase: 'signed-in', chat: false }));
  await vi.waitFor(() => expect(socket.io).toHaveBeenCalledOnce());
  chat = true;
  const live = socket.io.mock.results[0]!.value as EventEmitter & { connected: boolean };
  live.connected = true;
  live.emit('connected', { status: 'success', user_id: 3 });
  await vi.waitFor(async () => expect(await ide.status()).not.toHaveProperty('chat'));
  expect(await ide.status()).toMatchObject({ phase: 'signed-in', connected: true });
  ide.lifecycle.dispose();
});

it('takes trouble with the channels for trouble, not for a server without chat', async () => {
  const usual = classic();
  const ide = setup(asked => asked.path.startsWith('/api/chat/') ? { status: 503, body: {} } : usual(asked));
  await ide.login();
  await vi.waitFor(() => expect(ide.paths()).toContain('GET /api/chat/channels/?scope=global'));
  await new Promise(done => { setTimeout(done, 20); });
  expect(await ide.status()).not.toHaveProperty('chat');
  ide.lifecycle.dispose();
});

it('works with the new server and leaves chat alone there', async () => {
  const ide = setup(next());
  await expect(ide.login()).resolves.toMatchObject({ ok: true, value: { phase: 'signed-in', connected: false, remembered: true, actor: { id: null, uid: 'p-1' } } });
  expect(await ide.status()).toMatchObject({ chat: false });
  const { epoch } = await ide.status();
  await expect(ide.call('metaproject:assignment-list', { epoch })).resolves.toEqual({ ok: true, value: { epoch, projects: [{ uid, name: 'Billing', identifier: 'BIL' }] } });
  await expect(ide.call('metaproject:assignment-companies', { epoch })).resolves.toEqual({ ok: true, value: { epoch, companies: [{ id: 'c-1', name: 'North' }] } });
  const before = ide.asked.length;
  for (const [channel, input] of [['list-all-channels', { scope: 'all' }], ['list-users', {}], ['list-dms', { projectId: 27 }], ['join-channel', { channelId: 8 }], ['send-global-message', { channelId: 8, message: 'hello' }]] as const) {
    await expect(ide.call(`metaproject:${channel}`, { epoch, ...input })).rejects.toThrow('unavailable');
  }
  expect(ide.asked).toHaveLength(before);
  expect(socket.io).not.toHaveBeenCalled();
  await ide.call('metaproject:session-logout', { epoch });
  expect(ide.asked.at(-1)).toMatchObject({ method: 'POST', path: '/api/auth/sign-out', body: '{}', headers: { Origin: origin } });
  expect(ide.secrets.size).toBe(0);
  ide.lifecycle.dispose();
});

it('keeps a remembered person signed in when the new server takes over, and when it is taken back', async () => {
  const ide = setup(classic());
  await ide.login();
  // Two renewals within a minute count as a loop, so let time pass between the two moves.
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    for (const [server, actorId, actor] of [[next(), 'p-1', { uid: 'p-1' }], [classic(), 3, { id: 3 }]] as const) {
      now += 120_000;
      ide.use(server);
      const { epoch } = await ide.status();
      await expect(ide.call('metaproject:assignment-list', { epoch })).resolves.toEqual({ ok: false, reason: 'expired' });
      await vi.waitFor(async () => expect(await ide.status()).toMatchObject({ phase: 'signed-in', actor, remembered: true }));
      expect(ide.secrets.size).toBe(1);
      expect(ide.stored.metaproject_restore_grant_v1).toMatchObject({ origin, actorId });
    }
  } finally { clock.mockRestore(); ide.lifecycle.dispose(); }
});

it('restores the account at the next start whichever server answers then', async () => {
  const first = setup(classic());
  await first.login();
  first.lifecycle.dispose();
  const { secrets, stored } = first;
  for (const [server, actor] of [[next(), { uid: 'p-1' }], [classic(), { id: 3 }]] as const) {
    const ide = setup(server);
    Object.assign(ide.stored, stored);
    for (const [name, secret] of secrets) ide.secrets.set(name, secret);
    ide.lifecycle.start();
    await vi.waitFor(async () => expect(await ide.status()).toMatchObject({ phase: 'signed-in', actor, remembered: true }));
    Object.assign(stored, ide.stored);
    secrets.clear();
    for (const [name, secret] of ide.secrets) secrets.set(name, secret);
    expect(secrets.size).toBe(1);
    ide.lifecycle.dispose();
  }
});

const moved = 'https://moved.test';
const page = '/api/agents/mcp.json';

it.each([307, 308])('follows a server to an address that answers for itself, without taking the password along (%i)', async status => {
  const there = next(moved);
  const ide = setup(classic());
  await ide.login();
  ide.lifecycle.dispose();
  const later = setup(asked => asked.origin === moved ? there(asked) : { status, location: `${moved}${asked.path}` });
  Object.assign(later.stored, ide.stored);
  for (const [name, secret] of ide.secrets) later.secrets.set(name, secret);
  later.lifecycle.start();
  await vi.waitFor(async () => expect(await later.status()).toMatchObject({ phase: 'signed-out', origin: moved, configuredOrigin: moved, detail: 'moved' }));
  expect(later.asked.map(entry => `${entry.method} ${entry.origin}${entry.path}`)).toEqual([`GET ${origin}${page}`, `GET ${moved}${page}`]);
  expect(later.asked[0]?.jar).not.toBe(later.asked[1]?.jar);
  expect(later.secrets.size).toBe(0);
  expect(later.stored).toMatchObject({ metaproject_base_url: moved, metaproject_moved_origins_v1: { [origin]: moved } });
  await expect(later.login()).resolves.toMatchObject({ ok: true, value: { phase: 'signed-in', origin: moved } });
  later.lifecycle.dispose();
});

it.each<[string, Answer, Answer | 'offline', string]>([
  ['a temporary redirect', { status: 302, location: `${moved}${page}` }, { status: 200 }, 'protocol'],
  ['another page', { status: 308, location: `${moved}/` }, { status: 200 }, 'protocol'],
  ['an address without encryption', { status: 308, location: `http://moved.test${page}` }, { status: 200 }, 'protocol'],
  ['an address with a query', { status: 308, location: `${moved}${page}?a=1` }, { status: 200 }, 'protocol'],
  ['an address that says nothing', { status: 308, location: `${moved}${page}` }, { status: 404, body: {} }, 'protocol'],
  ['an address that names another', { status: 308, location: `${moved}${page}` }, { status: 200, body: { mcpServers: { metaproject: { type: 'http', url: 'https://third.test/mcp' } } } }, 'protocol'],
  ['an address that moves on', { status: 308, location: `${moved}${page}` }, { status: 308, location: `https://third.test${page}` }, 'protocol'],
  ['an address that is down', { status: 308, location: `${moved}${page}` }, 'offline', 'network'],
])('stays where it is for %s', async (_name, here, there, reason) => {
  const ide = setup(asked => asked.origin === origin ? here : there);
  await expect(ide.login()).resolves.toEqual({ ok: false, reason });
  expect(await ide.status()).toMatchObject({ origin, configuredOrigin: origin });
  expect(ide.asked.every(entry => entry.method === 'GET')).toBe(true);
  expect(ide.stored).not.toHaveProperty('metaproject_moved_origins_v1');
  ide.lifecycle.dispose();
});

it('sends no password while nothing clear answers', async () => {
  const ide = setup(() => 'offline');
  await expect(ide.login()).resolves.toEqual({ ok: false, reason: 'network' });
  ide.use(() => ({ status: 503, body: {} }));
  await new Promise(resolve => setTimeout(resolve, 800));
  await expect(ide.login()).resolves.toEqual({ ok: false, reason: 'network' });
  expect(ide.paths()).toEqual(['GET /api/agents/mcp.json', 'GET /api/agents/mcp.json']);
  ide.lifecycle.dispose();
});

const [earlier = ''] = EARLIER_METAPROJECT_ADDRESSES;
/** An installation that was signed in at the earlier address, as the next release finds it after its migration. */
async function updated(username: string) {
  const before = setup(classic(), earlier);
  await before.login({ username });
  before.lifecycle.dispose();
  const ide = setup(next(METAPROJECT_ADDRESS), METAPROJECT_ADDRESS);
  ide.stored.metaproject_restore_grant_v1 = { ...before.stored.metaproject_restore_grant_v1 as object, origin: METAPROJECT_ADDRESS };
  for (const [name, secret] of before.secrets) ide.secrets.set(name, secret);
  ide.lifecycle.start();
  return ide;
}

it('keeps a remembered person signed in when the release brings the new address', async () => {
  const ide = await updated(credentials.username);
  await vi.waitFor(async () => expect(await ide.status()).toMatchObject({ phase: 'signed-in', origin: METAPROJECT_ADDRESS, remembered: true, actor: { uid: 'p-1' } }));
  expect(new Set(ide.asked.map(entry => entry.origin))).toEqual(new Set([METAPROJECT_ADDRESS]));
  expect(ide.stored.metaproject_restore_grant_v1).toMatchObject({ origin: METAPROJECT_ADDRESS, actorId: 'p-1' });
  expect(ide.secrets.size).toBe(1);
  ide.lifecycle.dispose();
});

it('asks somebody who signed in with a user name for the email address once, and sends nothing before', async () => {
  const ide = await updated('nora');
  await vi.waitFor(async () => expect(await ide.status()).toMatchObject({ phase: 'signed-out', origin: METAPROJECT_ADDRESS, detail: 'use-email' }));
  expect(ide.paths()).toEqual(['GET /api/agents/mcp.json']);
  await expect(ide.login()).resolves.toMatchObject({ ok: true, value: { phase: 'signed-in', remembered: true } });
  ide.lifecycle.dispose();
});

it('leads somebody who types an earlier address to the new one, and to the earlier server while that is back', async () => {
  const there = next(METAPROJECT_ADDRESS);
  const ide = setup(asked => asked.origin === METAPROJECT_ADDRESS ? there(asked) : { status: 307, location: `${METAPROJECT_ADDRESS}${asked.path}` }, METAPROJECT_ADDRESS);
  await ide.call('metaproject:session-origin', { epoch: (await ide.status()).epoch, origin: `${earlier}/` });
  await expect(ide.login()).resolves.toEqual({ ok: false, reason: 'expired', detail: 'moved' });
  expect(await ide.status()).toMatchObject({ phase: 'signed-out', origin: METAPROJECT_ADDRESS, detail: 'moved' });
  expect(ide.asked.every(entry => entry.method === 'GET')).toBe(true);
  await expect(ide.login()).resolves.toMatchObject({ ok: true, value: { phase: 'signed-in', origin: METAPROJECT_ADDRESS } });

  ide.use(classic());
  await ide.call('metaproject:session-origin', { epoch: (await ide.status()).epoch, origin: earlier });
  await expect(ide.login()).resolves.toMatchObject({ ok: true, value: { phase: 'signed-in', origin: earlier, actor: { id: 3 } } });
  ide.lifecycle.dispose();
});
