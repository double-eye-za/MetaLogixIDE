/**
 * Agent bus — shell parity (plan §7 E2E `agent-bus-shell-parity`, S-checks S1 zsh and S2 bash on this
 * machine, fixture rc HOME). A plain metaIDE shell WITH shell integration is compared against the same
 * shell, launched by the same app with the same environment, WITHOUT integration
 * (`agent_bus_shell_integration` off): PATH, prompt, env, aliases, functions, options and prompt hooks.
 *
 * AC: with shell integration a metaIDE shell behaves as the user's normal shell; the only allowed
 * differences are the documented METAIDE_* variables and the three functions (claude, codex, opencode),
 * plus, for bash (plan R3), `shopt login_shell` and `$0`.
 */
import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BASH_PROMPT, WINDOWS, ZSH_PROMPT, defaultRc, invoke, killShell, launchBus, launchCliShell, launchPlainShell,
  projectIdOf, shellPath, typeLine, waitOut, waitPrompt, type BusApp,
} from './helpers/agent-bus-harness';

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);
test.skip(WINDOWS, 'shell integration is zsh/bash on macOS and Linux only');

const ZSH = shellPath('zsh');
const BASH = shellPath('bash');

/** A busier rc than the default: global alias, hooks, PROMPT_COMMAND, RPROMPT, an exported var per file. */
const RC = (() => {
  const rc = defaultRc({
    zshrc: [
      "alias -g G='| grep'",
      'RPROMPT="[e2e]"',
      'autoload -Uz add-zsh-hook',
      'e2e_precmd() { :; }',
      'add-zsh-hook precmd e2e_precmd',
      'setopt HIST_IGNORE_DUPS NO_BEEP',
      'export E2E_ZSHRC=1',
    ].join('\n'),
    bashrc: [
      'PROMPT_COMMAND="e2e_pc"',
      'e2e_pc() { :; }',
      'set -o noclobber',
      'export E2E_BASHRC=1',
    ].join('\n'),
  });
  rc['.zlogin'] = 'export E2E_ZLOGIN=1\n';
  return rc;
})();

const ZSH_DUMP = `() {
  local out=$1
  {
    print -r -- "## PATH"; print -r -- "$PATH"
    print -r -- "## PS1"; print -r -- "$PS1"
    print -r -- "## PROMPT"; print -r -- "$PROMPT"
    print -r -- "## RPROMPT"; print -r -- "\${RPROMPT-}"
    print -r -- "## ZDOTDIR"; print -r -- "\${ZDOTDIR-<unset>}"
    print -r -- "## env"; env | LC_ALL=C sort
    print -r -- "## alias"; alias | LC_ALL=C sort
    print -r -- "## galias"; alias -g | LC_ALL=C sort
    print -r -- "## functions"; print -rl -- \${(ok)functions}
    print -r -- "## setopt"; setopt | LC_ALL=C sort
    print -r -- "## hooks"; print -r -- "precmd=\${precmd_functions[*]} preexec=\${preexec_functions[*]} chpwd=\${chpwd_functions[*]}"
    print -r -- "## bindkey"; bindkey | LC_ALL=C sort
    print -r -- "## fpath"; print -r -- "$fpath"
    print -r -- "## login"; [[ -o login ]] && print on || print off
    print -r -- "## zero"; print -r -- "$0"
  } >| $out
} "$1"
`;

const BASH_DUMP = `{
  echo "## PATH"; printf '%s\\n' "$PATH"
  echo "## PS1"; printf '%s\\n' "$PS1"
  echo "## PROMPT_COMMAND"; declare -p PROMPT_COMMAND 2>/dev/null || echo unset
  echo "## env"; env | LC_ALL=C sort
  echo "## alias"; alias | LC_ALL=C sort
  echo "## functions"; declare -F | LC_ALL=C sort
  echo "## shopt"; shopt -p | LC_ALL=C sort
  echo "## set-o"; set -o | LC_ALL=C sort
  echo "## zero"; printf '%s\\n' "$0"
} >| "$1"
`;

