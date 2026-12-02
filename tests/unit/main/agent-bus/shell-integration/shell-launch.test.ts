import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busPaths, type ShellRewriteContext } from '@main/agent-bus/contract';
import type { ResolvedLaunch } from '@main/domain/launch';
import { rewriteShellLaunch } from '@main/agent-bus/shell-integration/shell-launch';
import { ZDOTDIR_UNSET } from '@main/agent-bus/shell-integration/zsh';
import { BASH_LOGIN_ENV, BASH_POSIX_LOGIN, BASH_USER_BASHOPTS, BASH_USER_ENV } from '@main/agent-bus/shell-integration/bash';

const paths = busPaths('/home/u s');
const ctx = (over: Partial<ShellRewriteContext> = {}): ShellRewriteContext => ({
  paths, baseUrl: 'http://127.0.0.1:4242/mcp', platform: 'linux', enabled: true, ...over,
});
const launch = (argv: string[], env: Record<string, string> = { KEEP: '1' }): ResolvedLaunch => ({
  argv, env, cwd: '/proj', variant: 'first',
});

beforeEach(() => {
  vi.stubEnv('ZDOTDIR', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('rewriteShellLaunch — zsh', () => {
  it.each([[['/bin/zsh', '-l']], [['/usr/bin/zsh']], [['zsh', '-l']]])('points ZDOTDIR at the metaIDE files and keeps argv %j', (argv) => {
    const input = launch(argv);
    const out = rewriteShellLaunch(input, ctx());
    expect(out.argv).toEqual(argv);
    expect(out.env).toEqual({ KEEP: '1', ZDOTDIR: paths.zshDir, METAIDE_USER_ZDOTDIR: ZDOTDIR_UNSET });
    expect(out.cwd).toBe('/proj');
    expect(out.variant).toBe('first');
  });

  it('works on macOS too', () => {
    expect(rewriteShellLaunch(launch(['/bin/zsh', '-l']), ctx({ platform: 'darwin' })).env.ZDOTDIR).toBe(paths.zshDir);
  });

  it('preserves an inherited ZDOTDIR', () => {
    vi.stubEnv('ZDOTDIR', '/home/u s/.config/zsh');
    const out = rewriteShellLaunch(launch(['/bin/zsh', '-l']), ctx());
    expect(out.env.METAIDE_USER_ZDOTDIR).toBe('/home/u s/.config/zsh');
    expect(out.env.ZDOTDIR).toBe(paths.zshDir);
  });

  it('preserves an empty inherited ZDOTDIR as empty, not as unset', () => {
    vi.stubEnv('ZDOTDIR', '');
    expect(rewriteShellLaunch(launch(['/bin/zsh', '-l']), ctx()).env.METAIDE_USER_ZDOTDIR).toBe('');
  });

  it('prefers a ZDOTDIR from the launch env over the inherited one', () => {
    vi.stubEnv('ZDOTDIR', '/inherited');
    const out = rewriteShellLaunch(launch(['/bin/zsh', '-l'], { ZDOTDIR: '/project' }), ctx());
    expect(out.env.METAIDE_USER_ZDOTDIR).toBe('/project');
  });

  it('treats our own directory as no user ZDOTDIR', () => {
    vi.stubEnv('ZDOTDIR', paths.zshDir);
    expect(rewriteShellLaunch(launch(['/bin/zsh', '-l']), ctx()).env.METAIDE_USER_ZDOTDIR).toBe(ZDOTDIR_UNSET);
  });

  it('does not mutate the input launch', () => {
    const input = launch(['/bin/zsh', '-l']);
    rewriteShellLaunch(input, ctx());
    expect(input).toEqual(launch(['/bin/zsh', '-l']));
  });

  it('uses a marker no real directory can equal', () => {
    expect(ZDOTDIR_UNSET).not.toMatch(/^\//);
    expect(ZDOTDIR_UNSET.length).toBeGreaterThan(0);
  });
});

describe('rewriteShellLaunch — bash', () => {
  beforeEach(() => {
    vi.stubEnv('ENV', undefined);
    vi.stubEnv('BASHOPTS', undefined);
  });

  it('a login bash starts in posix mode with ENV pointing at the init file, so bash skips its system bashrc', () => {
    const out = rewriteShellLaunch(launch(['/bin/bash', '-l']), ctx());
    expect(out.argv).toEqual(['/bin/bash', '--posix']);
    expect(out.env).toEqual({ KEEP: '1', [BASH_LOGIN_ENV]: BASH_POSIX_LOGIN, ENV: paths.bashInit });
  });

  it('keeps an inherited ENV for the init file to put back', () => {
    vi.stubEnv('ENV', '/home/u s/.shrc');
    const out = rewriteShellLaunch(launch(['/bin/bash', '-l']), ctx());
    expect(out.env.ENV).toBe(paths.bashInit);
    expect(out.env[BASH_USER_ENV]).toBe('/home/u s/.shrc');
  });

  it('prefers an ENV from the launch env, and keeps an empty one as empty', () => {
    vi.stubEnv('ENV', '/inherited');
    expect(rewriteShellLaunch(launch(['/bin/bash', '-l'], { ENV: '/project' }), ctx()).env[BASH_USER_ENV]).toBe('/project');
    expect(rewriteShellLaunch(launch(['/bin/bash', '-l'], { ENV: '' }), ctx()).env[BASH_USER_ENV]).toBe('');
  });

  it('sets no user-ENV marker when there was no ENV', () => {
    expect(rewriteShellLaunch(launch(['/bin/bash', '-l']), ctx()).env).not.toHaveProperty(BASH_USER_ENV);
  });

  it('passes the user BASHOPTS (launch env first, then inherited) to the init file', () => {
    vi.stubEnv('BASHOPTS', 'extglob:inherit_errexit');
    expect(rewriteShellLaunch(launch(['/bin/bash', '-l']), ctx()).env[BASH_USER_BASHOPTS]).toBe('extglob:inherit_errexit');
    expect(rewriteShellLaunch(launch(['/bin/bash', '-l'], { BASHOPTS: 'globstar' }), ctx()).env[BASH_USER_BASHOPTS]).toBe('globstar');
  });

  it('sets no BASHOPTS marker without a user BASHOPTS, nor on the --init-file routes', () => {
    vi.stubEnv('BASHOPTS', undefined);
    expect(rewriteShellLaunch(launch(['/bin/bash', '-l']), ctx()).env).not.toHaveProperty(BASH_USER_BASHOPTS);
    vi.stubEnv('BASHOPTS', 'inherit_errexit');
    expect(rewriteShellLaunch(launch(['/bin/bash']), ctx()).env).not.toHaveProperty(BASH_USER_BASHOPTS);
  });

  it.each([
    ['a hyphenated name', 'BASH_FUNC_my-fn%%'],
    ['a dotted name', 'BASH_FUNC_a.b%%'],
    ['a name starting with a digit', 'BASH_FUNC_1x%%'],
    ['a special builtin', 'BASH_FUNC_eval%%'],
    ['another special builtin', 'BASH_FUNC_source%%'],
  ])('falls back to --init-file when the env exports a function posix mode cannot import (%s)', (_label, key) => {
    const out = rewriteShellLaunch(launch(['/bin/bash', '-l'], { KEEP: '1', [key]: '() { :; }' }), ctx());
    expect(out.argv).toEqual(['/bin/bash', '--init-file', paths.bashInit]);
    expect(out.env).toEqual({ KEEP: '1', [key]: '() { :; }', [BASH_LOGIN_ENV]: '1' });
  });

  it('also falls back for such a function in the inherited env', () => {
    vi.stubEnv('BASH_FUNC_my-fn%%', '() { :; }');
    expect(rewriteShellLaunch(launch(['/bin/bash', '-l']), ctx()).argv).toEqual(['/bin/bash', '--init-file', paths.bashInit]);
  });

  it('stays in posix mode for exported functions posix mode can import', () => {
    const env = { KEEP: '1', 'BASH_FUNC_ok_fn9%%': '() { :; }', 'BASH_FUNC_cd%%': '() { :; }', BASH_FUNC_X: 'not a function' };
    expect(rewriteShellLaunch(launch(['/bin/bash', '-l'], env), ctx()).argv).toEqual(['/bin/bash', '--posix']);
  });

  it.each(['/home/a$b', '/home/a`b', '/home/a\\b'])('falls back to --init-file when the init path (%s) would be expanded as ENV', (home) => {
    const odd = busPaths(home);
    const out = rewriteShellLaunch(launch(['/bin/bash', '-l']), ctx({ paths: odd }));
    expect(out.argv).toEqual(['/bin/bash', '--init-file', odd.bashInit]);
  });

  it('a non-login bash gets --init-file without the login flag', () => {
    const out = rewriteShellLaunch(launch(['/usr/local/bin/bash']), ctx({ platform: 'darwin' }));
    expect(out.argv).toEqual(['/usr/local/bin/bash', '--init-file', paths.bashInit]);
    expect(out.env).toEqual({ KEEP: '1' });
  });

  it('does not set any ZDOTDIR for bash', () => {
    const out = rewriteShellLaunch(launch(['/bin/bash', '-l']), ctx());
    expect(out.env.ZDOTDIR).toBeUndefined();
    expect(out.env.METAIDE_USER_ZDOTDIR).toBeUndefined();
  });
});

describe('rewriteShellLaunch — pass-through', () => {
  it.each([
    ['setting off', ['/bin/zsh', '-l'], { enabled: false }],
    ['setting off (bash)', ['/bin/bash', '-l'], { enabled: false }],
    ['Windows', ['/bin/bash', '-l'], { platform: 'win32' as const }],
    ['Windows zsh', ['zsh'], { platform: 'win32' as const }],
    ['bus down', ['/bin/zsh', '-l'], { baseUrl: '' }],
  ])('%s', (_label, argv, over) => {
    const input = launch(argv);
    expect(rewriteShellLaunch(input, ctx(over))).toBe(input);
  });

  it.each([
    [['/usr/bin/fish', '-l']],
    [['/bin/sh', '-l']],
    [['/bin/sh']],
    [['powershell.exe', '-NoLogo']],
    [['pwsh', '-l']],
    [['claude']],
    [['codex', '-l']],
    [['/bin/zsh', '-l', '-c', 'echo hi']],
    [['/bin/zsh', '-i']],
    [['/bin/bash', '--norc']],
    [['/bin/bash', '-l', '-l']],
    [['/bin/zsh', '-']],
    [['/opt/zsh-5.9/bin/zshx', '-l']],
    [['/opt/bash/bin/notbash']],
    [['-l']],
    [[]],
  ])('argv %j', (argv) => {
    const input = launch(argv);
    expect(rewriteShellLaunch(input, ctx())).toBe(input);
  });
});
