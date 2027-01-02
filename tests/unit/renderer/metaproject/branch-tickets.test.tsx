// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BranchesPanel } from '@renderer/components/BranchesPanel';
import { ChatUnreadProvider } from '@renderer/metaproject/chat-unread';
import { MetaprojectSessionProvider } from '@renderer/metaproject/session';
import { TICKET_COPY, TICKET_TESTIDS } from '@renderer/metaproject/ticket-copy';
import type { MetaprojectAssignment } from '@shared/metaproject-contract';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => {}) }));
vi.mock('@renderer/api', () => ({ api: bridge }));

const origin = 'https://fixture.invalid';
const linked = { kind: 'linked', projectId: 7, localName: 'seven', localPath: '/seven', revision: 'a'.repeat(64), origin, remoteUid: '0192f0c1-7a10-7000-8000-00000000002a' } as unknown as MetaprojectAssignment;
const ticket = (key: string) => ({ id: `id-${key}`, key, title: `Title of ${key}`, project: 'Billing', column: { name: 'To do', kind: 'todo' }, who: null, mine: true });

let branches: Record<number, string[]>;
let find: (keys: string[]) => unknown;
const asked = () => bridge.invoke.mock.calls.filter(([channel]) => channel === 'metaproject:tickets-find').map(([, request]) => (request as { projectId: number; keys: string[] }).keys);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const row = (name: string) => screen.getByTitle(name).closest('li');

const onOpenTicket = vi.fn();

async function show(assignment: MetaprojectAssignment = linked, onOpenProject: (() => void) | undefined = () => {}) {
  const ui = (projectId: number) => <MetaprojectSessionProvider><ChatUnreadProvider>
    <BranchesPanel projectId={projectId} assignment={{ kind: 'loaded', value: { ...assignment, projectId } as MetaprojectAssignment }} onOpenChannel={() => {}} onOpenProject={onOpenProject} onOpenTicket={onOpenTicket} />
  </ChatUnreadProvider></MetaprojectSessionProvider>;
  const view = render(ui(7));
  await settle();
  return { go: async (projectId: number) => { view.rerender(ui(projectId)); await settle(); } };
}

beforeEach(() => {
  branches = { 7: ['main', 'feat/bil-7-due-date', 'fix/BIL-9', 'sec-1-hidden'], 8: ['main', 'feat/ops-3'] };
  find = (keys) => ({ ok: true, value: keys.filter((key) => key !== 'SEC-1').map((key) => ({ asked: key, ticket: ticket(key) })) });
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (channel: string, request: { projectId: number; keys: string[] }) => {
    if (channel === 'metaproject:session-status') return { phase: 'signed-in', epoch: 4, actor: { id: null, uid: 'p-1', username: 'nora' }, origin, configuredOrigin: origin, connected: false, remembered: false };
    if (channel === 'metaproject:tickets-find') return find(request.keys);
    if (channel === 'git:worktrees-branches') return { branches: branches[request.projectId]?.map((name) => ({ name, checkedOutAt: null })) };
    if (channel === 'git:status') return { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    if (channel === 'metaproject:list-all-channels') return { channels: [] };
    if (channel === 'intent:list') return { updates: [] };
    return {};
  });
});
afterEach(cleanup);

it('shows the title of the ticket a branch names, and nothing for the others', async () => {
  await show();
  expect(asked().at(-1)).toEqual(['BIL-7', 'BIL-9', 'SEC-1']);
  expect(row('feat/bil-7-due-date')?.textContent).toContain('Title of BIL-7');
  expect(row('fix/BIL-9')?.textContent).toContain('Title of BIL-9');
  expect(row('sec-1-hidden')?.textContent).toBe('sec-1-hidden');
  expect(row('main')?.textContent).not.toContain('Title');
});

it('asks again with the list, keeps the titles meanwhile, and never mixes two projects', async () => {
  const { go } = await show();
  const before = asked().length;
  find = () => new Promise(() => {});
  branches[7]?.push('feat/bil-12');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh branches' }));
  await settle();
  expect(asked().length).toBe(before + 1);
  expect(row('feat/bil-7-due-date')?.textContent).toContain('Title of BIL-7');
  await go(8);
  expect(asked().at(-1)).toEqual(['OPS-3']);
  expect(document.body.textContent).not.toContain('Title of');
});

