import { EventEmitter } from 'node:events';
import type { BrowserWindow, Session } from 'electron';
import { expect, it, vi } from 'vitest';
import { BoardController } from '@main/metaproject/board-controller';
import { guestReplyDecision } from '@main/metaproject/board-navigation';
import { classicBoard, nextBoard } from '@main/metaproject/board-rules';
import { createBoardGuest } from '@main/metaproject/board-view';
import { metaprojectRequests, parseMetaprojectOrigin, remoteProjectId } from '@shared/metaproject-contract';

const native = vi.hoisted(() => ({ view: vi.fn() }));
vi.mock('electron', () => ({ WebContentsView: function View() { return native.view() as object; }, net: {}, session: {} }));

const selected = parseMetaprojectOrigin('https://example.test', false);
if (!selected) throw new Error('invalid fixture origin');
const origin = selected;
const board = `${origin}/bil/board`;
const turn = () => new Promise<void>(resolve => queueMicrotask(resolve));

function setup() {
  const bus = new EventEmitter();
  let url = board;
  let onRequest: (details: object, callback: (answer: { cancel?: boolean }) => void) => void = () => undefined;
  let onReply = onRequest;
  const contents = {
    id: 42, mainFrame: {}, on: bus.on.bind(bus), loadURL: vi.fn(async () => undefined), getURL: () => url,
    setWindowOpenHandler: vi.fn(), isDestroyed: () => false, stop: vi.fn(), close: vi.fn(), focus: vi.fn(),
    getUserAgent: () => 'Chrome', setUserAgent: vi.fn(),
  };
  native.view.mockReturnValue({ webContents: contents, setBounds: vi.fn() });
  const jar = { webRequest: {
    onBeforeRequest: (listener: typeof onRequest) => { onRequest = listener; },
    onHeadersReceived: (listener: typeof onReply | null) => { if (listener) onReply = listener; },
  } } as unknown as Session;
  const events = { expire: vi.fn(), fail: vi.fn(), logout: vi.fn(), candidate: vi.fn(), returnFocus: vi.fn() };
  const guest = createBoardGuest({ isDestroyed: () => false } as BrowserWindow, jar, origin, events, nextBoard);
  const blocked = (path: string, method = 'GET', resourceType = 'xhr') => {
    let cancel: boolean | undefined;
    onRequest({ url: new URL(path, origin).href, method, resourceType, webContentsId: 42 }, answer => { cancel = answer.cancel; });
    return cancel;
  };
  const reply = (path: string, statusCode: number, location?: string) => {
    let cancel: boolean | undefined;
    onReply({ url: new URL(path, origin).href, resourceType: 'xhr', statusCode, webContentsId: 42, responseHeaders: location ? { location: [location] } : {} }, answer => { cancel = answer.cancel; });
    return cancel;
  };
  const redirect = (to: string) => {
    const event = { url: new URL(to, origin).href, isMainFrame: true, preventDefault: vi.fn() };
    bus.emit('will-redirect', event);
    return event.preventDefault.mock.calls.length > 0;
  };
  return { guest, contents, events, blocked, reply, redirect, land: (path: string) => { url = new URL(path, origin).href; } };
}

/** Where a ticket stands whose number another company uses too. */
const byId = '/ticket/0192f0c1-7a10-7000-8000-000000000301';
const place = { projectId: 7, revision: 'a'.repeat(64), viewId: 'c6a1f0a4-6a3e-4f0e-9d6b-2f0c7f0d5a11', epoch: 1 };

function boardOf(client: object) {
  const context = metaprojectRequests['metaproject:board-open'].parse(place);
  const remoteId = remoteProjectId.parse(27);
  const load = vi.fn(async () => ({ ok: true as const, value: undefined }));
  const live = { client } as never;
  const openExternal = vi.fn(async () => undefined);
  const controller = new BoardController({
    assignments: { get: () => ({ ok: true, value: { kind: 'linked', projectId: 7, localName: 'seven', localPath: '/seven', revision: context.revision, origin, remoteId } }) },
    session: { snapshot: () => ({ epoch: 1, phase: 'signed-out', origin, configuredOrigin: origin }), client: () => live, expire: vi.fn(), logout: vi.fn() },
    guest: () => ({ load, layout: () => true, focus: () => true, close: vi.fn() }),
    openExternal, state: vi.fn(), candidate: vi.fn(), returnFocus: vi.fn(),
  });
  return { context, controller, load, openExternal };
}