type Dump = Map<string, string[]>;

function parse(text: string): Dump {
  const out: Dump = new Map();
  let section = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) { section = line.slice(3); out.set(section, []); continue; }
    if (section) out.get(section)!.push(line);
  }
  for (const v of out.values()) while (v.length && v.at(-1) === '') v.pop();
  return out;
}

/** Env lines minus METAIDE_* (bus env, documented) and `_` (last command, differs by construction). */
const envOf = (d: Dump): string[] => (d.get('env') ?? []).filter((l) => !/^METAIDE_/.test(l) && !l.startsWith('_='));
const AGENT_FNS = ['claude', 'codex', 'opencode'];

let h: BusApp;
let pid: number;
let dumpDir: string;

async function dumpShell(kind: 'zsh' | 'bash', label: string): Promise<{ dump: Dump; shell: number }> {
  const shell = kind === 'zsh' ? await launchPlainShell(h.win, pid) : await launchCliShell(h.win, pid, [BASH!, '-l'], 'bash');
  await waitPrompt(h.win, pid, shell);
  const out = join(dumpDir, `${kind}-${label}.txt`);
  await typeLine(h.win, pid, shell, `source ${join(dumpDir, `dump.${kind}`)} ${out}; echo DUMPED-${label}`);
  await waitOut(h.win, pid, shell, new RegExp(`^DUMPED-${label}`, 'm'));
  return { dump: parse(readFileSync(out, 'utf8')), shell };
}

async function setIntegration(on: boolean): Promise<void> {
  await invoke(h.win, 'settings:set', { key: 'agent_bus_shell_integration', value: on });
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  h = await launchBus({ projects: ['proj'], firstLaunch: 'plain', shell: 'zsh', rc: RC });
  pid = await projectIdOf(h.win, 'proj');
  dumpDir = join(h.home, 'dumps');
  mkdirSync(dumpDir, { recursive: true });
  writeFileSync(join(dumpDir, 'dump.zsh'), ZSH_DUMP);
  writeFileSync(join(dumpDir, 'dump.bash'), BASH_DUMP);
});

test.afterAll(async () => { await h?.close(); });

function sectionDiff(a: Dump, b: Dump, keys: string[]): Record<string, { onlyWith: string[]; onlyWithout: string[] }> {
  const diffs: Record<string, { onlyWith: string[]; onlyWithout: string[] }> = {};
  for (const k of keys) {
    const x = k === 'env' ? envOf(a) : (a.get(k) ?? []);
    const y = k === 'env' ? envOf(b) : (b.get(k) ?? []);
    const onlyWith = x.filter((l) => !y.includes(l));
    const onlyWithout = y.filter((l) => !x.includes(l));
    const sameOrder = x.join('\n') === y.join('\n');
    if (onlyWith.length || onlyWithout.length || !sameOrder) diffs[k] = { onlyWith, onlyWithout };
  }
  return diffs;
}

