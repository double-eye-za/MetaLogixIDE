// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MetaprojectSessionProvider } from '@renderer/metaproject/session';
import { TicketChip } from '@renderer/metaproject/TicketChip';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => {}) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@renderer/api', () => ({ api: bridge }));
vi.mock('@renderer/hooks/useToasts', () => ({ toast }));

const origin = 'https://fixture.invalid';
const linked = { kind: 'linked', projectId: 7, localName: 'seven', localPath: '/seven', revision: 'a'.repeat(64), origin, remoteUid: '0192f0c1-7a10-7000-8000-00000000002a' };
const ticket = (key: string, column = 'To do') => ({ id: `id-${key}`, key, title: `Title of ${key}`, project: 'Billing', column: { name: column, kind: 'todo' }, who: null, mine: true, address: `/ticket/${key}` });
/** Where a ticket stands whose number another company uses too. */
const byId = '/ticket/0192f0c1-7a10-7000-8000-000000000301';
const signedIn = { phase: 'signed-in', epoch: 4, actor: { id: null, uid: 'p-1', username: 'nora' }, origin, configuredOrigin: origin, connected: false, remembered: false };

let account: object;
let assignment: object;
let find: (keys: string[]) => object;
const asked = () => bridge.invoke.mock.calls.filter(([channel]) => channel === 'metaproject:tickets-find').map(([, request]) => (request as { keys: string[] }).keys);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const focusWindow = async () => { await act(async () => { window.dispatchEvent(new Event('focus')); }); await settle(); };
const chip = () => screen.queryByTestId('ticket-chip');

async function show(branch: string | null, onOpen = vi.fn()) {
  const ui = (name: string | null) => <MetaprojectSessionProvider><TicketChip projectId={7} branch={name} onOpen={onOpen} /></MetaprojectSessionProvider>;
  const view = render(ui(branch));
  await settle();
  return { onOpen, go: async (name: string | null) => { view.rerender(ui(name)); await settle(); } };
}

beforeEach(() => {
  account = signedIn;
  assignment = linked;
  find = (keys) => ({ ok: true, value: keys.map((key) => ({ asked: key, ticket: ticket(key) })) });
  toast.mockReset();
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (channel: string, request: { keys: string[] }) => {
    if (channel === 'metaproject:session-status') return account;
    if (channel === 'metaproject:assignment-get') return { ok: true, value: assignment };
    if (channel === 'metaproject:tickets-find') return find(request.keys);
    if (channel === 'metaproject:board-browser') return { ok: true, value: undefined };
    throw new Error(`Unexpected ${channel}`);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the ticket of the branch and opens it with a click', async () => {
  const { onOpen } = await show('feat/bil-7-due-date');
  expect(asked()).toEqual([['BIL-7']]);
  expect(chip()?.textContent).toBe('BIL-7Title of BIL-7To do');
  fireEvent.click(chip()!);
  expect(onOpen).toHaveBeenCalledWith({ asked: 'BIL-7', ticket: ticket('BIL-7') });
});

it('follows the branch and asks again when the window gets the focus, not in between', async () => {
  const { go } = await show('feat/bil-7');
  await go('feat/bil-9');
  expect(chip()?.textContent).toContain('BIL-9');
  await go('main');
  expect(chip()).toBeNull();
  await go('feat/bil-9');
  expect(asked()).toEqual([['BIL-7'], ['BIL-9'], ['BIL-9']]);
  find = () => ({ ok: true, value: [{ asked: 'BIL-9', ticket: ticket('BIL-9', 'In review') }] });
  await settle();
  expect(chip()?.textContent).toContain('To do');
  await focusWindow();
  expect(chip()?.textContent).toContain('In review');
  expect(asked()).toHaveLength(4);
});

it('never shows the ticket of another branch while the next one loads', async () => {
  const { go } = await show('feat/bil-7');
  let answer: (value: object) => void = () => {};
  find = () => new Promise<object>((resolve) => { answer = resolve; });
  await go('feat/bil-9');
  expect(chip()).toBeNull();
  await act(async () => answer({ ok: true, value: [{ asked: 'BIL-9', ticket: ticket('BIL-9') }] }));
  expect(chip()?.textContent).toContain('BIL-9');
});

it.each(['not-found', 'unavailable', 'denied', 'protocol', 'network'])('stays silent when the ticket is out of reach: %s', async (reason) => {
  find = () => ({ ok: false, reason });
  await show('feat/bil-7');
  expect(chip()).toBeNull();
  expect(document.body.textContent).toBe('');
  expect(toast).not.toHaveBeenCalled();
});

it('shows nothing for a ticket that does not exist', async () => {
  find = () => ({ ok: true, value: [] });
  await show('feat/bil-7');
  expect(chip()).toBeNull();
});

it('keeps the last answer through a short loss of the network, but not after a no', async () => {
  await show('feat/bil-7');
  find = () => ({ ok: false, reason: 'network' });
  await focusWindow();
  expect(chip()?.textContent).toContain('BIL-7');
  find = () => ({ ok: true, value: [] });
  await focusWindow();
  expect(chip()).toBeNull();
});

it.each<[string, () => void]>([
  ['a branch without a ticket', () => {}],
  ['a folder without a link', () => { assignment = { ...linked, kind: 'unlinked' }; }],
  ['a link to another server', () => { assignment = { ...linked, kind: 'origin-mismatch' }; }],
  ['nobody signed in', () => { account = { phase: 'restoring', attemptId: 'x', epoch: 4, origin, configuredOrigin: origin }; }],
])('asks for nothing with %s', async (name, prepare) => {
  prepare();
  await show(name.startsWith('a branch') ? 'main' : 'feat/bil-7');
  await focusWindow();
  expect(chip()).toBeNull();
  expect(asked()).toEqual([]);
});

it('offers the other ways to the ticket under the right mouse button and the menu key', async () => {
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  const found = { asked: 'OLD-4', ticket: { ...ticket('BIL-9'), address: byId } };
  find = () => ({ ok: true, value: [found] });
  const { onOpen } = await show('fix/old-4');
  expect(chip()?.textContent).toContain('BIL-9');
  const choose = async (label: string) => {
    fireEvent.contextMenu(chip()!, { clientX: 5, clientY: 5 });
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: label })); });
  };
  await choose('Open in the IDE');
  expect(onOpen).toHaveBeenCalledWith(found);
  await choose('Open in the browser');
  expect(bridge.invoke).toHaveBeenCalledWith('metaproject:board-browser', { projectId: 7, revision: linked.revision, page: byId });
  await choose('Copy number');
  await choose('Copy link');
  expect(writeText.mock.calls).toEqual([['BIL-9'], [`${origin}${byId}`]]);
  expect(toast.mock.calls.map(([text]) => text as string)).toEqual(['Number copied', 'Link copied']);
  fireEvent.keyDown(chip()!, { key: 'F10', shiftKey: true });
  expect(screen.getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual(['Open in the IDE', 'Open in the browser', 'Move to In progress', 'Copy number', 'Copy link']);
  expect(document.querySelector('[data-over-board]')).not.toBeNull();
  await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
  expect(document.activeElement).toBe(chip());
  expect(document.querySelector('[data-over-board]')).toBeNull();
});

