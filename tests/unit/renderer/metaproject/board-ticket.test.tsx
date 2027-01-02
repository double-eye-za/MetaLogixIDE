// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BoardPanel } from '@renderer/metaproject/BoardPanel';
import { MetaprojectSessionProvider } from '@renderer/metaproject/session';
import type { FoundTicket, MetaprojectAssignment } from '@shared/metaproject-contract';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => {}) }));
vi.mock('@renderer/api', () => ({ api: bridge }));

const viewId = '0856d88e-bbed-4f3e-8157-b9d3a4b34eea';
const origin = 'https://fixture.invalid';
const revision = 'a'.repeat(64);
const assignment = { kind: 'linked', projectId: 7, localName: 'seven', localPath: '/seven', revision, origin, remoteUid: '0192f0c1-7a10-7000-8000-00000000002a' } as unknown as MetaprojectAssignment;
let phase: object;
let node: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  phase = { phase: 'ready' };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', { randomUUID: () => viewId });
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => { queueMicrotask(() => draw(0)); return 1; });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300));
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (channel: string, request: object) => {
    if (channel === 'metaproject:session-status') return { phase: 'signed-in', epoch: 4, actor: { id: null, uid: 'p-1', username: 'nora' }, origin, configuredOrigin: origin, connected: false, remembered: false };
    if (channel === 'metaproject:board-open') return { ok: true, value: { ...request, ...phase } };
    return { ok: true };
  });
  node = document.body.appendChild(document.createElement('div'));
  root = createRoot(node);
});
afterEach(() => { act(() => root.unmount()); node.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Under the number it was asked for, and where the server shows it. */
const found = (asked: string, key = asked): FoundTicket => ({ asked, ticket: { id: `id-${key}`, key, title: 'Due date', project: 'Billing', column: { name: 'To do', kind: 'todo' }, who: null, mine: true, address: `/ticket/${key}` } });
const show = (ticket?: FoundTicket) => act(async () => root.render(<MetaprojectSessionProvider>
  <BoardPanel name="seven" projectId={7} ticket={ticket} assignment={{ kind: 'loaded', value: assignment }} covered={false} controls={{ current: null }} onClose={() => {}} onSettings={() => {}} onReload={() => {}} />
</MetaprojectSessionProvider>));
const click = (text: string) => act(async () => { [...node.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') ?? button.textContent) === text)?.click(); });
const opened = () => bridge.invoke.mock.calls.filter(([channel]) => channel === 'metaproject:board-open').map(([, request]) => (request as { ticket?: string }).ticket);
const layouts = () => bridge.invoke.mock.calls.filter(([channel]) => channel === 'metaproject:board-layout').map(([, request]) => (request as { bounds: object | null }).bounds);

it('shows one ticket in place of the board and goes back to the board', async () => {
  await show(found('OLD-4', 'BIL-7'));
  expect(node.querySelector('h2')?.textContent).toBe('BIL-7 · seven');
  await click('Open in Browser');
  expect(bridge.invoke).toHaveBeenCalledWith('metaproject:board-browser', { projectId: 7, revision, page: '/ticket/BIL-7' });
  await show(found('BIL-9'));
  await show();
  expect(node.querySelector('h2')?.textContent).toBe('Board · seven');
  expect(opened()).toEqual(['OLD-4', 'BIL-9', undefined]);
});

it('says that the ticket is missing, not the project', async () => {
  phase = { phase: 'error', reason: 'not-found' };
  await show(found('BIL-7'));
  expect(node.querySelector('[role="alert"]')?.textContent).toBe('This ticket is gone, or you may no longer see it.');
  expect(node.textContent).not.toContain('Open Project Settings');
  await show();
  expect(node.querySelector('[role="alert"]')?.textContent).toBe('The project could not be found.');
  expect(node.textContent).toContain('Open Project Settings');
});

it('makes room for a menu of the IDE, which the native board would cover', async () => {
  await show(found('BIL-7'));
  expect(layouts().at(-1)).not.toBeNull();
  const menu = document.createElement('div');
  menu.dataset.overBoard = '';
  await act(async () => { document.body.append(menu); });
  expect(layouts().at(-1)).toBeNull();
  await act(async () => { menu.remove(); });
  expect(layouts().at(-1)).not.toBeNull();
});
