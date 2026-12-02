/**
 * "Could not load the tools" watcher (plan §2.8), with fake timers and an injected file reader: one log per
 * shell generation when a detected agent has not called the bus within 30 s, the reason order (skip-file
 * entry, then not started through metaIDE options, then version/config), no log when the agent connects in
 * time, and the skip file read only at the 30 s mark and deleted on shell exit.
 */
import log from 'electron-log/main';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConnectWatch, type ConnectWatchDeps } from '@main/agent-bus/connect-watch';
import type { IdentityState } from '@main/agent-bus/identity-registry';

const SHELL = { projectId: 2, shellIndex: 3 };
const SKIP = '/home/u/.metaide/agent-bus/run/abc.skip';

let state: IdentityState | null;
let files: Record<string, string>;
let argv: string[] | null;
let warn: ReturnType<typeof vi.spyOn>;

function watch(over: Partial<ConnectWatchDeps> = {}) {
  const deps: ConnectWatchDeps = {
    current: vi.fn(() => (state ? { ...state } : null)),
    skipFile: vi.fn(() => SKIP),
    launchArgv: vi.fn(() => argv),
    shellIntegrationEnabled: () => true,
    platform: 'linux',
    readFile: vi.fn((path: string) => files[path] ?? null),
    removeFile: vi.fn((path: string) => {
      files = Object.fromEntries(Object.entries(files).filter(([k]) => k !== path));
    }),
    ...over,
  };
  return { deps, w: createConnectWatch(deps) };
}

const agentSeen = (agent: 'claude' | 'codex' | 'opencode' | null = 'claude') => ({
  ...SHELL,
  agent,
  state: 'idle' as const,
});
const messages = () => warn.mock.calls.map((c: unknown[]) => c[0]);