it('opens the address the server gives for the number in an old link', async () => {
  const checkProject = vi.fn(async () => '/bil/board');
  const { context, controller, load, openExternal } = boardOf({ checkProject });
  await expect(controller.open(context, 1)).resolves.toMatchObject({ ok: true, value: { phase: 'ready' } });
  expect(checkProject).toHaveBeenCalledWith(27);
  expect(load).toHaveBeenCalledWith(board);
  await controller.browser(context);
  expect(openExternal).toHaveBeenCalledWith(`${origin}/projects/27`);
});

it('opens a ticket where the server shows it, in the IDE and in the browser', async () => {
  const page = vi.fn(async () => '/ticket/BIL-9');
  const checkProject = vi.fn();
  const { context: board, controller, load, openExternal } = boardOf({ checkProject, tickets: { page } });
  const context = metaprojectRequests['metaproject:board-open'].parse({ ...place, ticket: 'OLD-4' });
  await expect(controller.open(context, 1)).resolves.toMatchObject({ ok: true, value: { phase: 'ready', ticket: 'OLD-4' } });
  expect(page).toHaveBeenCalledWith('OLD-4', 27);
  expect(load).toHaveBeenCalledWith(`${origin}/ticket/BIL-9`);
  expect(checkProject).not.toHaveBeenCalled();
  for (const page of ['/ticket/BIL-9', byId]) {
    await controller.browser({ projectId: board.projectId, revision: board.revision, page });
    expect(openExternal).toHaveBeenLastCalledWith(`${origin}${page}`);
  }
});

it('has no ticket to open on a server without them', async () => {
  const checkProject = vi.fn();
  const { controller, load } = boardOf({ checkProject });
  const context = metaprojectRequests['metaproject:board-open'].parse({ ...place, ticket: 'BIL-7' });
  await expect(controller.open(context, 1)).resolves.toMatchObject({ ok: true, value: { phase: 'error', reason: 'unavailable' } });
  expect(load).not.toHaveBeenCalled();
  expect(checkProject).not.toHaveBeenCalled();
});

it.each(['bil-7', 'BIL-7/edit', '../auth/login', 'BIL-7?x=1', ''])('takes no ticket called %j', ticket => {
  expect(metaprojectRequests['metaproject:board-open'].safeParse({ ...place, ticket }).success).toBe(false);
  expect(metaprojectRequests['metaproject:board-browser'].safeParse({ projectId: 7, revision: place.revision, page: `/ticket/${ticket}` }).success).toBe(false);
});

it('loads a board and follows it to other pages of the same project only', async () => {
  const { guest, contents, land } = setup();
  await expect(guest.load(board)).resolves.toEqual({ ok: true, value: undefined });
  expect(contents.loadURL).toHaveBeenCalledWith(board);
  land('/bil/list?group=person');
  await expect(guest.load(board)).resolves.toMatchObject({ ok: true });
  for (const path of ['/signin?to=%2Fbil%2Fboard', '/', '/bill/board', '/other/board']) {
    land(path);
    await expect(guest.load(board)).resolves.toEqual({ ok: false, reason: 'not-found' });
  }
});

it.each(['https://other.test/bil/board', `${board}?next=1`, `${board}#a`, `${origin}/projects/27`, `${origin}/api/projects`, `${origin}/auth/login`, `${origin}/bil`, 'https://a:b@example.test/bil/board'])('does not load %s', async address => {
  const { guest, contents } = setup();
  await expect(guest.load(address)).resolves.toEqual({ ok: false, reason: 'invalid-input' });
  expect(contents.loadURL).not.toHaveBeenCalled();
});

it('loads the page of a ticket and follows it to the board it belongs to', async () => {
  const { guest, contents, land } = setup();
  for (const ticket of [`${origin}/ticket/MPE-633`, `${origin}${byId}`]) {
    for (const path of ['/ticket/MPE-633', '/ticket/BIL-9', byId, '/bil/board?ticket=MPE-633', '/bil/list']) {
      land(path);
      await expect(guest.load(ticket)).resolves.toEqual({ ok: true, value: undefined });
    }
    expect(contents.loadURL).toHaveBeenLastCalledWith(ticket);
    for (const path of ['/signin?to=%2Fticket%2FMPE-633', '/', '/ticket', '/ticket/new', `${byId}/edit`, '/api/tickets', '/auth/login', '/projects/27']) {
      land(path);
      await expect(guest.load(ticket)).resolves.toEqual({ ok: false, reason: 'not-found' });
    }
  }
});

