// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MetaprojectSessionProvider } from '@renderer/metaproject/session';
import { AssignmentPanel } from '@renderer/metaproject/AssignmentPanel';
import { MetaprojectBindPrompt } from '@renderer/components/MetaprojectBindPrompt';
import { NewProjectDialog } from '@renderer/components/NewProjectDialog';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => {}) }));
vi.mock('@renderer/api', () => ({ api: bridge }));

const operationId = '0856d88e-bbed-4f3e-8157-b9d3a4b34eea';
const origin = 'https://fixture.invalid';
const revision = 'a'.repeat(64);
const unlinked = { projectId: 7, localName: 'seven', localPath: '/fixture/seven', revision, kind: 'unlinked' };
const north = { id: 'c-1', name: 'North' };
const south = { id: 'c-2', name: 'South' };
const create = 'metaproject:assignment-create';
let dispose = () => {};
afterEach(() => { dispose(); vi.unstubAllGlobals(); });

async function show(children: React.ReactNode, companies: object, created: object = { ok: false, reason: 'denied' }) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', { randomUUID: () => operationId });
  bridge.invoke.mockReset();
  const answers: Record<string, unknown> = {
    'metaproject:session-status': { phase: 'signed-in', epoch: 4, actor: { id: null, uid: 'p-1', username: 'nora@example.test' }, origin, configuredOrigin: origin, connected: false, remembered: false },
    'metaproject:assignment-get': { ok: true, value: unlinked },
    'metaproject:assignment-companies': companies,
    'bind-prompt:status': { shouldPrompt: true, folderName: 'seven' },
    'projects:create': { project: { id: 7 } },
    [create]: created,
  };
  bridge.invoke.mockImplementation(async (channel: string) => {
    if (channel in answers) return answers[channel];
    throw new Error(`Unexpected ${channel}`);
  });
  const node = document.body.appendChild(document.createElement('div'));
  const root = createRoot(node);
  dispose = () => { act(() => root.unmount()); node.remove(); };
  await act(async () => root.render(<MetaprojectSessionProvider>{children}</MetaprojectSessionProvider>));
  const button = (text: string) => [...node.querySelectorAll('button')].find((b) => b.textContent === text);
  const picker = () => node.querySelector<HTMLSelectElement>('[data-testid="mp-company-select"]');
  return {
    node, button, picker, answers,
    click: async (text: string) => act(async () => { button(text)?.click(); }),
    type: async (selector: string, text: string) => act(async () => {
      const input = node.querySelector<HTMLInputElement>(selector);
      if (!input) throw new Error(`Missing ${selector}`);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }),
    choose: async (value: string) => act(async () => {
      const select = picker();
      if (!select) throw new Error('Missing company picker');
      select.value = value; select.dispatchEvent(new Event('change', { bubbles: true }));
    }),
    sent: () => bridge.invoke.mock.calls.filter(([channel]) => channel === create).map(([, input]) => input),
  };
}
const several = { ok: true, value: { epoch: 4, companies: [north, south] } };
const context = { projectId: 7, revision, operationId, epoch: 4 };

it('waits for a company in the assignment editor and sends the chosen one', async () => {
  const ui = await show(<AssignmentPanel projectId={7} compact />, several, { ok: false, reason: 'denied', detail: 'paused' });
  await ui.click('Create and link');
  await ui.type('input', 'Billing');
  expect([...ui.picker()?.options ?? []].map((option) => option.textContent)).toEqual(['Choose a company', 'North', 'South']);
  expect(ui.button('Create project and save assignment')?.disabled).toBe(true);
  await ui.choose('c-2');
  await ui.click('Create project and save assignment');
  expect(ui.sent()).toEqual([{ ...context, name: 'Billing', company: 'c-2' }]);
  expect(ui.node.querySelector('[role=alert]')?.textContent).toContain('Nothing can be changed in this company at the moment.');
});

it.each([[[]], [[north]]])('does not ask when there is nothing to choose: %j', async (companies) => {
  const ui = await show(<AssignmentPanel projectId={7} compact />, { ok: true, value: { epoch: 4, companies } });
  await ui.click('Create and link');
  await ui.type('input', 'Billing');
  expect(ui.picker()).toBeNull();
  await ui.click('Create project and save assignment');
  expect(ui.sent()).toEqual([{ ...context, name: 'Billing' }]);
});

it('says when the companies could not be loaded and loads them again', async () => {
  const ui = await show(<AssignmentPanel projectId={7} compact />, { ok: false, reason: 'network' });
  await ui.click('Create and link');
  expect(ui.node.textContent).toContain('Could not load your companies.');
  ui.answers['metaproject:assignment-companies'] = several;
  await ui.click('Retry companies');
  expect(ui.picker()).not.toBeNull();
});

it('asks in the prompt above the workspace', async () => {
  const ui = await show(<MetaprojectBindPrompt projectId={7} onOpenProjectSettings={null} />, several, { ok: false, reason: 'denied', detail: 'paused' });
  expect(bridge.invoke).not.toHaveBeenCalledWith('metaproject:assignment-companies', expect.anything());
  await ui.click('Create new');
  expect(ui.button('Create and link')?.disabled).toBe(true);
  await ui.choose('c-1');
  await ui.click('Create and link');
  expect(ui.sent()).toEqual([{ ...context, name: 'seven', company: 'c-1' }]);
  expect(ui.node.querySelector('[role=alert]')?.textContent).toContain('Nothing can be changed in this company at the moment.');
});

it('asks before a new local folder is created', async () => {
  const ui = await show(<NewProjectDialog open roots={[{ id: 1, path: '/fixture' }] as never} onClose={() => {}} onCreated={() => {}} />, several);
  await ui.type('[data-testid="new-project-name"]', 'seven');
  await ui.click('Create new');
  expect(ui.button('Create')?.disabled).toBe(true);
  await ui.choose('c-2');
  await ui.click('Create');
  expect(ui.sent()).toEqual([{ ...context, name: 'seven', company: 'c-2' }]);
});
