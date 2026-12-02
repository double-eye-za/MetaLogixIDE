import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import log from 'electron-log/main';
import { createBusDecorator, type BusDecoratorDeps } from '@main/agent-bus/bus-decorator';
import { busPaths, type AgentBusHandle, type BusShellKey, type ShellLaunchRewriter } from '@main/agent-bus/contract';
import { createLaunchDecorator } from '@main/claude-hooks/launch-decorator';
import type { ResolvedLaunch } from '@main/domain/launch';

const BASE = 'http://127.0.0.1:4321/mcp';
const paths = busPaths('/home/u');
const PLUGIN = paths.claudePlugin;
const SKIP = (shellId: string): string => `${paths.runDir}/${shellId}.skip`;

interface FakeHandle extends AgentBusHandle {
  calls: string[];
}

function fakeHandle(baseUrl: string | null = BASE): FakeHandle {
  let n = 0;
  const latest = new Map<string, string>();
  const key = (s: BusShellKey): string => `${s.projectId}:${s.shellIndex}`;
  const calls: string[] = [];
  return {
    calls,
    paths,
    baseUrl: () => baseUrl,
    issue: (shell) => {
      n += 1;
      calls.push(`issue ${key(shell)}`);
      latest.set(key(shell), `sid-${n}`);
      return { token: `TOKEN-SECRET-${n}`, shellId: `sid-${n}` };
    },
    skipFilePath: (shell) => {
      calls.push(`skip ${key(shell)}`);
      const id = latest.get(key(shell));
      return id ? SKIP(id) : null;
    },
    stop: async () => {},
  };
}

function launchOf(argv: string[], env: Record<string, string> = { FOO: 'bar' }): ResolvedLaunch {
  return { argv, env, cwd: '/proj', variant: 'first' };
}

function setup(over: Partial<BusDecoratorDeps> & { bus?: FakeHandle | null } = {}) {
  const bus = over.bus === undefined ? fakeHandle() : over.bus;
  const rewriteShell = vi.fn<ShellLaunchRewriter>((launch) => ({ ...launch, argv: [...launch.argv, '--rewritten'] }));
  const deps: BusDecoratorDeps = {
    handle: () => bus,
    shellIntegrationEnabled: () => true,
    rewriteShell,
    platform: 'linux',
    inheritedEnv: () => ({}),
    ...over,
  };
  return { decorate: createBusDecorator(deps), bus, rewriteShell: deps.rewriteShell as typeof rewriteShell };
}

let infoSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  infoSpy = vi.spyOn(log, 'info').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

function loggedText(): string {
  return JSON.stringify([...infoSpy.mock.calls, ...warnSpy.mock.calls]);
}

describe('bus down — launch untouched', () => {
  it('handle null: same object, shell not rewritten', () => {
    const { decorate, rewriteShell } = setup({ bus: null });
    const launch = launchOf(['zsh', '-l']);
    expect(decorate(1, 0, launch)).toBe(launch);
    expect(rewriteShell).not.toHaveBeenCalled();
  });

  it('baseUrl null: same object, no token issued', () => {
    const bus = fakeHandle(null);
    const { decorate } = setup({ bus });
    const launch = launchOf(['claude']);
    expect(decorate(1, 0, launch)).toBe(launch);
    expect(bus.calls).toEqual([]);
  });

  it('issue throws: launch untouched and the failure logged', () => {
    const bus = fakeHandle();
    bus.issue = () => { throw new Error('registry broke'); };
    const { decorate } = setup({ bus });
    const launch = launchOf(['claude']);
    expect(decorate(1, 0, launch)).toBe(launch);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[agent-bus]'), expect.anything());
  });
});

