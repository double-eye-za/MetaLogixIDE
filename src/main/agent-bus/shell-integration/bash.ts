/**
 * Generates metaIDE's bash init file. A non-login shell is started as `bash --init-file <file>`;
 * bash reads the system bashrc it was built with (when any) and then this file, which sources
 * `~/.bashrc`: the same order as plain `bash`. bash ignores `--init-file` for a login shell, and
 * a bash built with a system bashrc would still read that file first, so a login shell is started
 * as `bash --posix` with `ENV` pointing here and `METAIDE_BASH_LOGIN=posix`: in posix mode bash
 * reads only `$ENV`. This file then leaves posix mode, undoes the defaults posix mode changed
 * (`inherit_errexit` unless the user's exported `BASHOPTS` has it, `HISTFILE`, `MAILCHECK`, `ENV`),
 * and runs the login sequence itself (`/etc/profile`, which reads the system bashrc where the distribution does so, then the first
 * readable per-user profile): the same order as plain `bash -l`. `METAIDE_BASH_LOGIN=1` marks the
 * `--init-file` fallback for a login shell posix mode cannot start faithfully. It then defines the
 * agent functions and hands back the exit status of the user's files. Known difference:
 * `shopt login_shell` is off and `$0` is `bash`. Pure, static, and bash 3.2 syntax: no path or
 * user data is interpolated.
 */
import { agentFunctions } from './functions';

/** Environment variable telling the init file it runs for a login shell. */
export const BASH_LOGIN_ENV = 'METAIDE_BASH_LOGIN';
/** Value of `BASH_LOGIN_ENV` for a login shell started with `--posix` and `ENV`. */
export const BASH_POSIX_LOGIN = 'posix';
/** Environment variable holding the user's own `ENV` while ours is in place; absent when there was none. */
export const BASH_USER_ENV = 'METAIDE_BASH_USER_ENV';
/** Environment variable holding the user's exported `BASHOPTS` on the posix route, so an `inherit_errexit` in it is kept. */
export const BASH_USER_BASHOPTS = 'METAIDE_BASH_USER_BASHOPTS';

const RESTORE_STATUS =
  '__metaide_status() { unset -f __metaide_status; unset -v _metaide_rc; return "$1"; }; __metaide_status "$_metaide_rc"';

/** Puts back the bash default of `name` unless it came from the environment (posix mode changed it otherwise). */
function bashDefault(name: string, assign: string): string {
  return `    case $(declare -p ${name} 2>/dev/null) in 'declare -'*'x ${name}='*) ;; *) ${assign} ;; esac`;
}

const LEAVE_POSIX = [
  `  if [ "$${BASH_LOGIN_ENV}" = ${BASH_POSIX_LOGIN} ]; then`,
  '    unset POSIXLY_CORRECT',
  '    set +o posix',
  `    case ":\${${BASH_USER_BASHOPTS}-}:" in *:inherit_errexit:*) ;; *) shopt -u inherit_errexit 2>/dev/null ;; esac; unset ${BASH_USER_BASHOPTS}`,
  `    if [ -n "\${${BASH_USER_ENV}+x}" ]; then ENV=$${BASH_USER_ENV}; unset ${BASH_USER_ENV}; else unset ENV; fi`,
  bashDefault('HISTFILE', 'HISTFILE="$HOME/.bash_history"'),
  bashDefault('MAILCHECK', 'MAILCHECK=60'),
  '  fi',
];

/** The content of `init.bash`. */
export function bashInitFile(): string {
  return [
    '# metaIDE shell integration for bash. Written by metaIDE; changes are overwritten.',
    `if [ -n "\${${BASH_LOGIN_ENV}-}" ]; then`,
    ...LEAVE_POSIX,
    `  unset ${BASH_LOGIN_ENV}`,
    '  if [ -r /etc/profile ]; then . /etc/profile; fi',
    '  if [ -r "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"',
    '  elif [ -r "$HOME/.bash_login" ]; then . "$HOME/.bash_login"',
    '  elif [ -r "$HOME/.profile" ]; then . "$HOME/.profile"',
    '  fi',
    'else',
    `  unset ${BASH_LOGIN_ENV}`,
    '  if [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi',
    'fi',
    '_metaide_rc=$?',
    agentFunctions('bash').trimEnd(),
    RESTORE_STATUS,
    '',
  ].join('\n');
}
