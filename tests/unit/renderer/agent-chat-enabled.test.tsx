// @vitest-environment jsdom
/** useAgentChatEnabled: IDE setting x project choice precedence, live on settings:changed. */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@shared/types';
import { useAgentChatEnabled } from '@renderer/hooks/useAgentChatEnabled';
import { AgentsPanel } from '@renderer/components/settings/AgentsPanel';
import { AGENT_CHAT_COPY, AGENT_CHAT_TESTIDS } from '@renderer/agent-chat-contract';

const bridge = vi.hoisted(() => ({
  ide: undefined as unknown,
  failSet: false,
  sets: [] as Array<{ key: string; value: unknown }>,
  listeners: new Map<string, Set<(p: unknown) => void>>(),
}));
vi.mock('@renderer/api', () => ({
  api: {
    on: (channel: string, fn: (p: unknown) => void) => {
      const set = bridge.listeners.get(channel) ?? new Set();
      set.add(fn);
      bridge.listeners.set(channel, set);
      return () => { set.delete(fn); };
    },
    invoke: async (channel: string, req: { key?: string; value?: unknown }) => {
      if (channel === 'settings:set') {
        if (bridge.failSet) throw new Error('boom');
        bridge.sets.push({ key: req.key!, value: req.value });
        if (req.key === 'agent_chat_enabled') bridge.ide = req.value;
        return {};
      }
      return { value: req.key === 'agent_chat_enabled' ? bridge.ide : undefined };
    },
  },
}));


const project = (agentChat?: unknown): Project => ({
  id: 1, rootId: 1, path: '/p', name: 'P', metaprojectProjectId: null, linkedChatChannelId: null,
  lastOpenedAt: null, pinned: false, hidden: false, firstLaunchedAt: null,
  config: agentChat === undefined ? {} : { agentChat },
} as unknown as Project);

const flush = async (): Promise<void> => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
async function run(p: Project | null) {
  const hook = renderHook(() => useAgentChatEnabled(p));
  await flush();
  return hook;
}

beforeEach(() => { bridge.ide = undefined; bridge.failSet = false; bridge.sets = []; bridge.listeners.clear(); });
afterEach(() => { cleanup(); });

describe('useAgentChatEnabled precedence (AC7)', () => {
  it.each([
    [true, undefined, true],
    [false, undefined, false],
    [false, 'on', true],
    [true, 'off', false],
  ] as const)('IDE %s + project %s -> %s', async (ide, choice, expected) => {
    bridge.ide = ide;
    const { result } = await run(project(choice));
    expect(result.current).toBe(expected);
  });

  it('treats a garbage project value as Use IDE setting (AC3)', async () => {
    bridge.ide = false;
    expect((await run(project('maybe'))).result.current).toBe(false);
    cleanup();
    bridge.ide = true;
    expect((await run(project(42))).result.current).toBe(true);
  });

  it('is on for an unset or non-boolean IDE value and with no project (AC3)', async () => {
    expect((await run(null)).result.current).toBe(true);
    cleanup();
    bridge.ide = 'no';
    expect((await run(project())).result.current).toBe(true);
  });

  it('follows settings:changed for its key (AC11)', async () => {
    bridge.ide = true;
    const { result } = await run(project());
    expect(result.current).toBe(true);
    bridge.ide = false;
    await act(async () => { bridge.listeners.get('settings:changed')?.forEach((fn) => fn({ key: 'agent_chat_enabled' })); });
    await flush();
    expect(result.current).toBe(false);
  });

  it('follows a changed project choice on re-render', async () => {
    bridge.ide = true;
    let p = project();
    const hook = renderHook(() => useAgentChatEnabled(p));
    await flush();
    expect(hook.result.current).toBe(true);
    p = project('off');
    hook.rerender();
    expect(hook.result.current).toBe(false);
  });
});

describe('AgentsPanel agent chat switch (AC1, AC2, AC8, AC10)', () => {
  const toggle = () => screen.getByTestId(AGENT_CHAT_TESTIDS.ideToggle) as HTMLInputElement;
  async function mountPanel() {
    render(<AgentsPanel />);
    await flush();
  }
  const click = async () => { fireEvent.click(toggle()); await flush(); };

  it.each([[undefined], ['no'], [true]])('is On when stored %j (AC1, AC3)', async (stored) => {
    bridge.ide = stored;
    await mountPanel();
    expect(toggle().checked).toBe(true);
  });

  it('is Off when stored false', async () => {
    bridge.ide = false;
    await mountPanel();
    expect(toggle().checked).toBe(false);
  });

  it('has the accessible name "Agent chat" and is reachable and focusable (AC10)', async () => {
    await mountPanel();
    expect(screen.getByRole('switch', { name: AGENT_CHAT_COPY.ideAriaLabel })).toBe(toggle());
    expect(toggle().disabled).toBe(false);
    expect(toggle().tabIndex).toBeGreaterThanOrEqual(0);
    toggle().focus();
    expect(document.activeElement).toBe(toggle());
  });

  it('saves through settings:set and shows the exact notice after turning Off (AC2, AC8)', async () => {
    await mountPanel();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).toBeNull();
    await click();
    expect(bridge.sets).toEqual([{ key: 'agent_chat_enabled', value: false }]);
    expect(screen.getByTestId(AGENT_CHAT_TESTIDS.ideNotice).textContent).toBe(AGENT_CHAT_COPY.notice);
    expect(toggle().checked).toBe(false);
  });

  it('shows the notice after turning back On from a stored Off (AC8)', async () => {
    bridge.ide = false;
    await mountPanel();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).toBeNull();
    await click();
    expect(bridge.sets).toEqual([{ key: 'agent_chat_enabled', value: true }]);
    expect(screen.getByTestId(AGENT_CHAT_TESTIDS.ideNotice)).not.toBeNull();
  });

  it('keeps the notice after switching back, until unmount (AC8)', async () => {
    await mountPanel();
    await click();
    await click();
    expect(screen.getByTestId(AGENT_CHAT_TESTIDS.ideNotice)).not.toBeNull();
    cleanup();
    await mountPanel();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).toBeNull();
  });

  it('shows no notice and keeps the switch where it was when the save fails (AC8)', async () => {
    bridge.failSet = true;
    await mountPanel();
    await click();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).toBeNull();
    expect(toggle().checked).toBe(true);
    expect(screen.getByTestId(AGENT_CHAT_TESTIDS.ideError).textContent).toBe(AGENT_CHAT_COPY.saveFailed);
    expect(screen.getByTestId(AGENT_CHAT_TESTIDS.ideError).getAttribute('role')).toBe('alert');
  });

  it('clears the save error on the next successful save', async () => {
    bridge.failSet = true;
    await mountPanel();
    await click();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideError)).not.toBeNull();
    bridge.failSet = false;
    await click();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideError)).toBeNull();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).not.toBeNull();
  });

  it('opens no confirmation dialog when switching Off (D7)', async () => {
    await mountPanel();
    await click();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