test('S1 zsh: a metaIDE shell with integration matches the same shell without it, apart from the 3 functions', async () => {
  test.skip(!ZSH, 'zsh not installed');
  await setIntegration(true);
  const on = await dumpShell('zsh', 'on');
  await setIntegration(false);
  const off = await dumpShell('zsh', 'off');
  await setIntegration(true);
  for (const s of [on.shell, off.shell]) await killShell(h.win, pid, s);

  // positive control: the comparison sees the integration (functions defined only with it on)
  const fnsOn = on.dump.get('functions')!;
  const fnsOff = off.dump.get('functions')!;
  expect(fnsOn.filter((f) => !fnsOff.includes(f)).sort()).toEqual(AGENT_FNS);
  expect(fnsOff.filter((f) => !fnsOn.includes(f))).toEqual([]);
  // the fixture's own settings are in effect
  expect(on.dump.get('PROMPT')).toEqual([ZSH_PROMPT]);
  expect(on.dump.get('PATH')![0]).toMatch(new RegExp(`^${h.home}/bin:${h.home}/fixture-bin:`));
  expect(on.dump.get('alias')).toContain("ll='ls -l'");
  expect(on.dump.get('ZDOTDIR')).toEqual(['<unset>']);
  expect(envOf(on.dump)).toEqual(expect.arrayContaining(['E2E_ZSHENV=1', 'E2E_ZSHRC=1', 'E2E_ZLOGIN=1']));
  expect(on.dump.get('login')).toEqual(['on']);
  // transient integration variables are gone by the first prompt
  expect(on.dump.get('env')!.some((l) => /^(METAIDE_USER_ZDOTDIR|ZDOTDIR)=/.test(l))).toBe(false);

  const diffs = sectionDiff(on.dump, off.dump, ['PATH', 'PS1', 'PROMPT', 'RPROMPT', 'ZDOTDIR', 'env', 'alias', 'galias', 'setopt', 'hooks', 'bindkey', 'fpath', 'login', 'zero']);
  test.info().annotations.push({ type: 'S1-zsh-diff', description: JSON.stringify(diffs) });
  expect(diffs).toEqual({});
  // METAIDE_* env: the bus variables are present in both (the decorator sets them on every local spawn)
  const metaOn = on.dump.get('env')!.filter((l) => l.startsWith('METAIDE_BUS_')).map((l) => l.split('=')[0]).sort();
  expect(metaOn).toEqual(['METAIDE_BUS_ROOT', 'METAIDE_BUS_SKIP_FILE', 'METAIDE_BUS_TOKEN', 'METAIDE_BUS_URL']);
});

test('S2 bash: a metaIDE shell with integration matches the same shell without it, apart from the 3 functions and R3', async () => {
  test.skip(!BASH, 'bash not installed');
  await setIntegration(true);
  const on = await dumpShell('bash', 'on');
  await setIntegration(false);
  const off = await dumpShell('bash', 'off');
  await setIntegration(true);
  for (const s of [on.shell, off.shell]) await killShell(h.win, pid, s);

  const name = (l: string) => l.replace(/^declare -f /, '');
  const fnsOn = on.dump.get('functions')!.map(name);
  const fnsOff = off.dump.get('functions')!.map(name);
  expect(fnsOn.filter((f) => !fnsOff.includes(f)).sort()).toEqual(AGENT_FNS);
  expect(fnsOff.filter((f) => !fnsOn.includes(f))).toEqual([]);
  expect(on.dump.get('PS1')).toEqual([BASH_PROMPT]);
  expect(on.dump.get('PATH')![0]).toMatch(new RegExp(`^${h.home}/bin:${h.home}/fixture-bin:`));
  expect(on.dump.get('alias')).toContain("alias ll='ls -l'");
  expect(envOf(on.dump)).toContain('E2E_BASHRC=1');
  expect(on.dump.get('env')!.some((l) => l.startsWith('METAIDE_BASH_LOGIN='))).toBe(false);

  // R3 (documented): login_shell is off and $0 is not -bash under integration
  const shoptOn = on.dump.get('shopt')!.filter((l) => !l.endsWith(' login_shell'));
  const shoptOff = off.dump.get('shopt')!.filter((l) => !l.endsWith(' login_shell'));
  test.info().annotations.push({ type: 'S2-R3', description: JSON.stringify({ zeroOn: on.dump.get('zero'), zeroOff: off.dump.get('zero'), loginOn: on.dump.get('shopt')!.find((l) => l.endsWith(' login_shell')), loginOff: off.dump.get('shopt')!.find((l) => l.endsWith(' login_shell')) }) });
  const diffs = sectionDiff(on.dump, off.dump, ['PATH', 'PS1', 'PROMPT_COMMAND', 'env', 'alias', 'set-o']);
  if (shoptOn.join('\n') !== shoptOff.join('\n')) diffs.shopt = { onlyWith: shoptOn.filter((l) => !shoptOff.includes(l)), onlyWithout: shoptOff.filter((l) => !shoptOn.includes(l)) };
  test.info().annotations.push({ type: 'S2-bash-diff', description: JSON.stringify(diffs) });
  expect(diffs).toEqual({});
});