it('says so when copying or the browser fails', async () => {
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: async () => { throw new Error('no'); } } }));
  await show('feat/bil-7');
  const choose = async (label: string) => {
    fireEvent.contextMenu(chip()!);
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: label })); });
  };
  await choose('Copy link');
  expect(toast).toHaveBeenLastCalledWith('Could not copy', expect.objectContaining({ kind: 'error' }));
  bridge.invoke.mockImplementation(async () => ({ ok: false, reason: 'conflict' }));
  await choose('Open in the browser');
  expect(toast).toHaveBeenLastCalledWith('Could not open BIL-7 in the browser', expect.objectContaining({ kind: 'error' }));
});

it('moves the ticket to work from the menu and shows its new column at once', async () => {
  await show('feat/bil-7');
  let answer: object = { ok: false, reason: 'denied', detail: 'no-right' };
  const usual = bridge.invoke.getMockImplementation();
  bridge.invoke.mockImplementation(async (channel: string, request: object) => channel === 'metaproject:tickets-start' ? answer : usual?.(channel, request));
  const start = async () => {
    fireEvent.contextMenu(chip()!);
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Move to In progress' })); });
    await settle();
  };
  await start();
  expect(bridge.invoke).toHaveBeenCalledWith('metaproject:tickets-start', { projectId: 7, epoch: 4, ticket: 'id-BIL-7' });
  expect(toast).toHaveBeenLastCalledWith('BIL-7 was not moved', { kind: 'warning', detail: 'You can see this ticket, but you may not work on it.' });
  expect(chip()?.textContent).toContain('To do');
  const doing = { ...ticket('BIL-7'), column: { name: 'Doing', kind: 'progress' } };
  answer = { ok: true, value: doing };
  find = () => ({ ok: true, value: [{ asked: 'BIL-7', ticket: doing }] });
  await start();
  expect(toast).toHaveBeenLastCalledWith('BIL-7 moved to Doing', { kind: 'success' });
  expect(chip()?.textContent).toContain('Doing');
  fireEvent.contextMenu(chip()!);
  expect(screen.queryByRole('menuitem', { name: 'Move to In progress' })).toBeNull();
});
