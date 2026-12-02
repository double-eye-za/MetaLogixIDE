/**
 * Agent bus — no writes (plan §7 E2E `agent-bus-no-writes`). Runs all three mock agents, launched by metaIDE
 * and typed by hand in zsh and bash, has each use every tool, and then checks:
 *   - `git status` (untracked and ignored included) shows nothing outside `.metaide/`, and no CLAUDE.md /
 *     AGENTS.md was created;
 *   - nothing under the test HOME's `.claude`, `.codex`, `.config/opencode` or its rc files changed;
 *   - metaIDE's private files live under `~/.metaide/agent-bus/`;
 *   - no "re-read CLAUDE.md / AGENTS.md" nudge text appears in any PTY.
 * Each negative check has a positive control that plants the very thing it looks for.
 */
import { test, expect } from '@playwright/test';
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FAMILIES, WINDOWS, bus, defaultRc, dirtyPaths, killShell, launchBus, launchCliShell, launchPlainShell,
  nudgeHits, openProjectUi, projectIdOf, resolvedCommand, shellOut, shellPath, treeDiff, treeHash, typeLine,
  waitIdleShell, waitOut, waitPrompt, widen, type BusApp, type Family,
} from './helpers/agent-bus-harness';

test.setTimeout(300_000);

/** The user's agent configuration and rc files, as fixtures under the test HOME. */
const USER_FILES: Record<string, string> = {
  ...defaultRc(),
  '.profile': 'export E2E_PROFILE=1\n',
  '.claude/settings.json': '{"env":{"E2E":"1"}}\n',
  '.claude/CLAUDE.md': '# my global rules\n',
  '.claude.json': '{"projects":{}}\n',
  '.codex/config.toml': 'model = "x"\n',
  '.codex/AGENTS.md': '# codex global\n',
  '.config/opencode/opencode.json': '{"$schema":"https://opencode.ai/config.json"}\n',
};
const WATCHED = ['.claude', '.claude.json', '.codex', '.config/opencode', '.zshenv', '.zprofile', '.zshrc', '.zlogin', '.bash_profile', '.bashrc', '.profile'];

function snapshot(home: string): Map<string, string> {
  const all = new Map<string, string>();
  for (const rel of WATCHED) for (const [k, v] of treeHash(join(home, rel))) all.set(`${rel}/${k}`, v);
  return all;
}

const metaideOnly = (paths: string[]): string[] => paths.filter((p) => !p.startsWith('.metaide/'));

async function exercise(h: BusApp, pid: number, shell: number, family: Family, tag: string): Promise<void> {
  expect(await bus(h.win, pid, shell, '/bus-tools')).toMatch(/^BUS-TOOLS send_chat,set_status,report_issue,read_chat$/);
  expect(await bus(h.win, pid, shell, `/bus-send human ${family} ${tag}`)).toMatch(/^BUS-RESULT sent/);
  expect(await bus(h.win, pid, shell, `/bus-status ${family} ${tag}`)).toMatch(/^BUS-RESULT (status set|refused: this project is not open)/);
  expect(await bus(h.win, pid, shell, '/bus-read 5')).toMatch(/^BUS-RESULT /);
  expect(await bus(h.win, pid, shell, `/bus-report idea ${family} ${tag}`)).toMatch(/^BUS-RESULT (reported|refused: 3 reports)/);
}

