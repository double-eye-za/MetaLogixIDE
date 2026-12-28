// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadAgentsBoard,
  loadBoard,
  loadNotificationsBoard,
  useAgentsBoard,
  useBoardSettings,
  useNotificationsBoard,
} from '@renderer/components/settings/board-settings';

const store = vi.hoisted(() => ({ values: new Map<string, unknown>(), reads: [] as string[], sets: [] as unknown[], failSet: false }));
vi.mock('@renderer/api', () => ({
  api: {
    invoke: async (channel: string, req: { key: string; value?: unknown }) => {
      if (channel === 'settings:set') {
        if (store.failSet) throw new Error('boom');
        store.sets.push(req);
        return {};
      }
      store.reads.push(req.key);
      return { value: store.values.get(req.key) };
    },
  },
}));

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  store.values.clear();
  store.reads.length = 0;
  store.sets.length = 0;
  store.failSet = false;
});

describe('board loaders read only their own tab keys (AC2)', () => {
  it('General reads exactly its six keys', async () => {
    await loadBoard();
    expect([...store.reads].sort()).toEqual(['keep_alive_cap', 'max_watched_paths', 'restore_shells_on_launch', 'scan_depth', 'show_status_bar', 'show_status_bar_ports']);
  });

  it('Agents reads exactly agent chat and activity log', async () => {
    await loadAgentsBoard();
    expect([...store.reads].sort()).toEqual(['activity_log_enabled', 'agent_chat_enabled']);
  });

  it('Notifications reads exactly the two notify keys', async () => {
    await loadNotificationsBoard();
    expect([...store.reads].sort()).toEqual(['notify_claude_finished', 'notify_claude_needs_input']);
  });

  it('never reads frost_terminal', async () => {
    await Promise.all([loadBoard(), loadAgentsBoard(), loadNotificationsBoard()]);
    expect(store.reads).not.toContain('frost_terminal');
  });
});

describe('loaded values and defaults', () => {
  it('General defaults the toggles on and passes numbers through', async () => {
    store.values.set('keep_alive_cap', 5);
    store.values.set('show_status_bar_ports', false);
    expect(await loadBoard()).toMatchObject({ cap: 5, showPorts: false, showStatusBar: true });
  });

  it.each([undefined, null, 0, '', 'no'])('agent chat reads stored %j as on', async (stored) => {
    store.values.set('agent_chat_enabled', stored);
    expect(await loadAgentsBoard()).toMatchObject({ agentChat: true });
  });

  it('agent chat reads stored false as off; activity log non-boolean as on', async () => {
    store.values.set('agent_chat_enabled', false);
    store.values.set('activity_log_enabled', 'no');
    expect(await loadAgentsBoard()).toMatchObject({ agentChat: false, activityLog: true });
  });

  it('activity log reads stored false as off', async () => {
    store.values.set('activity_log_enabled', false);
    expect(await loadAgentsBoard()).toMatchObject({ activityLog: false });
  });

  it('notifications default on', async () => {
    expect(await loadNotificationsBoard()).toEqual({ notifyNeedsInput: true, notifyFinished: true });
  });
});

describe('hooks save through settings:set', () => {
  it('useBoardSettings.update sets locally and saves', async () => {
    const { result } = renderHook(() => useBoardSettings());
    await flush();
    act(() => result.current.update('show_status_bar', false));
    expect(result.current.showStatusBar).toBe(false);
    expect(store.sets).toEqual([{ key: 'show_status_bar', value: false }]);
  });

  it('useNotificationsBoard.update saves its key', async () => {
    const { result } = renderHook(() => useNotificationsBoard());
    await flush();
    act(() => result.current.update('notify_claude_finished', false));
    expect(result.current.notifyFinished).toBe(false);
    expect(store.sets).toEqual([{ key: 'notify_claude_finished', value: false }]);
  });

  it('useAgentsBoard.update saves the activity log', async () => {
    const { result } = renderHook(() => useAgentsBoard());
    await flush();
    act(() => result.current.update('activity_log_enabled', false));
    expect(store.sets).toEqual([{ key: 'activity_log_enabled', value: false }]);
  });

  it('saveAgentChat resolves false and writes nothing when unchanged', async () => {
    const { result } = renderHook(() => useAgentsBoard());
    await flush();
    let changed = true;
    await act(async () => { changed = await result.current.saveAgentChat(true); });
    expect(changed).toBe(false);
    expect(store.sets).toEqual([]);
  });

  it('saveAgentChat resolves true and updates when changed', async () => {
    const { result } = renderHook(() => useAgentsBoard());
    await flush();
    let changed = false;
    await act(async () => { changed = await result.current.saveAgentChat(false); });
    expect(changed).toBe(true);
    expect(result.current.agentChat).toBe(false);
  });

  it('saveAgentChat rejects on a failed write and keeps the value', async () => {
    const { result } = renderHook(() => useAgentsBoard());
    await flush();
    store.failSet = true;
    await act(async () => { await expect(result.current.saveAgentChat(false)).rejects.toThrow('boom'); });
    expect(result.current.agentChat).toBe(true);
  });
});