it.each([
  '/ticket', '/ticket/', '/ticket/new', '/ticket/board', '/ticket/mpe-633', '/ticket/MPE', '/ticket/MPE-', '/ticket/MPE-0', '/ticket/MPE-1234567', '/ticket/M-1',
  '/ticket/MPE-633/', '/ticket/MPE-633/edit', '/ticket/MPE-633%2Fedit', '/ticket/MPE-633?edit=1', '/ticket/MPE-633#edit', '/tickets/MPE-633/x', '/api/ticket/MPE-633', '/ticket/../api/tickets',
  `${byId}/`, `${byId}/edit`, `${byId}?edit=1`, `${byId}#edit`, `${byId}0`, byId.slice(0, -1), byId.toUpperCase().replace('/TICKET/', '/ticket/'), byId.replaceAll('-', ''), byId.replace('/ticket/', '/tickets/') + '/x',
])('does not load %s as a ticket', async path => {
  const { guest, contents } = setup();
  await expect(guest.load(`${origin}${path}`)).resolves.toEqual({ ok: false, reason: 'invalid-input' });
  expect(contents.loadURL).not.toHaveBeenCalled();
});

it('signs the IDE out when the person signs out inside the board', async () => {
  const { blocked, events } = setup();
  expect(blocked('/api/auth/sign-out', 'GET')).toBe(true);
  await turn();
  expect(events.logout).not.toHaveBeenCalled();
  expect(blocked('/api/auth/sign-out', 'POST')).toBe(true);
  await turn();
  expect(events.logout).toHaveBeenCalledOnce();
});

it.each([
  ['/api/read', 'POST', 'xhr', false], ['/api/actions', 'POST', 'xhr', false], ['wss://example.test/sync/live', 'GET', 'webSocket', false],
  ['/api/auth/get-session', 'GET', 'xhr', false], ['/api/auth/two-factor/enable', 'POST', 'xhr', false], ['/api/auth/passkey/list-user-passkeys', 'GET', 'xhr', false],
  ['/api/auth/sign-in/email', 'POST', 'xhr', true], ['/api/auth/sign-in/sso', 'POST', 'xhr', true], ['/api/auth/sign-up/email', 'POST', 'xhr', true],
  ['/api/auth/passkey/verify-authentication', 'POST', 'xhr', true], ['/api/auth/sso/callback/north', 'GET', 'mainFrame', true],
  ['/api/auth/verify-email?token=1', 'GET', 'mainFrame', true], ['/auth/login', 'GET', 'mainFrame', true],
  ['https://other.test/app.js', 'GET', 'script', true], ['wss://other.test/sync/live', 'GET', 'webSocket', true],
])('decides about %s (%s %s)', (path, method, resourceType, expected) => {
  expect(setup().blocked(path, method, resourceType)).toBe(expected);
});

it.each(['/api/read', '/api/projects', '/api/actions'])('ends the session when %s refuses it', async path => {
  const { reply, events } = setup();
  expect(reply(path, 200)).toBe(false);
  expect(reply(path, 401)).toBe(true);
  await turn();
  expect(events.expire).toHaveBeenCalledOnce();
});

it('ends the session when the earlier server answers again, and not over anything smaller', async () => {
  const { reply, events } = setup();
  for (const [path, status] of [['/api/auth/two-factor/enable', 401], ['/api/read', 403], ['/api/files/1', 401], ['/api/read', 503]] as const) expect(reply(path, status)).toBe(false);
  await turn();
  expect(events.expire).not.toHaveBeenCalled();
  expect(reply('/api/read', 302, '/auth/login?next=/api/read')).toBe(true);
  await turn();
  expect(events.expire).toHaveBeenCalledOnce();
  expect(events.fail).not.toHaveBeenCalled();
});

it('follows a redirect inside the server but never to a sign-in or another origin', () => {
  const { redirect } = setup();
  expect(redirect('/bil/board')).toBe(false);
  expect(redirect('/api/auth/sso/callback/north')).toBe(true);
  expect(redirect('/auth/login')).toBe(true);
  expect(redirect('https://other.test/bil/board')).toBe(true);
});

it('keeps the rules of both servers apart', () => {
  const reply = { url: `${origin}/api/read`, resourceType: 'xhr', statusCode: 401, responseHeaders: {} } as const;
  expect(guestReplyDecision(reply, origin)).toBeNull();
  expect(guestReplyDecision(reply, origin, nextBoard)).toBe('expired');
  expect(classicBoard.isBoard('/bil/board')).toBe(false);
  expect(nextBoard.isBoard('/projects/27')).toBe(false);
  expect(classicBoard.isBoard('/ticket/MPE-633')).toBe(false);
  expect(classicBoard.isLanding('/ticket/MPE-633', '/projects/27')).toBe(false);
  expect(nextBoard.isLanding('/ticket/MPE-633', '/bil/board')).toBe(false);
});