describe('every local spawn gets the bus env', () => {
  it('adds URL, token, root and skip file; keeps launch env, argv, cwd and variant', () => {
    const { decorate } = setup({ shellIntegrationEnabled: () => false });
    const out = decorate(7, 2, launchOf(['/usr/bin/python3', 'x.py'], { FOO: 'bar' }));
    expect(out).toEqual({
      argv: ['/usr/bin/python3', 'x.py'],
      env: {
        FOO: 'bar',
        METAIDE_BUS_URL: BASE,
        METAIDE_BUS_TOKEN: 'TOKEN-SECRET-1',
        METAIDE_BUS_ROOT: paths.root,
        METAIDE_BUS_SKIP_FILE: SKIP('sid-1'),
      },
      cwd: '/proj',
      variant: 'first',
    });
  });

  it('issues for the right shell and reads the skip file after issuing', () => {
    const { decorate, bus } = setup();
    decorate(7, 2, launchOf(['zsh']));
    expect(bus!.calls).toEqual(['issue 7:2', 'skip 7:2']);
  });

  it('a fresh token per spawn', () => {
    const { decorate } = setup();
    const a = decorate(1, 0, launchOf(['bash']));
    const b = decorate(1, 0, launchOf(['bash']));
    expect(a.env.METAIDE_BUS_TOKEN).not.toBe(b.env.METAIDE_BUS_TOKEN);
  });

  it('omits the skip-file variable when the handle has none', () => {
    const bus = fakeHandle();
    bus.skipFilePath = () => null;
    const { decorate } = setup({ bus });
    expect(decorate(1, 0, launchOf(['vim'])).env).not.toHaveProperty('METAIDE_BUS_SKIP_FILE');
  });

  it('overrides user-provided METAIDE_BUS_* values', () => {
    const { decorate } = setup();
    const out = decorate(1, 0, launchOf(['vim'], { METAIDE_BUS_TOKEN: 'forged', METAIDE_BUS_URL: 'http://evil' }));
    expect(out.env.METAIDE_BUS_TOKEN).toBe('TOKEN-SECRET-1');
    expect(out.env.METAIDE_BUS_URL).toBe(BASE);
  });

  it('does not mutate the input launch', () => {
    const { decorate } = setup();
    const launch = launchOf(['claude', '--continue'], { FOO: 'bar' });
    decorate(1, 0, launch);
    expect(launch).toEqual(launchOf(['claude', '--continue'], { FOO: 'bar' }));
  });

  it('never logs the token', () => {
    const { decorate } = setup({ inheritedEnv: () => ({ OPENCODE_CONFIG: '/mine.json' }) });
    for (const argv of [['claude'], ['codex'], ['opencode'], ['zsh']]) decorate(1, 0, launchOf(argv));
    expect(loggedText()).not.toContain('TOKEN-SECRET');
  });
});

