// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MetaprojectSessionProvider } from '@renderer/metaproject/session';
import { AssignmentPanel } from '@renderer/metaproject/AssignmentPanel';
import { MetaprojectChip } from '@renderer/components/MetaprojectChip';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => {}) }));
vi.mock('@renderer/api', () => ({ api: bridge }));

const operationId = '0856d88e-bbed-4f3e-8157-b9d3a4b34eea';
const origin = 'https://fixture.invalid';
const uid = '0192f0c1-7a10-7000-8000-00000000002a';
const other = '0192f0c1-7a10-7000-8000-00000000002b';
const target = { projectId: 7, localName: 'seven', localPath: '/fixture/seven', revision: 'a'.repeat(64) };
const linked = { ...target, kind: 'linked', origin, remoteUid: uid };

async function show(children: React.ReactNode, assignment: object) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', { randomUUID: () => operationId });
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (channel) => {
    if (channel === 'metaproject:session-status') return { phase: 'signed-in', epoch: 4, actor: { id: 1, username: 'fixture' }, origin, connected: false, remembered: false };
    if (channel === 'metaproject:assignment-get') return { ok: true, value: assignment };
    if (channel === 'metaproject:assignment-list') return { ok: true, value: { epoch: 4, projects: [{ uid, name: 'Billing', identifier: 'BIL', company: 'North' }, { uid: other, name: 'Billing', identifier: 'BIL', company: 'South' }] } };
    if (channel === 'metaproject:assignment-save') return { ok: true, value: { kind: 'assigned', assignment: linked } };
    if (channel === 'app:open-external') return undefined;
    throw new Error(`Unexpected ${channel}`);
  });
  const node = document.body.appendChild(document.createElement('div'));
  const root = createRoot(node);
  await act(async () => root.render(<MetaprojectSessionProvider>{children}</MetaprojectSessionProvider>));
  const click = async (text: string) => act(async () => { [...node.querySelectorAll('button')].find((b) => b.textContent === text)?.click(); });
  return { node, click, dispose: () => { act(() => root.unmount()); node.remove(); vi.unstubAllGlobals(); } };
}

it('tells projects of the same name apart by company and links the chosen text id', async () => {
  const ui = await show(<AssignmentPanel projectId={7} />, { ...target, kind: 'unlinked' });
  try {
    await ui.click('Link existing');
    const select = ui.node.querySelector<HTMLSelectElement>('[data-testid="mp-link-select"]');
    if (!select) throw new Error('Missing project picker');
    expect([...select.options].map((option) => option.textContent)).toEqual(['Choose a project', 'Billing (BIL) · North', 'Billing (BIL) · South']);
    await act(async () => { select.value = other; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await ui.click('Save assignment');
    expect(bridge.invoke).toHaveBeenCalledWith('metaproject:assignment-save', { operationId, projectId: 7, revision: target.revision, remoteId: other, epoch: 4 });
    expect(ui.node.textContent).toContain(`Assigned to a project at ${origin}.`);
    expect(ui.node.textContent).not.toContain(uid);
  } finally { ui.dispose(); }
});

it('shows and opens a project that has no number from the status bar', async () => {
  const ui = await show(<MetaprojectChip projectId={7} onOpenAssignment={() => {}} />, linked);
  try {
    const chip = ui.node.querySelector<HTMLButtonElement>('[data-testid="metaproject-chip-linked"]');
    expect(chip?.textContent).toBe('Linked');
    await act(async () => chip?.click());
    expect(bridge.invoke).toHaveBeenCalledWith('app:open-external', { url: `${origin}/${uid}/board` });
  } finally { ui.dispose(); }
});
