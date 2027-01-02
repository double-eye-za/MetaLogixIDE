// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TICKET_COPY as C, TICKET_TESTIDS as ID } from '@renderer/metaproject/ticket-copy';
import { MetaprojectSessionProvider } from '@renderer/metaproject/session';
import { TicketBranchDialog } from '@renderer/metaproject/TicketBranchDialog';
import type { LinkedFolder } from '@renderer/metaproject/useTickets';
import type { MetaprojectTicket } from '@shared/metaproject-contract';
import type { BranchOption } from '@shared/worktree-types';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => {}) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@renderer/api', () => ({ api: bridge }));
vi.mock('@renderer/hooks/useToasts', () => ({ toast }));

const origin = 'https://fixture.invalid';
const folder = { kind: 'linked', projectId: 7, localName: 'seven', localPath: '/seven', revision: 'a'.repeat(64), origin, remoteUid: '0192f0c1-7a10-7000-8000-00000000002a' } as unknown as LinkedFolder;
const list = { kind: 'ok', worktrees: [], shared: { path: '/seven/.git', size: null }, defaultParent: '/seven/.worktrees', hasCommits: true, head: { branch: 'main', sha: 'abcdef1234567' } };
const ticket = (key: string, more: Partial<MetaprojectTicket> = {}): MetaprojectTicket => ({ id: `id-${key}`, key, title: `Title of ${key}`, project: 'Billing', column: { name: 'To do', kind: 'todo' }, who: 'Nora', mine: true, address: `/ticket/${key}`, ...more });
const started = ticket('BIL-7', { column: { name: 'Doing', kind: 'progress' } });

let answers: Record<string, (request: never) => unknown>;
const sent = (channel: string) => bridge.invoke.mock.calls.filter(([name]) => name === channel).map(([, request]) => request as object);
const order = () => bridge.invoke.mock.calls.map(([channel]) => channel as string).filter((channel) => ['git:worktrees-create', 'metaproject:tickets-start', 'git:worktrees-open'].includes(channel));
const settle = (ms = 0) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(field(id), { target: { value } });

async function show(branches?: ReadonlyMap<string, readonly BranchOption[]>) {
  const fns = { onClose: vi.fn(), onCreated: vi.fn(), onOpenProject: vi.fn() };
  render(<MetaprojectSessionProvider><TicketBranchDialog folder={folder} branches={branches} {...fns} /></MetaprojectSessionProvider>);
  await settle();
  return fns;
}
const choose = async (key: string) => { fireEvent.click(screen.getByRole('button', { name: new RegExp(key) })); await settle(); };
const submit = async () => { fireEvent.click(screen.getByTestId(ID.branchSubmit)); await settle(); };

beforeEach(() => {
  toast.mockReset();
  answers = {
    'metaproject:session-status': () => ({ phase: 'signed-in', epoch: 4, actor: { id: null, uid: 'p-1', username: 'nora' }, origin, configuredOrigin: origin, connected: false, remembered: false }),
    'git:worktrees-list': () => list,
    'git:worktrees-branches': () => ({ branches: [{ name: 'main', checkedOutAt: '/seven' }] }),
    'git:worktrees-create': ({ path }: { path: string }) => ({ kind: 'created', path }),
    'git:worktrees-open': () => ({ kind: 'opened', project: { id: 9 }, created: true }),
    'metaproject:tickets-list': () => ({ ok: true, value: { here: [ticket('BIL-7'), ticket('BIL-9', { column: { name: 'In progress', kind: 'progress' } })], elsewhere: [ticket('OPS-3', { project: 'Operations' })] } }),
    'metaproject:tickets-start': () => ({ ok: true, value: started }),
  };
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (channel: string, request: never) => answers[channel]?.(request) ?? {});
});
afterEach(cleanup);

it('lists my tickets of this project before those of other projects', async () => {
  await show();
  expect(sent('metaproject:tickets-list')).toEqual([{ projectId: 7, epoch: 4 }]);
  const groups = screen.getAllByRole('group').map((group) => `${group.getAttribute('aria-label')}: ${group.textContent}`);
  expect(groups).toEqual([
    `${C.thisProject}: ${C.thisProject}Title of BIL-7BIL-7To doTitle of BIL-9BIL-9In progress`,
    `${C.otherProjects}: ${C.otherProjects}Title of OPS-3OPS-3OperationsTo do`,
  ]);
  expect(document.activeElement).toBe(field(ID.search));
});

