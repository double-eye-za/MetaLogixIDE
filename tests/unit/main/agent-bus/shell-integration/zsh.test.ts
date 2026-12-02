import { describe, expect, it } from 'vitest';
import { agentFunctions } from '@main/agent-bus/shell-integration/functions';
import { ZDOTDIR_UNSET, ZSH_STARTUP_FILES, zshStartupFile } from '@main/agent-bus/shell-integration/zsh';

describe('zsh startup files', () => {
  it('covers the four per-user startup files, in the order zsh reads them', () => {
    expect([...ZSH_STARTUP_FILES]).toEqual(['.zshenv', '.zprofile', '.zshrc', '.zlogin']);
  });

  it.each(['.zshenv', '.zprofile', '.zshrc', '.zlogin'] as const)('%s sources the user file of the same name from the user ZDOTDIR', (name) => {
    const text = zshStartupFile(name);
    const restore = text.indexOf('ZDOTDIR=$METAIDE_USER_ZDOTDIR');
    const source = text.indexOf(`source "\${ZDOTDIR-$HOME}/${name}"`);
    expect(restore).toBeGreaterThanOrEqual(0);
    expect(source).toBeGreaterThan(restore);
    expect(text).toContain(`-r "\${ZDOTDIR-$HOME}/${name}"`);
    for (const other of ['.zshenv', '.zprofile', '.zshrc', '.zlogin'].filter((n) => n !== name)) {
      expect(text).not.toContain(`/${other}"`);
    }
  });

  it.each(['.zshenv', '.zprofile', '.zshrc', '.zlogin'] as const)('%s unsets ZDOTDIR for the user file when it was unset', (name) => {
    const text = zshStartupFile(name);
    expect(text).toContain(`$METAIDE_USER_ZDOTDIR == '${ZDOTDIR_UNSET}'`);
    expect(text.indexOf('unset ZDOTDIR')).toBeLessThan(text.indexOf('source '));
  });

  it.each(['.zshenv', '.zprofile', '.zshrc', '.zlogin'] as const)('%s records a ZDOTDIR the user file set and keeps the exit status', (name) => {
    const text = zshStartupFile(name);
    const after = text.slice(text.indexOf('source '));
    expect(after).toContain('METAIDE_USER_ZDOTDIR=$ZDOTDIR');
    expect(text).toContain('_metaide_rc=$?');
    expect(text.trimEnd().endsWith('() { unset _metaide_rc; return $1; } "$_metaide_rc"')).toBe(true);
  });

  it.each(['.zshenv', '.zprofile', '.zshrc', '.zlogin'] as const)('%s guards against sourcing itself', (name) => {
    expect(zshStartupFile(name)).toContain('"${ZDOTDIR-$HOME}" != "$_metaide_zd"');
  });

  it('only the final file (.zlogin, or .zshrc when not a login shell) defines the functions', () => {
    const fns = agentFunctions('zsh');
    expect(zshStartupFile('.zlogin')).toContain(fns);
    expect(zshStartupFile('.zshrc')).toContain(fns);
    expect(zshStartupFile('.zshrc')).toContain('if [[ -o rcs && -o login ]]; then');
    expect(zshStartupFile('.zprofile')).toContain('if [[ -o rcs ]]; then');
    expect(zshStartupFile('.zshenv')).toContain('if [[ -o rcs && ( -o login || -o interactive ) ]]; then');
  });

  it.each(['.zshenv', '.zprofile', '.zshrc', '.zlogin'] as const)('%s finalises by restoring the user ZDOTDIR and dropping our variable', (name) => {
    const text = zshStartupFile(name);
    const fin = text.indexOf('unset METAIDE_USER_ZDOTDIR');
    expect(fin).toBeGreaterThan(text.indexOf('source '));
    expect(text.indexOf(agentFunctions('zsh'))).toBeGreaterThan(fin);
  });

  it('non-final files hand back to our ZDOTDIR so zsh reads our next file', () => {
    for (const name of ['.zshenv', '.zprofile', '.zshrc'] as const) {
      expect(zshStartupFile(name)).toContain('  ZDOTDIR=$_metaide_zd\n');
    }
    expect(zshStartupFile('.zlogin')).not.toContain('ZDOTDIR=$_metaide_zd');
  });

  it('leaves no helper variable behind', () => {
    for (const name of ZSH_STARTUP_FILES) {
      const text = zshStartupFile(name);
      expect(text.match(/unset [^\n]*_metaide_zd/g)?.length).toBeGreaterThanOrEqual(1);
    }
  });
});