it.each(['unavailable', 'not-found', 'network'])('lists the branches as ever when the server answers %s', async (reason) => {
  find = () => ({ ok: false, reason });
  await show();
  expect(row('feat/bil-7-due-date')?.textContent).toBe('feat/bil-7-due-date');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('asks for nothing in a folder without a link', async () => {
  await show({ ...linked, kind: 'unlinked' } as unknown as MetaprojectAssignment);
  expect(asked()).toEqual([]);
  expect(screen.queryByTestId(TICKET_TESTIDS.fromTicket)).toBeNull();
});

it('starts a branch from a ticket where the server has tickets, whatever the branches are called', async () => {
  branches[7] = ['main'];
  await show();
  expect(asked().at(-1)).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: TICKET_COPY.fromTicket }));
  await settle();
  expect(screen.getByRole('dialog', { name: TICKET_COPY.dialogTitle })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: TICKET_COPY.cancel }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not offer it on the earlier server', async () => {
  find = () => ({ ok: false, reason: 'unavailable' });
  await show();
  expect(screen.queryByTestId(TICKET_TESTIDS.fromTicket)).toBeNull();
});

it('looks again when the network or the person is back, also for the way to a new branch', async () => {
  find = () => ({ ok: false, reason: 'network' });
  await show();
  expect(screen.queryByTestId(TICKET_TESTIDS.fromTicket)).toBeNull();
  find = (keys) => ({ ok: true, value: keys.map((key) => ({ asked: key, ticket: ticket(key) })) });
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await settle();
  expect(screen.getByTestId(TICKET_TESTIDS.fromTicket)).toBeTruthy();
  find = (keys) => ({ ok: true, value: keys.map((key) => ({ asked: key, ticket: { ...ticket(key), title: `New title of ${key}` } })) });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await settle();
  expect(row('fix/BIL-9')?.textContent).toContain('New title of BIL-9');
});

it('shows where the ticket of a branch stands, opens it, and has its menu', async () => {
  const review = { ...ticket('BIL-9'), column: { name: 'In review', kind: 'review' } };
  find = () => ({ ok: true, value: [{ asked: 'BIL-7', ticket: ticket('BIL-7') }, { asked: 'BIL-9', ticket: review }] });
  await show();
  expect(row('fix/BIL-9')?.textContent).toContain('In review');
  const line = screen.getByRole('button', { name: 'Open ticket BIL-9: Title of BIL-9, In review' });
  expect(row('fix/BIL-9')?.contains(line)).toBe(true);
  fireEvent.click(line);
  expect(onOpenTicket).toHaveBeenCalledWith({ asked: 'BIL-9', ticket: review });
  fireEvent.contextMenu(line);
  expect(screen.queryByRole('menuitem', { name: 'Move to In progress' })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy number' }));
  fireEvent.contextMenu(screen.getByRole('button', { name: /^Open ticket BIL-7/ }));
  expect(screen.getByRole('menuitem', { name: 'Move to In progress' })).toBeTruthy();
});

it('knows which tickets have a branch already, also under a number from before', async () => {
  branches[7] = ['main', 'fix/old-4'];
  find = () => ({ ok: true, value: [{ asked: 'OLD-4', ticket: ticket('BIL-9') }] });
  const usual = bridge.invoke.getMockImplementation();
  bridge.invoke.mockImplementation(async (channel: string, request: object) => channel === 'metaproject:tickets-list'
    ? { ok: true, value: { here: [ticket('BIL-7'), ticket('BIL-9')], elsewhere: [] } } : usual?.(channel, request));
  await show();
  fireEvent.click(screen.getByTestId(TICKET_TESTIDS.fromTicket));
  await settle();
  expect(document.querySelector('[role=dialog] [data-ticket="BIL-9"]')?.textContent).toContain(TICKET_COPY.hasBranch);
  expect(document.querySelector('[role=dialog] [data-ticket="BIL-7"]')?.textContent).not.toContain(TICKET_COPY.hasBranch);
});