it('searches after a short pause and keeps the list until the answer is there', async () => {
  await show();
  let answer: (value: object) => void = () => {};
  answers['metaproject:tickets-list'] = () => new Promise<object>((resolve) => { answer = resolve; });
  for (const words of ['r', 're', ' reminder ']) type(ID.search, words);
  await settle(350);
  expect(sent('metaproject:tickets-list').slice(1)).toEqual([{ projectId: 7, epoch: 4, words: 'reminder' }]);
  expect(screen.getByText('Title of BIL-7')).toBeTruthy();
  await act(async () => answer({ ok: true, value: { here: [], elsewhere: [] } }));
  expect(screen.getByText(C.nothingFound('reminder'))).toBeTruthy();
});

it('says so when nothing is open, and offers another try when the list fails', async () => {
  answers['metaproject:tickets-list'] = () => ({ ok: false, reason: 'network' });
  await show();
  expect(screen.getByRole('alert').textContent).toContain('Metaproject');
  answers['metaproject:tickets-list'] = () => ({ ok: true, value: { here: [], elsewhere: [] } });
  fireEvent.click(screen.getByRole('button', { name: C.retry }));
  await settle();
  expect(screen.getByText(C.nothingOpen)).toBeTruthy();
});

it('suggests a name, creates the branch, moves the ticket and opens the folder', async () => {
  const { onClose, onCreated, onOpenProject } = await show();
  await choose('BIL-7');
  expect(field(ID.branchName).value).toBe('feat/bil-7-title-of-bil-7');
  expect(document.activeElement).toBe(field(ID.branchName));
  expect(screen.getByRole('dialog').textContent).toContain('Starts from main');
  expect(field(ID.move).checked).toBe(true);
  await submit();
  expect(sent('git:worktrees-create')).toEqual([{ projectId: 7, branch: { mode: 'new', name: 'feat/bil-7-title-of-bil-7' }, path: '/seven/.worktrees/feat-bil-7-title-of-bil-7' }]);
  expect(sent('metaproject:tickets-start')).toEqual([{ projectId: 7, epoch: 4, ticket: 'id-BIL-7' }]);
  expect(order()).toEqual(['git:worktrees-create', 'metaproject:tickets-start', 'git:worktrees-open']);
  expect(toast).toHaveBeenCalledWith(C.moved('BIL-7', 'Doing'), { kind: 'success' });
  expect(onOpenProject).toHaveBeenCalledWith({ id: 9 });
  expect(onCreated).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

it('changes the type without losing the rest of the name, and checks the name', async () => {
  await show();
  await choose('BIL-7');
  type(ID.branchName, 'feat/bil-7-mine');
  type(ID.branchType, 'fix');
  expect(field(ID.branchName).value).toBe('fix/bil-7-mine');
  type(ID.branchName, 'spike/bil-7');
  expect(field(ID.branchType).value).toBe('');
  type(ID.branchName, 'fix/bil 7');
  await submit();
  expect(sent('git:worktrees-create')).toEqual([]);
  expect(field(ID.branchName).getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByRole('dialog').textContent).toContain('cannot contain spaces');
});

it('leaves the ticket alone when the box is not ticked', async () => {
  await show();
  await choose('BIL-7');
  fireEvent.click(field(ID.move));
  await submit();
  expect(order()).toEqual(['git:worktrees-create', 'git:worktrees-open']);
});

it('does not offer to move a ticket that was started', async () => {
  await show();
  await choose('BIL-9');
  expect(screen.queryByTestId(ID.move)).toBeNull();
  await submit();
  expect(order()).toEqual(['git:worktrees-create', 'git:worktrees-open']);
});

it('says who has the ticket when it is somebody else', async () => {
  answers['metaproject:tickets-list'] = () => ({ ok: true, value: { here: [ticket('BIL-20', { who: 'Jonas', mine: false })], elsewhere: [] } });
  await show();
  await choose('BIL-20');
  expect(screen.getByRole('dialog').textContent).toContain(C.takenBy('Jonas'));
});

it('keeps the branch and says so when the ticket could not be moved', async () => {
  answers['metaproject:tickets-start'] = () => ({ ok: false, reason: 'denied', detail: 'no-right' });
  const { onClose, onOpenProject } = await show();
  await choose('BIL-7');
  await submit();
  expect(toast).toHaveBeenCalledWith(C.notMoved('BIL-7'), { kind: 'warning', detail: 'You can see this ticket, but you may not work on it.' });
  expect(onOpenProject).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

it('moves nothing and explains it when git refuses', async () => {
  answers['git:worktrees-create'] = () => ({ kind: 'git-error', message: "a branch named 'feat/bil-7-title-of-bil-7' already exists" });
  const { onClose } = await show();
  await choose('BIL-7');
  await submit();
  expect(screen.getByRole('alert').textContent).toBe('There is already a branch with this name. Choose another name.');
  expect(order()).toEqual(['git:worktrees-create']);
  expect(toast).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(field(ID.branchName).disabled).toBe(false);
});

it('goes back to the list for another ticket, and closes with Escape', async () => {
  const { onClose } = await show();
  await choose('BIL-7');
  fireEvent.click(screen.getByRole('button', { name: C.chooseAnother }));
  await settle();
  await choose('OPS-3');
  expect(field(ID.branchName).value).toBe('feat/ops-3-title-of-ops-3');
  fireEvent.keyDown(field(ID.branchName), { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
});

it('says why when this folder cannot have worktrees', async () => {
  answers['git:worktrees-list'] = () => ({ kind: 'git-too-old' });
  await show();
  await choose('BIL-7');
  expect(screen.getByRole('alert').textContent).toBe('Worktrees need git 2.36 or later');
});

const branchOf = (key: string, name: string, checkedOutAt: string | null) => new Map([[`id-${key}`, [{ name, checkedOutAt }]]]);

it('opens the folder of the branch a ticket already has instead of making a second one', async () => {
  const { onClose, onOpenProject } = await show(branchOf('BIL-7', 'feat/bil-7-due', '/seven/.worktrees/feat-bil-7-due'));
  expect(screen.getByRole('button', { name: /BIL-7/ }).textContent).toContain(C.hasBranch);
  expect(screen.getByRole('button', { name: /BIL-9/ }).textContent).not.toContain(C.hasBranch);
  await choose('BIL-7');
  expect(screen.getByRole('dialog').textContent).toContain('feat/bil-7-due');
  fireEvent.click(screen.getByRole('button', { name: C.openBranch('feat/bil-7-due') }));
  await settle();
  expect(sent('git:worktrees-open')).toEqual([{ projectId: 7, path: '/seven/.worktrees/feat-bil-7-due' }]);
  expect(onOpenProject).toHaveBeenCalledWith({ id: 9 });
  expect(onClose).toHaveBeenCalledOnce();
  expect(order()).toEqual(['git:worktrees-open']);
});

it('gives a branch without a folder one, and leaves the ticket where it is', async () => {
  await show(branchOf('BIL-7', 'feat/bil-7-due', null));
  await choose('BIL-7');
  fireEvent.click(screen.getByRole('button', { name: C.openBranch('feat/bil-7-due') }));
  await settle();
  expect(sent('git:worktrees-create')).toEqual([{ projectId: 7, branch: { mode: 'existing', name: 'feat/bil-7-due' }, path: '/seven/.worktrees/feat-bil-7-due' }]);
  expect(order()).toEqual(['git:worktrees-create', 'git:worktrees-open']);
});

it('only says so when that branch is the one in front of you', async () => {
  answers['git:worktrees-list'] = () => ({ ...list, head: { ...list.head, branch: 'feat/bil-7-due' } });
  await show(branchOf('BIL-7', 'feat/bil-7-due', '/seven'));
  await choose('BIL-7');
  expect(screen.getByRole('dialog').textContent).toContain(C.branchHere);
  expect(screen.queryByRole('button', { name: C.openBranch('feat/bil-7-due') })).toBeNull();
  await submit();
  expect(sent('git:worktrees-create')).toHaveLength(1);
});

it('explains it when the folder of that branch can not be made', async () => {
  answers['git:worktrees-create'] = () => ({ kind: 'git-error', message: 'fatal: no space left' });
  const { onClose } = await show(branchOf('BIL-7', 'feat/bil-7-due', null));
  await choose('BIL-7');
  fireEvent.click(screen.getByRole('button', { name: C.openBranch('feat/bil-7-due') }));
  await settle();
  expect(screen.getByRole('alert').textContent).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(order()).toEqual(['git:worktrees-create']);
});
