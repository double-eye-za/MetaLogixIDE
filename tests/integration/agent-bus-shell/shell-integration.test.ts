/**
 * Runs the real zsh and bash from PATH against fixture HOME directories in os.tmpdir(), once as metaIDE
 * would start them (rewritten launch plus the generated startup files) and once as a plain login
 * interactive shell, and compares what the user would see. Also checks the three agent functions
 * against fake `claude`/`codex`/`opencode` binaries, the skip file, and the start-up overhead.
 * Never reads or writes the real home directory.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { busPaths, CODEX_BUS_ARGS, CLAUDE_BUS_ARGS, type BusPaths } from '@main/agent-bus/contract';
import { rewriteShellLaunch } from '@main/agent-bus/shell-integration/shell-launch';
import { shellIntegrationFiles } from '@main/agent-bus/shell-integration/files';
import { opencodeArgv } from '@main/agent-bus/integrations/opencode-config';

const BUS_URL = 'http://127.0.0.1:4242/mcp';
const OURS = ['claude', 'codex', 'opencode'];

function findShell(name: string): string | null {
  const r = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
  const p = r.stdout.trim();
  return r.status === 0 && p.startsWith('/') ? p : null;
}
const ZSH = findShell('zsh');
const BASH = findShell('bash');

let scratch = '';
beforeAll(() => { scratch = mkdtempSync(join(tmpdir(), 'metaide-a4-')); });
afterAll(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

interface Fixture { home: string; bin: string; paths: BusPaths; skipFile: string }

let fixtureCount = 0;
/** A fresh HOME (optionally with a space in it) holding `files` (paths relative to HOME), plus fake agent binaries. */
function fixture(files: Record<string, string>, opts: { space?: boolean } = {}): Fixture {
  fixtureCount += 1;
  const home = join(scratch, `${opts.space ? 'home dir' : 'home'}-${fixtureCount}`);
  mkdirSync(home, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(home, rel)), { recursive: true });
    writeFileSync(join(home, rel), content);
  }
  const bin = join(home, 'fake-bin');
  mkdirSync(bin);
  for (const name of OURS) {
    writeFileSync(join(bin, name),
      `#!/bin/sh\nprintf 'CALL ${name}\\n'\nfor a in "$@"; do printf 'ARG[%s]\\n' "$a"; done\nprintf 'CFG[%s]\\n' "\${OPENCODE_CONFIG-<unset>}"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const paths = busPaths(home);
  for (const f of shellIntegrationFiles(paths)) {
    mkdirSync(dirname(f.path), { recursive: true, mode: 0o700 });
    writeFileSync(f.path, f.content, { mode: f.mode });
  }
  mkdirSync(paths.runDir, { recursive: true });
  return { home, bin, paths, skipFile: join(paths.runDir, 'shell-x.skip') };
}

function baseEnv(fx: Fixture, extra: Record<string, string> = {}): Record<string, string> {
  return { HOME: fx.home, USER: 'tester', LOGNAME: 'tester', TERM: 'dumb', LANG: 'C.UTF-8', PATH: `${fx.bin}:/usr/local/bin:/usr/bin:/bin`, ...extra };
}

function busEnv(fx: Fixture, token = true): Record<string, string> {
  return {
    METAIDE_BUS_URL: BUS_URL,
    ...(token ? { METAIDE_BUS_TOKEN: 'tok-123' } : {}),
    METAIDE_BUS_ROOT: fx.paths.root,
    METAIDE_BUS_SKIP_FILE: fx.skipFile,
  };
}

interface Run { stdout: string; stderr: string; status: number | null; ms: number }

function run(argv: string[], env: Record<string, string>, cwd: string): Run {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(argv[0] as string, argv.slice(1), { env, cwd, encoding: 'utf8', input: '', timeout: 5000 });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { stdout: r.stdout, stderr: r.stderr, status: r.status, ms };
}

/** The shell metaIDE would start for the plain-shell argv `[shell, -l]` (or `[shell]`), running `script`. */
function integrated(shell: string, fx: Fixture, script: string, opts: { login?: boolean; env?: Record<string, string>; token?: boolean } = {}): Run {
  const env = { ...baseEnv(fx, opts.env), ...busEnv(fx, opts.token ?? true) };
  const argv = opts.login === false ? [shell] : [shell, '-l'];
  const input = { argv, env, cwd: fx.home, variant: 'first' as const };
  const launch = rewriteShellLaunch(input, { paths: fx.paths, baseUrl: BUS_URL, platform: 'linux', enabled: true });
  expect(launch).not.toBe(input);
  return run([...launch.argv, '-i', '-c', script], launch.env, fx.home);
}

/** The same shell started the normal way, without the integration. */
function plain(shell: string, fx: Fixture, script: string, opts: { login?: boolean; env?: Record<string, string> } = {}): Run {
  const argv = opts.login === false ? [shell, '-i', '-c', script] : [shell, '-l', '-i', '-c', script];
  return run(argv, { ...baseEnv(fx, opts.env), ...busEnv(fx) }, fx.home);
}

const ZSH_DUMP = [
  'print -r -- "status=$?"',
  'print -r -- "ZDOTDIR=${ZDOTDIR-<unset>}"',
  'print -r -- "PS1=$PS1"', 'print -r -- "PROMPT=$PROMPT"', 'print -r -- "RPROMPT=${RPROMPT-}"', 'print -r -- "PATH=$PATH"',
  'print -r -- "--env"', 'env | LC_ALL=C sort',
  'print -r -- "--alias"', 'alias -L',
  'print -r -- "--functions"', 'print -rl -- ${(ok)functions}',
  'print -r -- "--setopt"', 'setopt',
].join('; ');

const BASH_DUMP = [
  'echo "status=$?"',
  'echo "PS1=$PS1"', 'echo "PATH=$PATH"', 'declare -p PROMPT_COMMAND 2>/dev/null || echo "PROMPT_COMMAND unset"',
  'echo "HISTFILE=${HISTFILE-<unset>} MAILCHECK=${MAILCHECK-<unset>} ENV=${ENV-<unset>}"',
  'echo --complete', 'complete -p | LC_ALL=C sort',
  'echo --env', 'env | LC_ALL=C sort',
  'echo --alias', 'alias',
  'echo --functions', 'declare -F',
  'echo --shopt', 'shopt -p',
  'echo --set', 'set -o',
].join('; ');

/** Dump lines minus the documented differences: `METAIDE_*` env and our three functions (unless the user had them). */
function normalise(out: string, dropOurFunctions: string[]): string[] {
  let section = '';
  return out.split('\n').filter((line) => {
    if (line.startsWith('--')) section = line;
    if (section === '--env' && /^METAIDE_/.test(line)) return false;
    if (section === '--functions' && dropOurFunctions.some((n) => line === n || line === `declare -f ${n}`)) return false;
    if (section === '--functions' && line === '') return false;
    if (section === '--shopt' && line.endsWith(' login_shell')) return false;
    return true;
  }).map((line) => (line.startsWith('BASHOPTS=') ? line.replace(/:login_shell(?=:|$)|(?<==)login_shell:?/, '') : line));
}

function oursDefined(fnList: string[]): string[] {
  return OURS.filter((n) => !fnList.includes(n));
}

interface CompareOpts { login?: boolean; env?: Record<string, string>; userFunctions?: string[]; alsoDrop?: string[] }

function compare(shell: string, fx: Fixture, dump: string, opts: CompareOpts = {}): { a: Run; b: Run } {
  const a = plain(shell, fx, dump, opts);
  const b = integrated(shell, fx, dump, opts);
  expect(b.status).toBe(a.status);
  const drop = oursDefined(opts.userFunctions ?? []);
  const known = opts.alsoDrop ?? [];
  expect(normalise(b.stdout, drop)).toEqual(normalise(a.stdout, known));
  return { a, b };
}

const zshEcho = (tag: string): string => `print -r -- "rc:${tag} zdotdir=\${ZDOTDIR-<unset>}"\n`;

describe.skipIf(ZSH === null)(`zsh parity (${ZSH ?? 'zsh not on PATH: skipped'})`, () => {
  const zsh = ZSH as string;

  it('no user startup files: identical except that zsh-newuser-install is not offered', () => {
    const { a } = compare(zsh, fixture({}), ZSH_DUMP, { alsoDrop: ['zsh-newuser-install', 'clear'] });
    expect(a.stdout).toContain('zsh-newuser-install\n');
  });

  it('every startup file, each once and in order, seeing an unset ZDOTDIR', () => {
    const fx = fixture({ '.zshenv': zshEcho('zshenv'), '.zprofile': zshEcho('zprofile'), '.zshrc': zshEcho('zshrc'), '.zlogin': zshEcho('zlogin') });
    const { b } = compare(zsh, fx, ZSH_DUMP);
    expect(b.stdout).toContain('rc:zshenv zdotdir=<unset>\nrc:zprofile zdotdir=<unset>\nrc:zshrc zdotdir=<unset>\nrc:zlogin zdotdir=<unset>\n');
    expect(b.stdout).toContain('ZDOTDIR=<unset>\n');
  });

  it('a non-login shell reads .zshenv and .zshrc only, and still gets the functions', () => {
    const fx = fixture({ '.zshenv': zshEcho('zshenv'), '.zprofile': zshEcho('zprofile'), '.zshrc': zshEcho('zshrc'), '.zlogin': zshEcho('zlogin') });
    const { b } = compare(zsh, fx, ZSH_DUMP, { login: false });
    expect(b.stdout).not.toMatch(/rc:zprofile|rc:zlogin/);
    expect(integrated(zsh, fx, 'whence -w claude codex opencode', { login: false }).stdout.split('rc:zshrc zdotdir=<unset>\n')[1])
      .toBe('claude: function\ncodex: function\nopencode: function\n');
  });

  it('PATH prepends, a custom prompt, options and aliases (HOME with a space)', () => {
    const fx = fixture({
      '.zprofile': 'export PATH="$HOME/my bin:$PATH"\n',
      '.zshrc': [
        'setopt prompt_subst autocd extendedglob nounset',
        "PROMPT='%F{red}%n%f %~ %# '", "RPROMPT='[%?]'",
        "alias ll='ls -l'", "alias -g G='| grep'", 'path=("$HOME/zsh path" $path)', 'mkfn() { :; }', '',
      ].join('\n'),
    }, { space: true });
    const { b } = compare(zsh, fx, ZSH_DUMP);
    expect(b.stdout).toContain(`PATH=${fx.home}/zsh path:${fx.home}/my bin:`);
  });

  it('a user ZDOTDIR (with a space) is used for the user files and seen by them', () => {
    const zd = 'my zsh';
    const fx = fixture({ [`${zd}/.zshenv`]: zshEcho('zshenv'), [`${zd}/.zshrc`]: zshEcho('zshrc'), '.zshrc': zshEcho('WRONG-home') });
    const userZd = join(fx.home, zd);
    const { b } = compare(zsh, fx, ZSH_DUMP, { env: { ZDOTDIR: userZd } });
    expect(b.stdout).toContain(`rc:zshenv zdotdir=${userZd}\nrc:zshrc zdotdir=${userZd}\n`);
    expect(b.stdout).not.toContain('WRONG-home');
    expect(b.stdout).toContain(`ZDOTDIR=${userZd}\n`);
  });

  it('a .zshenv that moves ZDOTDIR (XDG style) is followed for the later files', () => {
    const fx = fixture({
      '.zshenv': 'ZDOTDIR="$HOME/.config/zsh"\n',
      '.config/zsh/.zprofile': zshEcho('zprofile'), '.config/zsh/.zshrc': zshEcho('zshrc'), '.config/zsh/.zlogin': zshEcho('zlogin'),
      '.zshrc': zshEcho('WRONG-home'),
    });
    const xdg = join(fx.home, '.config/zsh');
    const { b } = compare(zsh, fx, ZSH_DUMP);
    expect(b.stdout).toContain(`rc:zprofile zdotdir=${xdg}\nrc:zshrc zdotdir=${xdg}\nrc:zlogin zdotdir=${xdg}\n`);
    expect(b.stdout).not.toContain('WRONG-home');
  });

  it('a .zshrc that changes ZDOTDIR keeps that value in the final shell', () => {
    const fx = fixture({ '.zshrc': 'export ZDOTDIR="$HOME/elsewhere"\n' });
    const { b } = compare(zsh, fx, ZSH_DUMP);
    expect(b.stdout).toContain(`ZDOTDIR=${fx.home}/elsewhere\n`);
  });

  it.each([['false', 1], ['(exit 3)', 3], ['return 4', 4]])('the exit status of a .zshrc ending in %s reaches the first prompt', (last, code) => {
    const fx = fixture({ '.zshrc': `alias x=y\n${last}\n` });
    const { a, b } = compare(zsh, fx, ZSH_DUMP);
    expect(a.stdout).toContain(`status=${code}\n`);
    expect(b.stdout).toContain(`status=${code}\n`);
  });

  it('options that make our files fragile (nounset, noclobber, ksharrays, shwordsplit) are harmless', () => {
    const fx = fixture({ '.zshenv': 'setopt nounset noclobber ksharrays shwordsplit\n', '.zshrc': zshEcho('zshrc') });
    const a = plain(zsh, fx, 'print -r -- "status=$?"');
    const b = integrated(zsh, fx, 'print -r -- "status=$?"');
    expect(b.stdout).toBe(a.stdout);
    expect(b.stderr).toBe(a.stderr);
    const call = integrated(zsh, fx, 'touch "$METAIDE_BUS_SKIP_FILE"; claude x; opencode; codex y');
    expect(call.stderr).toBe(a.stderr);
    expect(call.stdout).toContain(`CALL claude\nARG[--plugin-dir]\nARG[${fx.paths.claudePlugin}]\nARG[x]\n`);
    expect(call.stdout).toContain('CALL opencode\nARG[--standalone]\n');
    expect(call.stdout).toContain(`ARG[mcp_servers.metaide.url="${BUS_URL}/codex"]\n`);
  });

  it('noclobber does not stop the skip file from being created or appended', () => {
    const fx = fixture({ '.zshrc': "setopt noclobber\nalias claude=x\ncodex() { :; }\n" });
    integrated(zsh, fx, 'true');
    expect(readFileSync(fx.skipFile, 'utf8')).toBe('claude\talias\ncodex\tfunction\n');
  });

  it('a .zshenv that turns off RCS still ends with the user ZDOTDIR and the functions', () => {
    const fx = fixture({ '.zshenv': 'unsetopt rcs\n', '.zshrc': zshEcho('never') });
    const { b } = compare(zsh, fx, ZSH_DUMP);
    expect(b.stdout).not.toContain('rc:never');
    expect(b.stdout).toContain('ZDOTDIR=<unset>\n');
    expect(integrated(zsh, fx, 'whence -w claude codex opencode').stdout).toBe('claude: function\ncodex: function\nopencode: function\n');
  });

  it('an alias defined as late as .zlogin is still respected', () => {
    const fx = fixture({ '.zshrc': zshEcho('zshrc'), '.zlogin': "alias claude='claude --late'\n" });
    compare(zsh, fx, ZSH_DUMP, { userFunctions: [] });
    expect(readFileSync(fx.skipFile, 'utf8')).toBe('claude\talias\n');
  });
});

describe.skipIf(BASH === null)(`bash parity (${BASH ?? 'bash not on PATH: skipped'})`, () => {
  const bash = BASH as string;
  const echo = (tag: string): string => `echo "rc:${tag}"\n`;

  it('no user startup files', () => {
    compare(bash, fixture({}), BASH_DUMP);
  });

  it('.bash_profile wins over .bash_login and .profile', () => {
    const fx = fixture({ '.bash_profile': echo('bash_profile'), '.bash_login': echo('bash_login'), '.profile': echo('profile'), '.bashrc': echo('bashrc') });
    const { b } = compare(bash, fx, BASH_DUMP);
    expect(b.stdout).toContain('rc:bash_profile\n');
    expect(b.stdout).not.toMatch(/rc:bash_login|rc:profile|rc:bashrc/);
  });

  it('.bash_login wins over .profile', () => {
    const { b } = compare(bash, fixture({ '.bash_login': echo('bash_login'), '.profile': echo('profile') }), BASH_DUMP);
    expect(b.stdout).toContain('rc:bash_login\n');
    expect(b.stdout).not.toContain('rc:profile');
  });

  it('.profile alone is read by a login shell', () => {
    const { b } = compare(bash, fixture({ '.profile': echo('profile') }), BASH_DUMP);
    expect(b.stdout).toContain('rc:profile\n');
  });

  it('a non-login shell reads .bashrc only', () => {
    const fx = fixture({ '.bash_profile': echo('bash_profile'), '.bashrc': echo('bashrc') });
    const { b } = compare(bash, fx, BASH_DUMP, { login: false });
    expect(b.stdout).toContain('rc:bashrc\n');
    expect(b.stdout).not.toContain('rc:bash_profile');
  });

  it('PATH prepends, a custom prompt, options and aliases (HOME with a space)', () => {
    const fx = fixture({
      '.bash_profile': 'export PATH="$HOME/my bin:$PATH"\n[ -r ~/.bashrc ] && . ~/.bashrc\n',
      '.bashrc': ["PS1='\\u@\\h \\w \\$ '", 'shopt -s globstar', 'set -o vi', "alias ll='ls -l'", 'myfn() { :; }', 'HISTSIZE=42', ''].join('\n'),
    }, { space: true });
    const { b } = compare(bash, fx, BASH_DUMP);
    expect(b.stdout).toContain(`PATH=${fx.home}/my bin:`);
  });

  it.each([['false', 1], ['(exit 3)', 3]])('the exit status of a .bash_profile ending in %s reaches the first prompt', (last, code) => {
    const fx = fixture({ '.bash_profile': `alias x=y\n${last}\n` });
    const { a, b } = compare(bash, fx, BASH_DUMP);
    expect(a.stdout).toContain(`status=${code}\n`);
    expect(b.stdout).toContain(`status=${code}\n`);
  });

  /** The startup files bash ran, in order (consecutive repeats collapsed), without our own init file. */
  const sourcedFiles = (r: Run, fx: Fixture): string[] => [...r.stderr.matchAll(/^\++<([^>]*)>/gm)]
    .map((m) => m[1] as string)
    .filter((f) => f !== '' && !f.startsWith(fx.paths.root))
    .filter((f, i, all) => f !== all[i - 1]);
  const traced = { PS4: '+<${BASH_SOURCE-}> ' };

  it.each([true, false])('B3: runs the system and user startup files in the same order as plain bash (login %s)', (login) => {
    const fx = fixture({ '.bash_profile': '[ -r ~/.bashrc ] && . ~/.bashrc\n', '.bashrc': echo('bashrc') });
    const env = { ...baseEnv(fx, { TERM: 'xterm-256color', ...traced }), ...busEnv(fx) };
    const a = run(login ? [bash, '-l', '-i', '-x', '-c', 'true'] : [bash, '-i', '-x', '-c', 'true'], env, fx.home);
    const launch = rewriteShellLaunch({ argv: login ? [bash, '-l'] : [bash], env, cwd: fx.home, variant: 'first' },
      { paths: fx.paths, baseUrl: BUS_URL, platform: 'linux', enabled: true });
    const b = run([...launch.argv, '-i', '-x', '-c', 'true'], launch.env, fx.home);
    expect(sourcedFiles(a, fx)).toContain(join(fx.home, '.bashrc'));
    expect(sourcedFiles(b, fx)).toEqual(sourcedFiles(a, fx));
  });

  it('B3: an rc that assigns PROMPT_COMMAND as a plain value ends with the same PROMPT_COMMAND, completions and env', () => {
    const fx = fixture({
      '.bash_profile': '[ -r ~/.bashrc ] && . ~/.bashrc\n',
      '.bashrc': ['PROMPT_COMMAND="e2e_pc"', 'e2e_pc() { :; }', 'set -o noclobber', 'export E2E_BASHRC=1', ''].join('\n'),
    });
    const { b } = compare(bash, fx, BASH_DUMP, { env: { TERM: 'xterm-256color' } });
    expect(b.stdout).toMatch(/^declare -a PROMPT_COMMAND=\(\[0\]="e2e_pc"/m);
    expect(b.stdout).toContain(`HISTFILE=${fx.home}/.bash_history MAILCHECK=60 ENV=<unset>\n`);
  });

  it('a user ENV, HISTFILE and MAILCHECK from the environment are kept', () => {
    const fx = fixture({ '.bash_profile': echo('bash_profile') });
    const env = { ENV: `${fx.home}/.shrc`, HISTFILE: `${fx.home}/hist`, MAILCHECK: '7' };
    const { b } = compare(bash, fx, BASH_DUMP, { env });
    expect(b.stdout).toContain(`HISTFILE=${fx.home}/hist MAILCHECK=7 ENV=${fx.home}/.shrc\n`);
  });

  it.each(['inherit_errexit', 'extglob:inherit_errexit'])('an inherit_errexit exported through BASHOPTS=%s stays on', (opts) => {
    const fx = fixture({ '.bash_profile': echo('bash_profile') });
    const { a, b } = compare(bash, fx, BASH_DUMP, { env: { BASHOPTS: opts } });
    expect(a.stdout).toContain('shopt -s inherit_errexit\n');
    expect(b.stdout).toContain('shopt -s inherit_errexit\n');
    expect(b.stdout).not.toContain('METAIDE_BASH_USER_BASHOPTS');
  });

  it('an exported function posix mode cannot import is still imported (falls back to --init-file)', () => {
    const fx = fixture({ '.bash_profile': echo('bash_profile') });
    const env = { 'BASH_FUNC_my-fn%%': '() {  echo mine\n}', 'BASH_FUNC_ok_fn%%': '() {  echo ok\n}' };
    const { a, b } = compare(bash, fx, `${BASH_DUMP}; my-fn; ok_fn`, { env });
    expect(a.stdout).toContain('mine\nok\n');
    expect(b.stderr).not.toContain('error importing');
  });
});

describe.each([['zsh', ZSH], ['bash', BASH]] as const)('%s agent functions', (label, shellPath) => {
  const shell = shellPath as string;
  const userRc = label === 'zsh' ? '.zshrc' : '.bash_profile';
  const args = (out: string, name: string): string[] => {
    const block = out.split(`CALL ${name}\n`)[1]?.split('CALL ')[0] ?? '';
    return [...block.matchAll(/^ARG\[([\s\S]*?)\]$/gm)].map((m) => m[1] as string);
  };
  const cfgOf = (out: string, name: string): string => /CFG\[(.*)\]/.exec(out.split(`CALL ${name}\n`)[1] ?? '')?.[1] ?? 'missing';

  it.skipIf(shellPath === null)('claude and codex get the contract options, before the user arguments', () => {
    const fx = fixture({}, { space: true });
    const out = integrated(shell, fx, 'claude a "b c"; codex exec "x y"').stdout;
    expect(args(out, 'claude')).toEqual([...CLAUDE_BUS_ARGS(fx.paths.claudePlugin), 'a', 'b c']);
    expect(args(out, 'codex')).toEqual([...CODEX_BUS_ARGS(BUS_URL), 'exec', 'x y']);
  });

  it.skipIf(shellPath === null)('opencode gets OPENCODE_CONFIG for that command only, and --standalone per the argv rule', () => {
    const fx = fixture({});
    const script = (a: string): string => `opencode ${a}; echo "after[\${OPENCODE_CONFIG-<unset>}]"`;
    const cases: Array<[string, string[], string[]]> = [
      ['', [], ['--standalone']],
      ['run hi', ['run', 'hi'], ['--standalone', 'run', 'hi']],
      ['--model x', ['--model', 'x'], ['--standalone', '--model', 'x']],
      ['.', ['.'], ['--standalone', '.']],
      ['"$HOME/my proj" --continue', [`${fx.home}/my proj`, '--continue'], ['--standalone', `${fx.home}/my proj`, '--continue']],
      ['myproj', ['myproj'], ['--standalone', 'myproj']],
      ['service status', ['service', 'status'], ['service', 'status']],
      ['mcp list', ['mcp', 'list'], ['mcp', 'list']],
      ['models', ['models'], ['models']],
      ['--standalone run x', ['--standalone', 'run', 'x'], ['--standalone', 'run', 'x']],
      ['run x --standalone', ['run', 'x', '--standalone'], ['run', 'x', '--standalone']],
      ['""', [''], ['--standalone', '']],
      ['--server http://h:1 run x', ['--server', 'http://h:1', 'run', 'x'], ['--server', 'http://h:1', 'run', 'x']],
      ['--server=http://h:1', ['--server=http://h:1'], ['--server=http://h:1']],
      ['. --server u', ['.', '--server', 'u'], ['.', '--server', 'u']],
      ['--servers', ['--servers'], ['--standalone', '--servers']],
    ];
    for (const [line, typed, expected] of cases) {
      const out = integrated(shell, fx, script(line)).stdout;
      expect(args(out, 'opencode'), line).toEqual(expected);
      expect(opencodeArgv(['opencode', ...typed]).slice(1), `launch setting agrees on: ${line}`).toEqual(expected);
      expect(cfgOf(out, 'opencode')).toBe(fx.paths.opencodeConfig);
      expect(out).toContain('after[<unset>]');
    }
  });

  it.skipIf(shellPath === null)('a user OPENCODE_CONFIG is left alone and recorded as an override', () => {
    const fx = fixture({});
    const out = integrated(shell, fx, 'opencode run x', { env: { OPENCODE_CONFIG: '/mine.json' } }).stdout;
    expect(args(out, 'opencode')).toEqual(['run', 'x']);
    expect(cfgOf(out, 'opencode')).toBe('/mine.json');
    expect(readFileSync(fx.skipFile, 'utf8')).toBe('opencode\toverride\n');
  });

  it.skipIf(shellPath === null)('without a token every argument passes through unchanged', () => {
    const fx = fixture({});
    const out = integrated(shell, fx, 'claude a "b c"; codex exec; opencode run x', { token: false }).stdout;
    expect(args(out, 'claude')).toEqual(['a', 'b c']);
    expect(args(out, 'codex')).toEqual(['exec']);
    expect(args(out, 'opencode')).toEqual(['run', 'x']);
    expect(cfgOf(out, 'opencode')).toBe('<unset>');
  });

  it.skipIf(shellPath === null)('S4: a user claude alias and codex function are kept and recorded; opencode is still ours', () => {
    const fx = fixture({ [userRc]: "alias claude='claude --foo'\ncodex() { command codex --mine \"$@\"; }\n" });
    const dump = label === 'zsh' ? ZSH_DUMP : BASH_DUMP;
    compare(shell, fx, dump, { userFunctions: ['codex'] });
    rmSync(fx.skipFile, { force: true });
    const out = integrated(shell, fx, label === 'bash' ? 'shopt -s expand_aliases\nclaude x\ncodex y\nopencode z' : 'claude x\ncodex y\nopencode z').stdout;
    expect(args(out, 'claude')).toEqual(['--foo', 'x']);
    expect(args(out, 'codex')).toEqual(['--mine', 'y']);
    expect(cfgOf(out, 'opencode')).toBe(fx.paths.opencodeConfig);
    expect(readFileSync(fx.skipFile, 'utf8')).toBe('claude\talias\ncodex\tfunction\n');
  });

  it.skipIf(shellPath === null)('no skip file is written when nothing is skipped', () => {
    const fx = fixture({});
    integrated(shell, fx, 'true');
    expect(existsSync(fx.skipFile)).toBe(false);
  });

  it.skipIf(shellPath === null)('leaves no helper variables or functions behind, also after an opencode call', () => {
    const fx = fixture({});
    const probe = label === 'zsh'
      ? 'print -rl -- ${(k)parameters} | grep -i metaide; print -rl -- ${(k)functions} | grep -i metaide; true'
      : 'compgen -v | grep -i metaide | grep -v "^METAIDE_BUS_"; compgen -A function | grep -i metaide; true';
    const out = integrated(shell, fx, `opencode . >/dev/null; ${probe}`).stdout.split('\n').filter((l) => l && !/^METAIDE_BUS_(URL|TOKEN|ROOT|SKIP_FILE)$/.test(l));
    expect(out).toEqual([]);
  });

  it.skipIf(shellPath === null)('start-up overhead: median of 20 runs adds under 20 ms', () => {
    const fx = fixture({ [userRc]: 'true\n' });
    const plainMs: number[] = [];
    const oursMs: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      plainMs.push(plain(shell, fx, 'exit').ms);
      oursMs.push(integrated(shell, fx, 'exit').ms);
    }
    const median = (xs: number[]): number => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)] as number;
    const delta = median(oursMs) - median(plainMs);
    process.stderr.write(`[a4-overhead] ${label}: plain ${median(plainMs).toFixed(1)} ms, integrated ${median(oursMs).toFixed(1)} ms, delta ${delta.toFixed(1)} ms\n`);
    expect(delta).toBeLessThan(20);
  });
});