describe('claude', () => {
  it.each([
    [['claude'], ['claude', '--plugin-dir', PLUGIN]],
    [['claude', '--continue'], ['claude', '--plugin-dir', PLUGIN, '--continue']],
    [['/opt/bin/claude', '-p', 'hi there'], ['/opt/bin/claude', '--plugin-dir', PLUGIN, '-p', 'hi there']],
    [['C:\\bin\\Claude.EXE'], ['C:\\bin\\Claude.EXE', '--plugin-dir', PLUGIN]],
  ])('%j -> %j', (argv, expected) => {
    const { decorate, rewriteShell } = setup();
    expect(decorate(1, 0, launchOf(argv)).argv).toEqual(expected);
    expect(rewriteShell).not.toHaveBeenCalled();
  });

  it('composes with the --settings decorator that runs first (services.ts order)', () => {
    const claudeDecorator = createLaunchDecorator({
      sessions: { issue: () => ({ id: 'hook-id', token: 'hook-tok' }), release: () => undefined },
      settingsPath: () => '/home/u/.metaide/claude-hooks/settings.json',
    });
    const { decorate } = setup();
    const out = decorate(1, 0, claudeDecorator(1, 0, launchOf(['claude', '--continue'])));
    expect(out.argv).toEqual(['claude', '--plugin-dir', PLUGIN, '--settings', '/home/u/.metaide/claude-hooks/settings.json', '--continue']);
    expect(out.env).toMatchObject({ METAIDE_HOOK_SHELL: 'hook-id', METAIDE_HOOK_TOKEN: 'hook-tok', METAIDE_BUS_TOKEN: 'TOKEN-SECRET-1' });
  });

  it('win32 cmd shim with a whitespace plugin dir: no options (cmd /c would break the launch), env kept, logged', () => {
    const bus = fakeHandle();
    const spaced = busPaths('C:\\Users\\Jane Doe');
    Object.assign(bus, { paths: spaced });
    const { decorate } = setup({ bus, platform: 'win32', goesThroughCmd: () => true });
    const out = decorate(1, 0, launchOf(['C:\\npm\\claude.cmd', '--continue']));
    expect(out.argv).toEqual(['C:\\npm\\claude.cmd', '--continue']);
    expect(out.env.METAIDE_BUS_TOKEN).toBe('TOKEN-SECRET-1');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('win32 native claude.exe with a whitespace plugin dir is still decorated', () => {
    const bus = fakeHandle();
    const spaced = busPaths('C:\\Users\\Jane Doe');
    Object.assign(bus, { paths: spaced });
    const { decorate } = setup({ bus, platform: 'win32', goesThroughCmd: () => false });
    expect(decorate(1, 0, launchOf(['claude.exe'])).argv).toEqual(['claude.exe', '--plugin-dir', spaced.claudePlugin]);
  });

  it('linux ignores the cmd-shim rule', () => {
    const bus = fakeHandle();
    Object.assign(bus, { paths: busPaths('/home/jane doe') });
    const { decorate } = setup({ bus, goesThroughCmd: () => true });
    expect(decorate(1, 0, launchOf(['claude'])).argv).toHaveLength(3);
  });
});

describe('codex', () => {
  const C = [
    '-c', `mcp_servers.metaide.url="${BASE}/codex"`,
    '-c', 'mcp_servers.metaide.bearer_token_env_var="METAIDE_BUS_TOKEN"',
    '-c', 'mcp_servers.metaide.enabled_tools=["send_chat","set_status","report_issue","read_chat"]',
    '-c', 'mcp_servers.metaide.default_tools_approval_mode="approve"',
  ];

  it.each([['linux'], ['darwin'], ['win32']] as const)('%s: the -c list right after argv[0], user args after', (platform) => {
    const { decorate } = setup({ platform, goesThroughCmd: () => false });
    expect(decorate(1, 0, launchOf(['codex', 'resume', '--last'])).argv).toEqual(['codex', ...C, 'resume', '--last']);
  });

  it('no token in argv', () => {
    const { decorate } = setup();
    expect(decorate(1, 0, launchOf(['codex'])).argv.join(' ')).not.toContain('TOKEN-SECRET');
  });
});

describe('opencode', () => {
  const CFG = paths.opencodeConfig;

  it.each([
    [['opencode'], ['opencode', '--standalone']],
    [['opencode', '--continue'], ['opencode', '--standalone', '--continue']],
    [['opencode', 'run', 'hi'], ['opencode', '--standalone', 'run', 'hi']],
    [['opencode', '.'], ['opencode', '--standalone', '.']],
    [['opencode', '/home/u/proj'], ['opencode', '--standalone', '/home/u/proj']],
    [['opencode', 'models'], ['opencode', 'models']],
    [['opencode', 'service', 'status'], ['opencode', 'service', 'status']],
    [['opencode', 'mcp', 'list'], ['opencode', 'mcp', 'list']],
  ])('%j -> %j with OPENCODE_CONFIG', (argv, expected) => {
    const { decorate } = setup();
    const out = decorate(1, 0, launchOf(argv));
    expect(out.argv).toEqual(expected);
    expect(out.env.OPENCODE_CONFIG).toBe(CFG);
  });

  it('a user OPENCODE_CONFIG in the launch env is left alone and the skip logged', () => {
    const { decorate } = setup();
    const out = decorate(3, 4, launchOf(['opencode'], { OPENCODE_CONFIG: '/home/u/mine.json' }));
    expect(out.argv).toEqual(['opencode']);
    expect(out.env.OPENCODE_CONFIG).toBe('/home/u/mine.json');
    expect(out.env.METAIDE_BUS_TOKEN).toBe('TOKEN-SECRET-1');
    expect(infoSpy).toHaveBeenCalledWith(expect.stringMatching(/\[agent-bus\].*OPENCODE_CONFIG/), { projectId: 3, shellIndex: 4 });
  });

  it('a user OPENCODE_CONFIG inherited from the app process is left alone', () => {
    const { decorate } = setup({ inheritedEnv: () => ({ OPENCODE_CONFIG: '/etc/oc.json' }) });
    const out = decorate(1, 0, launchOf(['opencode']));
    expect(out.argv).toEqual(['opencode']);
    expect(out.env).not.toHaveProperty('OPENCODE_CONFIG');
    expect(infoSpy).toHaveBeenCalled();
  });

  it('defaults the inherited env to process.env', () => {
    vi.stubEnv('OPENCODE_CONFIG', '/from/process.json');
    try {
      const decorate = createBusDecorator({ handle: () => fakeHandle(), shellIntegrationEnabled: () => false, rewriteShell: (l) => l });
      expect(decorate(1, 0, launchOf(['opencode'])).argv).toEqual(['opencode']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('no log when nothing is skipped', () => {
    const { decorate } = setup();
    decorate(1, 0, launchOf(['opencode']));
    expect(infoSpy).not.toHaveBeenCalled();
  });
});

describe('plain shells go to the shell rewriter', () => {
  it('enabled: rewriter gets the env-decorated launch and the context; its result is returned', () => {
    const { decorate, rewriteShell } = setup();
    const out = decorate(1, 0, launchOf(['/bin/zsh', '-l']));
    expect(rewriteShell).toHaveBeenCalledTimes(1);
    const [given, ctx] = rewriteShell.mock.calls[0]!;
    expect(given.env.METAIDE_BUS_TOKEN).toBe('TOKEN-SECRET-1');
    expect(ctx).toEqual({ paths, baseUrl: BASE, platform: 'linux', enabled: true });
    expect(out.argv).toEqual(['/bin/zsh', '-l', '--rewritten']);
  });

  it('disabled: not rewritten, env still added', () => {
    const { decorate, rewriteShell } = setup({ shellIntegrationEnabled: () => false });
    const out = decorate(1, 0, launchOf(['/bin/zsh', '-l']));
    expect(rewriteShell).not.toHaveBeenCalled();
    expect(out.argv).toEqual(['/bin/zsh', '-l']);
    expect(out.env.METAIDE_BUS_URL).toBe(BASE);
  });

  it.each([[['claude']], [['codex']], [['opencode']]])('agent argv %j is never sent to the rewriter', (argv) => {
    const { decorate, rewriteShell } = setup();
    decorate(1, 0, launchOf(argv));
    expect(rewriteShell).not.toHaveBeenCalled();
  });
});

describe('performance', () => {
  it('100 decorations take under 5 ms', () => {
    const { decorate } = setup({ rewriteShell: (l) => l });
    const argvs = [['claude', '--continue'], ['codex'], ['opencode', 'run', 'x'], ['/bin/zsh', '-l']];
    for (let i = 0; i < 200; i += 1) decorate(1, i % 8, launchOf(argvs[i % 4]!));
    let best = Infinity;
    for (let round = 0; round < 5; round += 1) {
      const start = performance.now();
      for (let i = 0; i < 100; i += 1) decorate(1, i % 8, launchOf(argvs[i % 4]!));
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(5);
  });
});
