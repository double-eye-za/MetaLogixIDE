import { describe, expect, it } from 'vitest';
import { agentFunctions } from '@main/agent-bus/shell-integration/functions';
import { BASH_LOGIN_ENV, BASH_POSIX_LOGIN, BASH_USER_BASHOPTS, BASH_USER_ENV, bashInitFile } from '@main/agent-bus/shell-integration/bash';

const text = bashInitFile();
const at = (needle: string): number => {
  const i = text.indexOf(needle);
  expect(i, needle).toBeGreaterThanOrEqual(0);
  return i;
};

describe('bash init file', () => {
  it('a login shell sources /etc/profile, then the first of .bash_profile, .bash_login, .profile', () => {
    const branch = at('if [ -n "${METAIDE_BASH_LOGIN-}" ]; then');
    const etc = at('if [ -r /etc/profile ]; then . /etc/profile; fi');
    const bp = at('if [ -r "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"');
    const bl = at('elif [ -r "$HOME/.bash_login" ]; then . "$HOME/.bash_login"');
    const pr = at('elif [ -r "$HOME/.profile" ]; then . "$HOME/.profile"');
    expect([branch, etc, bp, bl, pr]).toEqual([...[branch, etc, bp, bl, pr]].sort((a, b) => a - b));
  });

  it('a non-login shell sources only .bashrc', () => {
    const elseAt = at('\nelse\n');
    const rc = at('if [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi');
    expect(rc).toBeGreaterThan(elseAt);
    expect(text.indexOf('.bashrc')).toBe(rc + 'if [ -r "$HOME/'.length);
  });

  it('drops METAIDE_BASH_LOGIN before any user file runs, in both branches', () => {
    const unsets = [...text.matchAll(/unset METAIDE_BASH_LOGIN/g)].map((m) => m.index ?? -1);
    expect(unsets).toHaveLength(2);
    expect(unsets[0]).toBeLessThan(at('/etc/profile'));
    expect(unsets[1]).toBeGreaterThan(at('\nelse\n'));
    expect(unsets[1]).toBeLessThan(at('.bashrc'));
  });

  it('defines the functions after the user files and restores their exit status last', () => {
    expect(at(agentFunctions('bash'))).toBeGreaterThan(at('.bashrc'));
    expect(at('_metaide_rc=$?')).toBeLessThan(at(agentFunctions('bash')));
    expect(text.trimEnd().endsWith(
      '__metaide_status() { unset -f __metaide_status; unset -v _metaide_rc; return "$1"; }; __metaide_status "$_metaide_rc"',
    )).toBe(true);
  });

  it('sources user files at top level, not inside a function', () => {
    const before = text.slice(0, at('.bashrc'));
    expect(before).not.toMatch(/\(\)\s*\{|\bfunction\b/);
  });

  describe('a login shell started in posix mode (so bash skips its system bashrc)', () => {
    const posixStart = (): number => at(`if [ "$${BASH_LOGIN_ENV}" = ${BASH_POSIX_LOGIN} ]; then`);

    it('leaves posix mode before /etc/profile runs, and only on the posix route', () => {
      const start = posixStart();
      expect(start).toBeGreaterThan(at('if [ -n "${METAIDE_BASH_LOGIN-}" ]; then'));
      const errexit = `case ":\${${BASH_USER_BASHOPTS}-}:" in *:inherit_errexit:*) ;; *) shopt -u inherit_errexit 2>/dev/null ;; esac; unset ${BASH_USER_BASHOPTS}`;
      for (const line of ['unset POSIXLY_CORRECT', 'set +o posix', errexit]) {
        expect(at(line), line).toBeGreaterThan(start);
        expect(at(line), line).toBeLessThan(at('/etc/profile'));
      }
    });

    it('puts back the user ENV, or unsets ours, before /etc/profile runs', () => {
      const restore = at(`if [ -n "\${${BASH_USER_ENV}+x}" ]; then ENV=$${BASH_USER_ENV}; unset ${BASH_USER_ENV}; else unset ENV; fi`);
      expect(restore).toBeGreaterThan(posixStart());
      expect(restore).toBeLessThan(at('/etc/profile'));
    });

    it.each([['HISTFILE', 'HISTFILE="$HOME/.bash_history"'], ['MAILCHECK', 'MAILCHECK=60']])(
      'resets %s to the bash default unless it came from the environment', (name, assign) => {
        const line = at(`case $(declare -p ${name} 2>/dev/null) in 'declare -'*'x ${name}='*) ;; *) ${assign} ;; esac`);
        expect(line).toBeGreaterThan(posixStart());
        expect(line).toBeLessThan(at('/etc/profile'));
      },
    );

    it('clears the login marker after reading it and before any user file', () => {
      const marker = at('unset METAIDE_BASH_LOGIN');
      expect(marker).toBeGreaterThan(posixStart());
      expect(marker).toBeLessThan(at('/etc/profile'));
    });
  });

  it('uses no bash-4-or-later syntax, so macOS bash 3.2 can read it', () => {
    const bash4 = [/\$\{[A-Za-z_]+@[A-Za-z]\}/, /\$\{[A-Za-z_]+(,,|\^\^)\}/, /declare -[gAn]/, /\bmapfile\b|\breadarray\b/, /;;&|;&/, /&>>|\|&/, /\bcoproc\b/];
    for (const bad of bash4) expect(text).not.toMatch(bad);
  });

  it('is static: the same text on every call', () => {
    expect(bashInitFile()).toBe(text);
  });
});
