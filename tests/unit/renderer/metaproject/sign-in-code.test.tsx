// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MetaprojectSessionProvider, useSignInIntent } from '@renderer/metaproject/session';
import { MetaprojectPanel } from '@renderer/components/settings/MetaprojectPanel';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn() }));
vi.mock('@renderer/api', () => ({ api: bridge }));

const attemptId = '0856d88e-bbed-4f3e-8157-b9d3a4b34eea';
const restoreId = 'c6a1f0a4-6a3e-4f0e-9d6b-2f0c7f0d5a11';
const origin = 'https://fixture.invalid';
const out = { phase: 'signed-out', epoch: 1, origin, configuredOrigin: origin };
const needsCode = { ...out, phase: 'needs-code', epoch: 2, attemptId };
const signed = { ...out, phase: 'signed-in', epoch: 2, actor: { id: null, uid: 'p-1', username: 'nora@example.test' }, connected: false, remembered: true };
let root: Root;
let node: HTMLDivElement;
let changed: (snapshot: object) => void;
let answers: Record<string, unknown> = {};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', { randomUUID: () => attemptId });
  answers = { 'metaproject:session-status': out, 'metaproject:session-login': { ok: true, value: needsCode }, 'metaproject:session-cancel': { ...out, epoch: 3 } };
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (channel: string) => {
    if (channel in answers) return answers[channel];
    throw new Error(`Unexpected ${channel}`);
  });
  bridge.on.mockImplementation((_channel: string, listener: typeof changed) => { changed = listener; return () => {}; });
  node = document.body.appendChild(document.createElement('div')); root = createRoot(node);
});
afterEach(() => { act(() => root.unmount()); node.remove(); vi.unstubAllGlobals(); });

const dialog = () => node.querySelector('[role=dialog]');
const alert = () => dialog()?.querySelector('[role=alert]')?.textContent;
const field = (name: string) => dialog()?.querySelector<HTMLInputElement>(`input[name=${name}]`);
const calls = (channel: string) => bridge.invoke.mock.calls.filter(([called]) => called === channel).map(([, input]) => input);
const press = (text: string) => act(async () => { [...node.querySelectorAll('button')].find((b) => b.textContent === text)?.click(); });
async function submit(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    const input = field(name);
    if (!input) throw new Error(`Missing ${name}`);
    input.value = value;
  }
  await act(async () => { dialog()?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}
function Entry({ resume }: { resume: () => void }) {
  const signIn = useSignInIntent('entry');
  return <button onClick={() => signIn('Board', resume)}>Board</button>;
}
const render = (children: React.ReactNode) => act(async () => root.render(<MetaprojectSessionProvider>{children}</MetaprojectSessionProvider>));
const password = { username: 'nora@example.test', password: 'fixture-only' };

it('asks for the code in the same dialog and then resumes what was asked for', async () => {
  const resume = vi.fn();
  await render(<Entry resume={resume} />);
  await press('Board');
  await submit(password);
  expect(node.querySelectorAll('[role=dialog]')).toHaveLength(1);
  expect(field('password')).toBeNull();
  expect(document.activeElement).toBe(field('code'));
  answers['metaproject:session-code'] = { ok: false, reason: 'rejected', detail: 'wrong-code' };
  await submit({ code: '000000' });
  expect(alert()).toContain('That code did not work');
  expect(field('code')?.value).toBe('');
  answers['metaproject:session-code'] = { ok: true, value: signed };
  await submit({ code: ' 123456 ' });
  expect(calls('metaproject:session-code')).toEqual([{ attemptId, epoch: 2, code: '000000' }, { attemptId, epoch: 2, code: '123456' }]);
  expect(dialog()).toBeNull();
  expect(resume).toHaveBeenCalledWith(signed);
  expect(calls('metaproject:session-cancel')).toEqual([]);
});

it('opens by itself for a remembered account and stays closed once put off', async () => {
  answers['metaproject:session-status'] = { ...out, phase: 'restoring', attemptId: restoreId };
  await render(<MetaprojectPanel />);
  expect(dialog()).toBeNull();
  await act(async () => changed({ ...needsCode, attemptId: restoreId }));
  expect(field('code')).not.toBeNull();
  expect(node.querySelector<HTMLInputElement>('[data-testid="metaproject-base-url"]')?.disabled).toBe(true);
  answers['metaproject:session-cancel'] = { ...out, epoch: 3, retryRestore: true };
  await press('Not now');
  expect(calls('metaproject:session-cancel')).toEqual([{ attemptId: restoreId }]);
  expect(dialog()).toBeNull();
  answers['metaproject:session-retry'] = { ok: true, value: { ...needsCode, epoch: 4 } };
  await press('Retry remembered sign-in');
  expect(field('code')).not.toBeNull();
});

it('does not come back while the cancellation is still on its way', async () => {
  await render(<Entry resume={vi.fn()} />);
  await press('Not now');
  await press('Board');
  await submit(password);
  let cancelled: (snapshot: object) => void = () => { throw new Error('not cancelled'); };
  answers['metaproject:session-cancel'] = new Promise(resolve => { cancelled = resolve; });
  await press('Not now');
  expect(dialog()).toBeNull();
  await act(async () => cancelled({ ...out, epoch: 3 }));
  expect(dialog()).toBeNull();
  expect(calls('metaproject:session-cancel')).toEqual([{ attemptId }]);
});

it('goes back to the password when the attempt is over', async () => {
  await render(<Entry resume={vi.fn()} />);
  await submit(password);
  answers['metaproject:session-code'] = { ok: false, reason: 'rejected', detail: 'password-only' };
  bridge.invoke.mockImplementationOnce(async () => { changed({ ...out, epoch: 3, reason: 'rejected', detail: 'password-only' }); return answers['metaproject:session-code']; });
  await submit({ code: '123456' });
  expect(field('password')).not.toBeNull();
  expect(alert()).toContain('passkeys do not work in metaIDE yet');
  answers['metaproject:session-login'] = { ok: true, value: { ...signed, epoch: 4 } };
  await submit(password);
  expect(calls('metaproject:session-login').at(-1)).toMatchObject({ epoch: 3 });
  expect(dialog()).toBeNull();
});

it.each([['use-email', 'email address instead'], ['unconfirmed-email', 'Confirm your email address']])('says at startup why the remembered account did not get in (%s)', async (detail, text) => {
  answers['metaproject:session-status'] = { ...out, reason: 'rejected', detail };
  await render(<MetaprojectPanel />);
  expect(alert()).toContain(text);
  await press('Not now');
  expect(node.querySelector('[role=alert]')?.textContent).toContain(text);
});