beforeEach(() => {
  vi.useFakeTimers();
  state = { generation: 'g1', shellId: 'abc', connected: false };
  files = {};
  argv = ['/bin/zsh', '-l'];
  warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('timing', () => {
  it('logs once, at 30 s, when the agent has not connected', () => {
    const { w } = watch();
    w.onAgentState(agentSeen('claude'));
    vi.advanceTimersByTime(29_999);
    expect(messages()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(messages()).toEqual([
      '[agent-bus] claude in shell 3 has not connected to metaIDE tools: agent older than 2.1.332 or user config overrides',
    ]);
  });

  it('logs nothing when the agent connects within 30 s', () => {
    const { w } = watch();
    w.onAgentState(agentSeen());
    vi.advanceTimersByTime(10_000);
    state!.connected = true;
    vi.advanceTimersByTime(30_000);
    expect(messages()).toEqual([]);
  });

  it('does not start a timer for an already connected shell', () => {
    state!.connected = true;
    const { w, deps } = watch();
    w.onAgentState(agentSeen());
    state!.connected = false;
    vi.advanceTimersByTime(60_000);
    expect(messages()).toEqual([]);
    expect(deps.readFile).not.toHaveBeenCalled();
  });

  it('logs at most once per generation, however many state changes arrive', () => {
    const { w } = watch();
    for (let i = 0; i < 5; i++) w.onAgentState(agentSeen());
    vi.advanceTimersByTime(30_000);
    w.onAgentState(agentSeen());
    vi.advanceTimersByTime(60_000);
    expect(messages()).toHaveLength(1);
  });

  it('a new generation in the same shell gets its own log', () => {
    const { w } = watch();
    w.onAgentState(agentSeen());
    vi.advanceTimersByTime(30_000);
    state = { generation: 'g2', shellId: 'def', connected: false };
    w.onAgentState(agentSeen('codex'));
    vi.advanceTimersByTime(30_000);
    expect(messages()).toHaveLength(2);
    expect(messages()[1]).toContain('codex in shell 3');
  });

  it('cancels when the agent leaves the shell before 30 s', () => {
    const { w } = watch();
    w.onAgentState(agentSeen());
    vi.advanceTimersByTime(5_000);
    w.onAgentState(agentSeen(null));
    vi.advanceTimersByTime(60_000);
    expect(messages()).toEqual([]);
  });

  it('stays silent when the shell was replaced before the 30 s mark', () => {
    const { w } = watch();
    w.onAgentState(agentSeen());
    state = { generation: 'g2', shellId: 'def', connected: false };
    vi.advanceTimersByTime(30_000);
    expect(messages()).toEqual([]);
  });

  it('ignores a shell with no bus identity or a pending one', () => {
    const { w } = watch();
    state = null;
    w.onAgentState(agentSeen());
    state = { generation: null, shellId: 'x', connected: false };
    w.onAgentState(agentSeen());
    vi.advanceTimersByTime(60_000);
    expect(messages()).toEqual([]);
  });

  it('stop cancels pending timers', () => {
    const { w } = watch();
    w.onAgentState(agentSeen());
    w.stop();
    vi.advanceTimersByTime(60_000);
    expect(messages()).toEqual([]);
  });
});

describe('reason order', () => {
  it('1. a skip-file entry for this agent wins over everything', () => {
    argv = ['pwsh'];
    files[SKIP] = 'codex\tfunction\nclaude\talias\n';
    const { w } = watch({ platform: 'win32' });
    w.onAgentState(agentSeen('claude'));
    vi.advanceTimersByTime(30_000);
    expect(messages()[0]).toBe(
      '[agent-bus] claude in shell 3 has not connected to metaIDE tools: user alias for claude',
    );
  });

  it.each([
    ['function', 'codex', 'user function for codex'],
    ['override', 'opencode', 'user-set OPENCODE_CONFIG'],
  ] as const)('1. skip kind %s', (kind, agent, reason) => {
    files[SKIP] = `${agent}\t${kind}\n`;
    const { w } = watch();
    w.onAgentState(agentSeen(agent));
    vi.advanceTimersByTime(30_000);
    expect(messages()[0]).toMatch(new RegExp(`: ${reason}$`));
  });

  it("1. another agent's skip entry does not count", () => {
    files[SKIP] = 'codex\talias\n';
    const { w } = watch();
    w.onAgentState(agentSeen('claude'));
    vi.advanceTimersByTime(30_000);
    expect(messages()[0]).toMatch(/agent older than 2\.1\.332/);
  });

  it.each([
    ['a fish shell', ['/usr/bin/fish'], 'linux', true],
    ['sh', ['/bin/sh'], 'darwin', true],
    ['a Windows hand-typed agent', ['C:\\Windows\\System32\\cmd.exe'], 'win32', true],
    ['Git Bash on Windows', ['C:\\Program Files\\Git\\bin\\bash.exe'], 'win32', true],
    ['zsh with shell integration switched off', ['/bin/zsh', '-l'], 'linux', false],
  ] as const)(
    '2. hand-typed in %s: not started through metaIDE options',
    (_label, launch, platform, enabled) => {
      argv = [...launch];
      const { w } = watch({ platform, shellIntegrationEnabled: () => enabled });
      w.onAgentState(agentSeen('codex'));
      vi.advanceTimersByTime(30_000);
      expect(messages()[0]).toMatch(
        /: not started through metaIDE options \(non-zsh\/bash shell, or Windows hand-typed\)$/,
      );
    },
  );

  it.each([
    [
      'hand-typed in bash',
      ['/usr/bin/bash', '-l'],
      'opencode',
      'agent older than 2.4.3 or user config overrides',
    ],
    [
      'launched as the agent',
      ['codex'],
      'codex',
      'agent older than 0.172.0 or user config overrides',
    ],
    [
      'launched as the agent on Windows',
      ['codex.cmd'],
      'codex',
      'agent older than 0.172.0 or user config overrides',
    ],
  ] as const)('3. %s: version or config', (_label, launch, agent, reason) => {
    argv = [...launch];
    const { w } = watch({ platform: launch[0] === 'codex.cmd' ? 'win32' : 'linux' });
    w.onAgentState(agentSeen(agent));
    vi.advanceTimersByTime(30_000);
    expect(messages()[0]).toMatch(new RegExp(`: ${reason.replace(/\./g, '\\.')}$`));
  });

  it('3. an unknown launch argv falls through to version or config', () => {
    argv = null;
    const { w } = watch();
    w.onAgentState(agentSeen('claude'));
    vi.advanceTimersByTime(30_000);
    expect(messages()[0]).toMatch(/agent older than/);
  });
});

describe('skip file', () => {
  it('is read only at the 30 s mark, never before', () => {
    const { w, deps } = watch();
    w.onAgentState(agentSeen());
    vi.advanceTimersByTime(29_000);
    expect(deps.readFile).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(deps.readFile).toHaveBeenCalledTimes(1);
    expect(deps.readFile).toHaveBeenCalledWith(SKIP);
  });

  it('is deleted when the shell exits, and a pending timer is dropped', () => {
    files[SKIP] = 'claude\talias\n';
    const { w, deps } = watch();
    w.onAgentState(agentSeen());
    w.shellExited('g1', SKIP);
    expect(deps.removeFile).toHaveBeenCalledWith(SKIP);
    vi.advanceTimersByTime(60_000);
    expect(messages()).toEqual([]);
  });

  it('exit without a skip file removes nothing', () => {
    const { w, deps } = watch();
    w.shellExited('g1', null);
    expect(deps.removeFile).not.toHaveBeenCalled();
  });

  it('a failing remove is swallowed and logged at debug', () => {
    const debug = vi.spyOn(log, 'debug').mockImplementation(() => undefined);
    const { w } = watch({
      removeFile: () => {
        throw new Error('EACCES');
      },
    });
    expect(() => w.shellExited('g1', SKIP)).not.toThrow();
    expect(debug).toHaveBeenCalled();
  });

  it("an exit of another generation leaves this shell's timer alone", () => {
    const { w } = watch();
    w.onAgentState(agentSeen());
    w.shellExited('g0', null);
    vi.advanceTimersByTime(30_000);
    expect(messages()).toHaveLength(1);
  });
});
