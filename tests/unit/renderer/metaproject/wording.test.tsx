// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { failureText, signInFailureText } from '@renderer/metaproject/failure-text';
import { MetaprojectSessionProvider } from '@renderer/metaproject/session';
import { EARLIER_METAPROJECT_ADDRESSES, METAPROJECT_ADDRESS } from '@shared/metaproject-address';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => undefined) }));
vi.mock('@renderer/api', () => ({ api: bridge }));
let root: Root;
let node: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  node = document.body.appendChild(document.createElement('div')); root = createRoot(node);
});
afterEach(() => { act(() => root.unmount()); node.remove(); vi.unstubAllGlobals(); });

async function openAt(origin: string, login: object = {}): Promise<HTMLElement> {
  const out = { phase: 'signed-out', epoch: 1, origin, configuredOrigin: origin };
  bridge.invoke.mockImplementation(async (channel: string) => channel === 'metaproject:session-login' ? login : out);
  await act(async () => root.render(<MetaprojectSessionProvider><p>app</p></MetaprojectSessionProvider>));
  const dialog = node.querySelector<HTMLElement>('[role=dialog]');
  if (!dialog) throw new Error('no sign-in window');
  return dialog;
}

it.each([
  [METAPROJECT_ADDRESS, 'Email address'],
  [EARLIER_METAPROJECT_ADDRESSES[0] ?? '', 'Username or email'],
  ['https://fixture.invalid', 'Username or email'],
])('asks at %s for what works there: %s', async (origin, label) => {
  const dialog = await openAt(origin);
  expect(dialog.querySelector('input[name=username]')?.closest('label')?.textContent).toBe(label);
});

it('speaks of sign-in attempts only where somebody signs in', async () => {
  const dialog = await openAt('https://fixture.invalid', { ok: false, reason: 'throttled' });
  for (const input of dialog.querySelectorAll<HTMLInputElement>('input[name=username], input[name=password]')) input.value = 'fixture';
  await act(async () => { dialog.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(dialog.querySelector('[role=alert]')?.textContent).toContain('sign-in attempts');
  expect(failureText({ reason: 'throttled' })).toBe('Metaproject is busy. Wait a moment and try again.');
  expect(signInFailureText({ reason: 'conflict' })).not.toContain('disk');
  expect(signInFailureText({ reason: 'rejected', detail: 'use-email' })).toContain('email address');
});

it('names servers and addresses the way people do', () => {
  for (const reason of ['invalid-origin', 'origin-mismatch'] as const) expect(failureText({ reason })).not.toMatch(/origin/i);
});