test('agents launched by metaIDE or typed by hand write nothing outside .metaide/, HOME agent config and rc files stay as they were, no nudge', async () => {
  const h = await launchBus({ projects: ['proj'], warm: true, rc: USER_FILES });
  try {
    const before = snapshot(h.home);
    expect(before.size, 'fixture: the watched user files exist').toBeGreaterThan(10);
    const proj = h.dir('proj');
    expect(dirtyPaths(proj).filter((p) => !p.startsWith('.metaide/')), 'fixture: project starts clean').toEqual([]);

    await openProjectUi(h.win, 'proj');
    const pid = await projectIdOf(h.win, 'proj');
    await widen(h.win, pid, 0);
    await waitOut(h.win, pid, 0, 'mock-claude ready');
    const shells: number[] = [0];
    await exercise(h, pid, 0, 'claude', 'launched');
    for (const family of ['codex', 'opencode'] as const) {
      const s = await launchCliShell(h.win, pid, [h.shims[family]], family);
      shells.push(s);
      await waitOut(h.win, pid, s, `mock-${family} ready`);
      await exercise(h, pid, s, family, 'launched');
    }
    if (!WINDOWS) {
      const bash = shellPath('bash');
      for (const kind of ['zsh', ...(bash ? ['bash'] : [])] as const) {
        const s = kind === 'zsh' ? await launchPlainShell(h.win, pid) : await launchCliShell(h.win, pid, [bash!, '-l'], 'bash');
        shells.push(s);
        await waitPrompt(h.win, pid, s);
        for (const family of FAMILIES) {
          expect(await resolvedCommand(h.win, pid, s, family)).toBe(h.shims[family]);
          await typeLine(h.win, pid, s, family);
          await waitOut(h.win, pid, s, `mock-${family} ready`);
          await exercise(h, pid, s, family, `typed-${kind}`);
          await typeLine(h.win, pid, s, 'exit');
          await waitIdleShell(h.win, pid, s);
        }
      }
    }
    // give any late write (watchers, decorators) a moment to land
    await h.win.waitForTimeout(1000);

    // 1. project: nothing outside .metaide/, no CLAUDE.md / AGENTS.md
    const dirty = dirtyPaths(proj);
    test.info().annotations.push({ type: 'project-dirty-paths', description: JSON.stringify(dirty) });
    expect(metaideOnly(dirty)).toEqual([]);
    for (const f of ['CLAUDE.md', 'AGENTS.md', 'CLAUDE.local.md', '.mcp.json', 'opencode.json', '.claude', '.codex', '.opencode']) {
      expect(existsSync(join(proj, f)), f).toBe(false);
    }
    // positive control: the same check flags a stray file
    writeFileSync(join(proj, 'CLAUDE.md'), 'stray\n');
    expect(metaideOnly(dirtyPaths(proj))).toEqual(['CLAUDE.md']);
    rmSync(join(proj, 'CLAUDE.md'));

    // 2. HOME: user agent config and rc files unchanged
    const after = snapshot(h.home);
    expect(treeDiff(before, after)).toEqual([]);
    // positive control: a one-byte append and a new file are both seen
    appendFileSync(join(h.home, '.codex', 'config.toml'), '#');
    mkdirSync(join(h.home, '.claude', 'plugins'), { recursive: true });
    writeFileSync(join(h.home, '.claude', 'plugins', 'x.json'), '{}');
    expect(treeDiff(before, snapshot(h.home)).sort()).toEqual(['added .claude/plugins', 'added .claude/plugins/x.json', 'changed .codex/config.toml'].sort());

    // 3. metaIDE's own files are under ~/.metaide/agent-bus
    const busRoot = join(h.home, '.metaide', 'agent-bus');
    expect(readdirSync(busRoot).sort()).toEqual(expect.arrayContaining(['claude-plugin', 'opencode.json', 'run', 'shell']));
    test.info().annotations.push({ type: 'home-top-level', description: JSON.stringify(readdirSync(h.home).sort()) });

    // 4. no nudge text in any PTY
    for (const s of shells) expect(nudgeHits(await shellOut(h.win, pid, s)), `shell ${s}`).toEqual([]);
    // positive control: the detector sees the nudge when it is really in a PTY (close one shell first: per-project cap)
    await killShell(h.win, pid, shells.at(-1)!);
    const probe = await launchPlainShell(h.win, pid);
    await waitPrompt(h.win, pid, probe);
    await typeLine(h.win, pid, probe, "printf '%s\\n' 'Please re-read that section'");
    await waitOut(h.win, pid, probe, /^Please re-read that section/m);
    expect(nudgeHits(await shellOut(h.win, pid, probe))).toEqual(['Please re-read that section']);
  } finally {
    await h.close();
  }
});
