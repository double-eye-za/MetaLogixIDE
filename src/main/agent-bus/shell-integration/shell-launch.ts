/**
 * Rewrites a plain zsh/bash launch so the shell starts with metaIDE's startup files, which source the
 * user's own files first and then define the `claude`/`codex`/`opencode` functions. Only a plain shell
 * (`[shell]` or `[shell, -l]`, shell basename `zsh` or `bash`) on a non-Windows platform, with the bus
 * up and the `agent_bus_shell_integration` setting on, is rewritten; every other launch is returned
 * as the same object. zsh keeps its argv and gets `ZDOTDIR` plus `METAIDE_USER_ZDOTDIR`. A non-login
 * bash gets `--init-file`. A login bash gets `--posix` in place of `-l`, with `ENV` pointing at the
 * init file, `METAIDE_BASH_LOGIN=posix`, the user's own `ENV` in `METAIDE_BASH_USER_ENV` and
 * `BASHOPTS` in `METAIDE_BASH_USER_BASHOPTS`, so bash skips the system bashrc it would otherwise
 * read before the init file; when posix mode would change
 * the shell (an exported function it cannot import, or an init path `$ENV` expansion would alter) it
 * falls back to `--init-file` with `METAIDE_BASH_LOGIN=1`. Reads `process.env`; no other I/O.
 */
import { posix } from 'node:path';
import type { ResolvedLaunch } from '@main/domain/launch';
import type { BusPaths, ShellLaunchRewriter, ShellRewriteContext } from '../contract';
import { BASH_LOGIN_ENV, BASH_POSIX_LOGIN, BASH_USER_BASHOPTS, BASH_USER_ENV } from './bash';
import { ZDOTDIR_UNSET } from './zsh';

type PlainShell = { bin: string; kind: 'zsh' | 'bash'; login: boolean };

function plainShell(argv: readonly string[], ctx: ShellRewriteContext): PlainShell | null {
  if (!ctx.enabled || ctx.platform === 'win32' || !ctx.baseUrl) return null;
  const [bin, ...rest] = argv;
  if (bin === undefined || rest.length > 1 || (rest.length === 1 && rest[0] !== '-l')) return null;
  const name = posix.basename(bin);
  if (name !== 'zsh' && name !== 'bash') return null;
  return { bin, kind: name, login: rest.length === 1 };
}

/** The ZDOTDIR the shell would have seen: the launch env wins over the inherited one. Ours counts as none. */
function userZdotdir(launch: ResolvedLaunch, paths: BusPaths): string {
  const value = launch.env.ZDOTDIR ?? process.env.ZDOTDIR;
  return value === undefined || value === paths.zshDir ? ZDOTDIR_UNSET : value;
}

function zshLaunch(launch: ResolvedLaunch, paths: BusPaths): ResolvedLaunch {
  return {
    ...launch,
    env: { ...launch.env, METAIDE_USER_ZDOTDIR: userZdotdir(launch, paths), ZDOTDIR: paths.zshDir },
  };
}

/** bash's special builtins: posix mode refuses to import an exported function of one of these names. */
const SPECIAL_BUILTINS = new Set(['break', 'continue', 'eval', 'exec', 'exit', 'export', 'readonly', 'return', 'set', 'shift', 'source', 'times', 'trap', 'unset']);
const EXPORTED_FUNCTION = /^BASH_FUNC_(.*)%%$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The environment the shell will see: the launch env wins over the inherited one. */
function shellEnv(launch: ResolvedLaunch): Record<string, string | undefined> {
  return { ...process.env, ...launch.env };
}

/**
 * True when `bash --posix` with `ENV` would start the same shell as plain `bash -l`: every exported
 * function can be imported in posix mode, and bash's expansion of `$ENV` leaves the init path as is.
 */
function posixLoginIsFaithful(env: Record<string, string | undefined>, initPath: string): boolean {
  if (/[$`\\]/.test(initPath)) return false;
  return Object.keys(env).every((key) => {
    const name = EXPORTED_FUNCTION.exec(key)?.[1];
    return name === undefined || (IDENTIFIER.test(name) && !SPECIAL_BUILTINS.has(name));
  });
}

function bashPosixLogin(launch: ResolvedLaunch, bin: string, paths: BusPaths, user: Record<string, string | undefined>): ResolvedLaunch {
  return {
    ...launch,
    argv: [bin, '--posix'],
    env: {
      ...launch.env,
      [BASH_LOGIN_ENV]: BASH_POSIX_LOGIN,
      ENV: paths.bashInit,
      ...(user.ENV === undefined ? {} : { [BASH_USER_ENV]: user.ENV }),
      ...(user.BASHOPTS === undefined ? {} : { [BASH_USER_BASHOPTS]: user.BASHOPTS }),
    },
  };
}

function bashLaunch(launch: ResolvedLaunch, paths: BusPaths, shell: PlainShell): ResolvedLaunch {
  const env = shellEnv(launch);
  if (shell.login && posixLoginIsFaithful(env, paths.bashInit)) return bashPosixLogin(launch, shell.bin, paths, env);
  return {
    ...launch,
    argv: [shell.bin, '--init-file', paths.bashInit],
    env: shell.login ? { ...launch.env, [BASH_LOGIN_ENV]: '1' } : { ...launch.env },
  };
}

/** See the module docblock. Never mutates `launch`. */
export const rewriteShellLaunch: ShellLaunchRewriter = (launch, ctx) => {
  const shell = plainShell(launch.argv, ctx);
  if (shell === null) return launch;
  return shell.kind === 'zsh' ? zshLaunch(launch, ctx.paths) : bashLaunch(launch, ctx.paths, shell);
};
