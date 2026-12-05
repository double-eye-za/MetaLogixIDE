// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentsPanel } from '@renderer/components/settings/AgentsPanel';
import { AGENT_CHAT_COPY, AGENT_CHAT_TESTIDS } from '@renderer/agent-chat-contract';
import { ACTIVITY_LOG_COPY, ACTIVITY_LOG_TESTIDS } from '@renderer/activity-log-contract';
import { SETTINGS_TAB_COPY } from '@renderer/components/settings/settings-tabs-contract';

const bridge = vi.hoisted(() => ({ ide: undefined as unknown, activity: undefined as unknown, failSet: false, sets: [] as Array<{ key: string; value: unknown }> }));
vi.mock('@renderer/api', () => ({
  api: {
    invoke: async (channel: string, req: { key: string; value?: unknown }) => {
      if (channel === 'settings:set') {
        if (bridge.failSet) throw new Error('boom');
        bridge.sets.push({ key: req.key, value: req.value });
        if (req.key === 'agent_chat_enabled') bridge.ide = req.value;
        return {};
      }
      return { value: req.key === 'agent_chat_enabled' ? bridge.ide : req.key === 'activity_log_enabled' ? bridge.activity : undefined };
    },
  },
}));

const flush = async (): Promise<void> => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const toggle = () => screen.getByTestId(AGENT_CHAT_TESTIDS.ideToggle) as HTMLInputElement;
async function mount() { render(<AgentsPanel />); await flush(); }
const click = async () => { fireEvent.click(toggle()); await flush(); };

beforeEach(() => { bridge.ide = undefined; bridge.activity = undefined; bridge.failSet = false; bridge.sets = []; });
afterEach(cleanup);

describe('AgentsPanel layout (AC2)', () => {
  it('renders Agent chat then the activity log, and nothing else', async () => {
    await mount();
    const ids = [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));
    expect(ids.filter((i) => i === AGENT_CHAT_TESTIDS.ideToggle || i === ACTIVITY_LOG_TESTIDS.toggle)).toEqual([AGENT_CHAT_TESTIDS.ideToggle, ACTIVITY_LOG_TESTIDS.toggle]);
    expect(screen.getAllByRole('switch')).toHaveLength(2);
  });

  it('names the activity switch "Record agent activity" with its hint', async () => {
    await mount();
    expect(SETTINGS_TAB_COPY.recordAgentActivity).toBe('Record agent activity');
    expect(screen.getByRole('switch', { name: 'Record agent activity' })).toBeTruthy();
    expect(screen.getByText(ACTIVITY_LOG_COPY.hint)).toBeTruthy();
  });

  it('shows the Agent chat hint and name', async () => {
    await mount();
    expect(screen.getByRole('switch', { name: AGENT_CHAT_COPY.ideAriaLabel })).toBe(toggle());
    expect(screen.getByText(AGENT_CHAT_COPY.ideHint)).toBeTruthy();
  });

  it('saves the activity log through settings:set', async () => {
    await mount();
    fireEvent.click(screen.getByTestId(ACTIVITY_LOG_TESTIDS.toggle));
    await flush();
    expect(bridge.sets).toEqual([{ key: 'activity_log_enabled', value: false }]);
  });
});

describe('AgentsPanel agent chat switch (AC3)', () => {
  it.each([[undefined], ['no'], [true]])('is On when stored %j', async (stored) => {
    bridge.ide = stored;
    await mount();
    expect(toggle().checked).toBe(true);
  });

  it('is Off when stored false', async () => {
    bridge.ide = false;
    await mount();
    expect(toggle().checked).toBe(false);
  });

  it('shows the exact restart notice after a changing save and keeps it until unmount', async () => {
    await mount();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).toBeNull();
    await click();
    expect(bridge.sets).toEqual([{ key: 'agent_chat_enabled', value: false }]);
    expect(screen.getByTestId(AGENT_CHAT_TESTIDS.ideNotice).textContent).toBe(AGENT_CHAT_COPY.notice);
    await click();
    expect(screen.getByTestId(AGENT_CHAT_TESTIDS.ideNotice)).not.toBeNull();
    cleanup();
    await mount();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).toBeNull();
  });

  it('shows the save error as an alert, keeps the switch and shows no notice when the save fails', async () => {
    bridge.failSet = true;
    await mount();
    await click();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).toBeNull();
    expect(toggle().checked).toBe(true);
    const err = screen.getByTestId(AGENT_CHAT_TESTIDS.ideError);
    expect(err.textContent).toBe(AGENT_CHAT_COPY.saveFailed);
    expect(err.getAttribute('role')).toBe('alert');
  });

  it('clears the error on the next successful save', async () => {
    bridge.failSet = true;
    await mount();
    await click();
    bridge.failSet = false;
    await click();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideError)).toBeNull();
    expect(screen.queryByTestId(AGENT_CHAT_TESTIDS.ideNotice)).not.toBeNull();
  });

  it('opens no confirmation dialog', async () => {
    await mount();
    await click();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
