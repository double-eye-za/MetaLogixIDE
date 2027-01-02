// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UpdateState } from '@shared/updates-contract';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(() => () => undefined), platform: 'win32' }));
vi.mock('@renderer/api', () => ({ api: bridge }));
import { UpdateDialog } from '@renderer/components/UpdateDialog';

let node: HTMLElement;
let root: Root;
const close = vi.fn();
const base: UpdateState = { phase: 'available', current: '0.3.7', next: '0.4.0', percent: 0, installs: true };
const show = (change: Partial<UpdateState> = {}) => act(async () => root.render(<UpdateDialog state={{ ...base, ...change }} onClose={close} />));
const buttons = () => [...document.querySelectorAll('[role="dialog"] button')].map((button) => button.textContent);
const click = (text: string) => act(async () => { [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === text)?.click(); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  node = document.body.appendChild(document.createElement('div'));
  root = createRoot(node);
  bridge.invoke.mockReset().mockImplementation(async (channel: string) => (channel === 'settings:get' ? { value: true } : channel === 'updates:install' ? { ok: false, liveShells: 2 } : {}));
});
afterEach(() => { act(() => root.unmount()); node.remove(); vi.unstubAllGlobals(); });

it('looks right away and offers the download', async () => {
  await show();
  expect(bridge.invoke).toHaveBeenCalledWith('updates:check', undefined);
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Version 0.4.0 is available. You have 0.3.7.');
  await click('Download');
  expect(bridge.invoke).toHaveBeenCalledWith('updates:download', undefined);
});

it('leads to the page where the IDE cannot replace itself', async () => {
  await show({ installs: false });
  expect(buttons()).toEqual(['Close', 'Open download page']);
  await click('Open download page');
  expect(bridge.invoke).toHaveBeenCalledWith('updates:open-page', undefined);
});

it('names the running shells before it ends them', async () => {
  await show({ phase: 'ready' });
  await click('Restart and install now');
  expect(bridge.invoke).toHaveBeenLastCalledWith('updates:install', { confirmed: false });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('2 shells are running');
  await click('Restart anyway');
  expect(bridge.invoke).toHaveBeenLastCalledWith('updates:install', { confirmed: true });
});

it('tries the download again, not the look, when the download broke off', async () => {
  await show({ phase: 'failed' });
  await click('Download');
  expect(bridge.invoke).toHaveBeenLastCalledWith('updates:download', undefined);
  await show({ phase: 'failed', next: null });
  expect(buttons()).toEqual(['Close', 'Check for updates']);
});

it('keeps the choice not to look by itself, and has none to offer from source', async () => {
  await show({ phase: 'latest', next: null });
  await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click(); });
  expect(bridge.invoke).toHaveBeenLastCalledWith('settings:set', { key: 'updates_check_automatically', value: false });
  await show({ phase: 'off', next: null });
  expect(document.querySelector('input')).toBeNull();
  expect(buttons()).toEqual(['Close']);
});
