// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MetaprojectSessionProvider, useSignInIntent } from '@renderer/metaproject/session';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn() }));
vi.mock('@renderer/api', () => ({ api: bridge }));
const origin = 'https://fixture.invalid';
const out = { phase: 'signed-out', epoch: 1, origin, configuredOrigin: origin };
const offline = { ...out, reason: 'network', retryRestore: true };
const signed = { ...out, phase: 'signed-in', epoch: 3, actor: { id: 1, username: 'fixture' }, connected: true };
let root: Root;
let node: HTMLDivElement;
let publish: (snapshot: object) => Promise<void>;
const resume = vi.fn();

function Entry() {
  const signIn = useSignInIntent(1);
  return <button onClick={() => signIn('Board', resume)}>Board</button>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  resume.mockReset();
  bridge.invoke.mockReset();
  bridge.on.mockReset().mockImplementation((_channel: string, listener: (event: unknown) => void) => {
    publish = (snapshot) => act(async () => listener(snapshot));
    return () => undefined;
  });
  node = document.createElement('div'); document.body.append(node); root = createRoot(node);
});
afterEach(() => { act(() => root.unmount()); node.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function show(first: object): Promise<void> {
  bridge.invoke.mockImplementation(async (channel: string) => {
    if (channel === 'metaproject:session-status') return first;
    if (channel === 'metaproject:session-retry') return { ok: false, reason: 'network' };
    if (channel === 'metaproject:session-login') return new Promise(() => undefined);
    throw new Error(`Unexpected ${channel}`);
  });
  await act(async () => root.render(<MetaprojectSessionProvider><Entry /></MetaprojectSessionProvider>));
}
const dialog = () => node.querySelector('[role=dialog]');
const retries = () => bridge.invoke.mock.calls.filter(([channel]) => channel === 'metaproject:session-retry').map(([, input]) => input);
const happen = (name: string) => act(async () => { window.dispatchEvent(new Event(name)); });

it('closes the window and goes on when the remembered account comes back meanwhile', async () => {
  await show(out);
  await act(async () => node.querySelector('button')?.click());
  expect(dialog()).not.toBeNull();
  await publish({ ...out, phase: 'restoring', epoch: 2, attemptId: 'quiet' });
  expect(dialog()).not.toBeNull();
  await publish(signed);
  expect(dialog()).toBeNull();
  expect(resume).toHaveBeenCalledExactlyOnceWith(signed);
});

it('sends what somebody typed even while the remembered account is being restored', async () => {
  await show(out);
  await publish({ ...out, phase: 'restoring', epoch: 2, attemptId: 'quiet' });
  for (const [name, value] of [['username', 'nora@fixture.invalid'], ['password', 'fixture-only']] as const) {
    const input = dialog()?.querySelector<HTMLInputElement>(`input[name=${name}]`);
    if (input) input.value = value;
  }
  await act(async () => dialog()?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(bridge.invoke).toHaveBeenCalledWith('metaproject:session-login', expect.objectContaining({ epoch: 2, username: 'nora@fixture.invalid' }));
});

it.each(['network', 'unavailable', 'throttled'])('asks for no password at the start while a remembered account only waits (%s)', async (reason) => {
  await show({ ...offline, reason });
  expect(dialog()).toBeNull();
});

it.each([{ ...out, reason: 'expired' }, { ...offline, reason: 'denied' }])('still asks at the start where waiting does not help: $reason', async (snapshot) => {
  await show(snapshot);
  expect(dialog()).not.toBeNull();
});

it('tries again as soon as the computer is back online or somebody comes back, but not at every click', async () => {
  await show(offline);
  await happen('online');
  expect(retries()).toEqual([{ epoch: 1 }]);
  await happen('focus');
  expect(retries()).toHaveLength(1);
  await act(async () => vi.advanceTimersByTime(10_000));
  await happen('focus');
  expect(retries()).toHaveLength(2);
  await publish(signed);
  await act(async () => vi.advanceTimersByTime(10_000));
  await happen('online');
  expect(retries()).toHaveLength(2);
});
