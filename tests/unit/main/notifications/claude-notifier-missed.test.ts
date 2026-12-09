import { describe, it, expect, vi } from 'vitest';
import { ClaudeNotifier } from '@main/notifications/claude-notifier';
import { MissedNotices } from '@main/notifications/missed-notices';
import type { HookEvent } from '@main/claude-hooks/hook-event';
import type { ShellKey } from '@main/claude-hooks/session-registry';
import type { AppliedHook } from '@main/notifications/claude-hook-history';
import type { AgentState } from '@shared/agent-state';

const API0: ShellKey = { projectId: 1, shellIndex: 0 };

function setup(opts: { viewing?: boolean; forward?: boolean; supported?: boolean; needsInput?: boolean; sticky?: boolean } = {}) {
  const missed = new MissedNotices(() => 42);
  const show = vi.fn((opts: { sticky?: boolean }) => ({ close: () => { void opts; } }));
  const toggles = { notify_claude_needs_input: opts.needsInput ?? true, notify_claude_finished: true };
  const notifier = new ClaudeNotifier({
    notifications: { isSupported: () => opts.supported ?? true, show },
    isViewing: () => opts.viewing ?? false,
    forward: () => opts.forward ?? false,
    navigate: vi.fn(),
    settings: { get: (k) => toggles[k] },
    projectName: () => 'api',
    shellTab: () => ({ position: 2, count: 3, label: 'Claude' }),
    missed,
    stickyNeedsInput: () => opts.sticky ?? true,
  });
  return { notifier, missed, show };
}

function hook(event: Partial<HookEvent> & { hookEventName: string }, from: AgentState, to: AgentState): AppliedHook {
  return {
    hook: { sessionId: 's', shell: API0, event: { notificationType: null, message: null, backgroundTaskCount: 0, toolName: null, toolTarget: null, toolOk: null, ...event } as HookEvent },
    from, to,
  };
}
const needsInput = (): AppliedHook => hook({ hookEventName: 'Notification', notificationType: 'permission_prompt', message: 'Allow?' }, 'busy', 'blocked');
const stop = (): AppliedHook => hook({ hookEventName: 'Stop' }, 'busy', 'idle');

describe('ClaudeNotifier — missed notices inbox', () => {
  it('records a delivered notice with project, tab and kind', () => {
    const { notifier, missed } = setup();
    notifier.handle(needsInput());
    expect(missed.list()).toEqual([{
      projectId: 1, shellIndex: 0, projectName: 'api', place: 'api (tab 2)', tabLabel: 'Claude',
      kind: 'needs-input', headline: 'Claude needs permission', body: 'Allow?', at: 42,
    }]);
  });

  it('records nothing when the user is viewing the shell', () => {
    const { notifier, missed } = setup({ viewing: true });
    notifier.handle(needsInput());
    expect(missed.count()).toBe(0);
  });

  it('records nothing when the notice went to another fleet machine', () => {
    const { notifier, missed } = setup({ forward: true });
    notifier.handle(needsInput());
    expect(missed.count()).toBe(0);
  });

  it('respects the kind toggle', () => {
    const { notifier, missed } = setup({ needsInput: false });
    notifier.handle(needsInput());
    expect(missed.count()).toBe(0);
  });

  it('still records when the OS cannot show notifications', () => {
    const { notifier, missed, show } = setup({ supported: false });
    notifier.handle(needsInput());
    expect(show).not.toHaveBeenCalled();
    expect(missed.count()).toBe(1);
  });

  it('the latest notice for a shell wins', () => {
    const { notifier, missed } = setup();
    notifier.handle(needsInput());
    notifier.handle(stop());
    expect(missed.list().map((n) => n.kind)).toEqual(['finished']);
  });

  it('clears the shell\'s entry when the shell exits', () => {
    const { notifier, missed } = setup();
    notifier.handle(needsInput());
    notifier.shellExited(API0);
    expect(missed.count()).toBe(0);
  });
});

describe('ClaudeNotifier — sticky needs-input pop-ups', () => {
  it('asks for a sticky pop-up for needs-input when the setting is on', () => {
    const { notifier, show } = setup({ sticky: true });
    notifier.handle(needsInput());
    expect(show.mock.calls[0]![0].sticky).toBe(true);
  });

  it('never makes finished pop-ups sticky', () => {
    const { notifier, show } = setup({ sticky: true });
    notifier.handle(stop());
    expect(show.mock.calls[0]![0].sticky).toBe(false);
  });

  it('is not sticky when the setting is off', () => {
    const { notifier, show } = setup({ sticky: false });
    notifier.handle(needsInput());
    expect(show.mock.calls[0]![0].sticky).toBe(false);
  });
});
