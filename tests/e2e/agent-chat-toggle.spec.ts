/**
 * Agent chat on/off switch, end to end (IDE-wide setting `agent_chat_enabled` + per-project choice).
 *
 * Spec: .claude/reports/spec-draft.md (AC1-AC32, AC20b). Plan: docs/plan/2026-12-03-agent-chat-toggle.md, "Agent 4".
 *
 * Home considered: this file runs in the real-Electron suite on top of the agent-bus harness (`launchBus`):
 * real main process, real settings repo, real `.metaide/*` files on disk, real PTYs with the mock agent shims
 * (`claude`/`codex`/`opencode` on PATH), a real in-process MCP service. It can observe the dock DOM, the
 * stored settings, the files, the shell environment and live tool calls, so every negative below could fail
 * on a regression. The browser-only `playwright.config` projects boot no stubbed services here.
 *
 * Scope: happy path of each user-facing AC plus the failure paths the ACs name. Not an attack suite.
 * Every "must not happen" assertion sits next to a positive control in the same render / session.
 *
 * Not covered here (unit-covered): AC7 full matrix, AC9 (the harness cannot open a remote tab), AC15 inject,
 * AC25-AC29 (group chat, host sync), AC31 (narrator/team chat/feedback dialog untouched), AC20b via a real
 * agent (the live refusal on the shell's own token is exercised in AC21/AC22 below).
 */
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { LEGACY_BLOCKS } from '../../src/main/agent-bus/legacy-blocks';
import {
  bus, commandKind, launchCliShell, launchPlainShell, mainLog, openProjectUi, projectIdOf, relaunch, seedRepo,
  shellVar, tempDir, waitChat, waitOut, waitPrompt, widen, invoke, type BusApp,
} from './helpers/agent-bus-harness';
import {
  AGENTS_BUTTON, AGENT_CHAT_COPY, ALL_PROCESSED, BAR_CONTROL, DOCK, MOD, NONE_PROCESSED, OFF_REASON,
  REFUSED_TEXT, appendOutboxTriple, chatFile, closeSettings, displayedChoice, failNextInvoke, getIde, ideNotice,
  ideSwitch, invokeError, launchWorld, leaveProjectSettings, openProjectSettings, openSettingsGeneral, optionLabels,
  processed, projectByName, projectError, projectNotice, projectSelect, seedRawChoice, selectRow, setChoice, setIde,
  storedDock,
} from './helpers/agent-chat-toggle';

test.setTimeout(300_000);

const NOTICE = AGENT_CHAT_COPY.notice;
const useIde = AGENT_CHAT_COPY.useIde;

/* ───────────────────────── Settings > General (AC1, AC2, AC3, AC8, AC10) ───────────────────────── */

test('AC1/AC2/AC8/AC10: IDE switch is on by default with the hint, toggles with Space, shows the notice after each change, and survives a restart', async () => {
  let h = await launchWorld({ projects: ['alpha'] });
  try {
    await openSettingsGeneral(h.win);
    const sw = ideSwitch(h.win);
    await expect(sw).toHaveRole('switch');
    await expect(sw).toBeChecked(); // AC1 default on
    await expect(sw).toHaveAccessibleName(AGENT_CHAT_COPY.ideAriaLabel); // AC10
    const dialog = h.win.getByRole('dialog', { name: 'Settings' });
    // The Agents tab's section heading is also "Agent chat": count the switch label only, not the h2.
    await expect(dialog.getByText(AGENT_CHAT_COPY.ideLabel, { exact: true }).and(dialog.locator(':not(h2)'))).toHaveCount(1);
    await expect(dialog.getByText(AGENT_CHAT_COPY.ideHint, { exact: true })).toHaveCount(1);
    // before any change: switch rendered (control) and no notice
    await expect(ideNotice(h.win)).toHaveCount(0);

    // AC10: reachable with Tab (Shift+Tab leaves it, Tab comes back), changed with Space.
    await sw.focus();
    await h.win.keyboard.press('Shift+Tab');
    await expect(sw, 'focus really moved off the switch').not.toBeFocused();
    await h.win.keyboard.press('Tab');
    await expect(sw).toBeFocused();
    await h.win.keyboard.press('Space');
    await expect(sw).not.toBeChecked();
    await expect.poll(() => getIde(h.win)).toBe(false);
    await expect(ideNotice(h.win), 'AC8: notice after a changed save').toHaveText(NOTICE);
    await closeSettings(h.win);

    // AC2: restart keeps the value; a fresh mount shows no notice.
    h = await relaunch(h);
    expect(await getIde(h.win)).toBe(false);
    await openSettingsGeneral(h.win);
    await expect(ideSwitch(h.win), 'switch reflects the stored value after restart').not.toBeChecked();
    await expect(ideNotice(h.win)).toHaveCount(0);

    // AC8: the notice also shows after turning it back on.
    await ideSwitch(h.win).focus();
    await h.win.keyboard.press('Space');
    await expect(ideSwitch(h.win)).toBeChecked();
    await expect.poll(() => getIde(h.win)).toBe(true);
    await expect(ideNotice(h.win)).toHaveText(NOTICE);
  } finally {
    await h.close();
  }
});

test('AC3: a stored non-boolean IDE value and a stored non-choice project value both read as "on" / "Use IDE setting"', async () => {
  const h = await launchWorld({ projects: ['alpha'] });
  try {
    await setIde(h.win, 'banana');
    await seedRawChoice(h.win, 'alpha', 'banana');
    await openSettingsGeneral(h.win);
    await expect(ideSwitch(h.win), 'garbage IDE value shows On').toBeChecked();
    await closeSettings(h.win);

    await openProjectUi(h.win, 'alpha');
    await openProjectSettings(h.win);
    await expect.poll(() => displayedChoice(h.win)).toBe(useIde(true));
    await leaveProjectSettings(h.win);
    // effective state is enabled: button shown, with the sibling control rendered in the same bar
    await expect(h.win.getByTestId(BAR_CONTROL)).toBeVisible();
    await expect(h.win.getByTestId(AGENTS_BUTTON)).toBeVisible();
  } finally {
    await h.close();
  }
});

/* ───────────────────────── Project select (AC4, AC5, AC6, AC8, AC10) ───────────────────────── */

test('AC4/AC5/AC6/AC8/AC10: project select offers three choices, label follows the IDE value live, choice persists, and inheriting again follows the IDE', async () => {
  let h = await launchWorld({ projects: ['alpha'] });
  try {
    await openProjectUi(h.win, 'alpha');
    await openProjectSettings(h.win);
    const select = projectSelect(h.win);
    await expect(select).toBeVisible();
    await expect(h.win.getByRole('combobox', { name: AGENT_CHAT_COPY.projectLabel, exact: true })).toHaveCount(1); // AC10 accessible name
    expect(await optionLabels(h.win)).toEqual([useIde(true), AGENT_CHAT_COPY.on, AGENT_CHAT_COPY.off]); // AC4
    expect(await displayedChoice(h.win), 'AC4: never saved shows Use IDE setting').toBe(useIde(true));
    await expect(projectNotice(h.win)).toHaveCount(0);

    // Keyboard only (AC10): focus the select and pick the last choice (Off) with the End key.
    await select.focus();
    await expect(select).toBeFocused();
    await h.win.keyboard.press('End');
    await expect.poll(async () => (await projectByName(h.win, 'alpha')).config.agentChat ?? null).toBe('off');
    await expect(projectNotice(h.win), 'AC8: notice after a changed save').toHaveText(NOTICE);
    await expect.poll(() => displayedChoice(h.win)).toBe(AGENT_CHAT_COPY.off);
    await leaveProjectSettings(h.win);
    await expect(h.win.getByTestId(BAR_CONTROL), 'control: bar rendered').toBeVisible();
    await expect(h.win.getByTestId(AGENTS_BUTTON), 'Off wins over IDE On').toHaveCount(0);

    // Back to inherit; AC5: with the tab open, an IDE change updates the first label live.
    await openProjectSettings(h.win);
    await expect(projectNotice(h.win), 'fresh mount has no notice').toHaveCount(0);
    await projectSelect(h.win).selectOption({ label: AGENT_CHAT_COPY.useIde(true) });
    await expect.poll(async () => (await projectByName(h.win, 'alpha')).config.agentChat ?? null).toBeNull();
    await expect(projectNotice(h.win)).toHaveText(NOTICE);
    await setIde(h.win, false);
    await expect.poll(async () => (await optionLabels(h.win))[0]).toBe(useIde(false));
    await expect.poll(() => displayedChoice(h.win)).toBe(useIde(false));
    await leaveProjectSettings(h.win);
    await expect(h.win.getByTestId(AGENTS_BUTTON), 'AC6: inherit follows IDE Off').toHaveCount(0);
    await expect(h.win.getByTestId(BAR_CONTROL)).toBeVisible();
    await setIde(h.win, true);
    await expect(h.win.getByTestId(AGENTS_BUTTON), 'AC6: inherit follows IDE back On').toBeVisible();

    // AC6/AC7: On wins over IDE Off, and survives a restart.
    await setIde(h.win, false);
    await openProjectSettings(h.win);
    await projectSelect(h.win).selectOption({ label: AGENT_CHAT_COPY.on });
    await expect.poll(async () => (await projectByName(h.win, 'alpha')).config.agentChat ?? null).toBe('on');
    await leaveProjectSettings(h.win);
    await expect(h.win.getByTestId(AGENTS_BUTTON)).toBeVisible();

    h = await relaunch(h);
    expect(await getIde(h.win)).toBe(false);
    await openProjectUi(h.win, 'alpha');
    await openProjectSettings(h.win);
    await expect.poll(() => displayedChoice(h.win), 'choice persisted').toBe(AGENT_CHAT_COPY.on);
    expect((await optionLabels(h.win))[0]).toBe(useIde(false));
    await leaveProjectSettings(h.win);
    await expect(h.win.getByTestId(AGENTS_BUTTON), 'On override still wins after restart').toBeVisible();
  } finally {
    await h.close();
  }
});

test('AC8: a failed project save shows the error, keeps the previous choice and shows no notice; the retry succeeds with the notice', async () => {
  const h = await launchWorld({ projects: ['alpha'] });
  try {
    await openProjectUi(h.win, 'alpha');
    await openProjectSettings(h.win);
    await failNextInvoke(h.app, 'projects:set-agent-chat', 'e2e controlled save failure');
    await projectSelect(h.win).selectOption({ label: AGENT_CHAT_COPY.off });
    await expect(projectError(h.win)).toHaveText(AGENT_CHAT_COPY.saveFailed);
    await expect(projectNotice(h.win)).toHaveCount(0);
    expect((await projectByName(h.win, 'alpha')).config.agentChat ?? null, 'stored choice unchanged').toBeNull();
    await expect.poll(() => displayedChoice(h.win), 'previous choice still shown').toBe(useIde(true));

    // positive control: the same action works once the handler is back
    await projectSelect(h.win).selectOption({ label: AGENT_CHAT_COPY.off });
    await expect(projectNotice(h.win)).toHaveText(NOTICE);
    await expect(projectError(h.win)).toHaveCount(0);
    expect((await projectByName(h.win, 'alpha')).config.agentChat).toBe('off');
  } finally {
    await h.close();
  }
});

/* ───────────────────────── Dock and shortcuts (AC11, AC12, AC13) ───────────────────────── */

test('AC11/AC12/AC13: disabling hides the dock and the Agents button within 1 s, shortcuts do nothing, and an enabled project brings both back', async () => {
  const h = await launchWorld({ projects: ['alpha', 'beta'], firstLaunch: 'plain' });
  try {
    const win = h.win;
    await openProjectUi(win, 'alpha');
    const alphaId = await projectIdOf(win, 'alpha');
    await openProjectUi(win, 'beta');
    await openProjectUi(win, 'alpha');

    // Enabled baseline: open the dock with its shortcut.
    await expect(win.getByTestId(AGENTS_BUTTON)).toBeVisible();
    await win.keyboard.press(`${MOD}+j`);
    await expect(win.getByTestId(DOCK)).toBeVisible();
    await expect.poll(() => storedDock(win)).toBe('true');

    // AC11: disable while open. Dock and button gone within 1 s; the sibling button proves the bar rendered.
    await setChoice(win, alphaId, 'off');
    await expect(win.getByTestId(DOCK)).toHaveCount(0, { timeout: 1000 });
    await expect(win.getByTestId(AGENTS_BUTTON)).toHaveCount(0, { timeout: 1000 });
    await expect(win.getByTestId(BAR_CONTROL)).toBeVisible();

    // AC12: both shortcuts are inert and leave the stored preference alone.
    const before = await storedDock(win);
    await win.keyboard.press(`${MOD}+j`);
    await win.keyboard.press(`${MOD}+Shift+a`);
    await win.waitForTimeout(600);
    await expect(win.getByTestId(DOCK)).toHaveCount(0);
    expect(await storedDock(win), 'AC12: stored metaide.agentsDockOpen unchanged').toBe(before);
    await expect(win.getByTestId(BAR_CONTROL), 'control: the app is still responsive').toBeVisible();

    // AC13: select the enabled project: button back, dock open exactly when the stored value is true.
    await selectRow(win, 'beta');
    await expect(win.getByTestId(AGENTS_BUTTON)).toBeVisible();
    const stored = await storedDock(win);
    await expect(win.getByTestId(DOCK)).toHaveCount(stored === 'true' ? 1 : 0);
    // control: the shortcut is live on an enabled project (it flips the dock and the stored value).
    await win.keyboard.press(`${MOD}+j`);
    await expect.poll(() => storedDock(win)).toBe(stored === 'true' ? 'false' : 'true');

    // Back on the disabled project it is hidden again; re-enabling it restores the button.
    await selectRow(win, 'alpha');
    await expect(win.getByTestId(AGENTS_BUTTON)).toHaveCount(0);
    await expect(win.getByTestId(BAR_CONTROL)).toBeVisible();
    await setChoice(win, alphaId, null);
    await expect(win.getByTestId(AGENTS_BUTTON)).toBeVisible();
  } finally {
    await h.close();
  }
});

/* ───────────────────────── Composer (AC14) ───────────────────────── */

test('AC14: a composer send (chat:append) to a disabled project is refused with the exact text and chat.jsonl is unchanged', async () => {
  const h = await launchWorld({ projects: ['alpha', 'beta'], firstLaunch: 'plain' });
  try {
    const alpha = await projectIdOf(h.win, 'alpha');
    const beta = await projectIdOf(h.win, 'beta');
    const post = (projectId: number, body: string) => invokeError(h.win, 'chat:append', { projectId, from: { agent: 'human', shell: 0 }, to: [{ agent: 'claude' }], body });

    expect(await post(alpha, 'before disable'), 'enabled send works').toBeNull();
    const before = chatFile(h.dir('alpha'));
    expect(before, 'seed: alpha has a chat.jsonl with the first message').toContain('before disable');

    await setChoice(h.win, alpha, 'off');
    const err = await post(alpha, 'while disabled');
    expect(err, 'refused').not.toBeNull();
    expect(err).toContain(OFF_REASON);
    expect(chatFile(h.dir('alpha')), 'chat.jsonl byte-identical').toBe(before);

    // positive control: another project in the same app still accepts a send
    expect(await post(beta, 'beta works')).toBeNull();
    expect(chatFile(h.dir('beta'))).toContain('beta works');

    // and after re-enable the same send to alpha goes through
    await setChoice(h.win, alpha, null);
    expect(await post(alpha, 'after enable')).toBeNull();
    expect(chatFile(h.dir('alpha'))).toContain('after enable');
    expect(chatFile(h.dir('alpha'))).not.toContain('while disabled');
  } finally {
    await h.close();
  }
});

/* ───────────────────────── Shells and tools (AC20, AC21, AC22, AC23, AC24) ───────────────────────── */

test('AC20/AC21/AC22/AC23/AC24: new shells in a disabled project get no bus env; a live tool call is refused with the exact text, then works after re-enable', async () => {
  const h = await launchWorld({ projects: ['alpha', 'beta'] });
  try {
    const win = h.win;
    await openProjectUi(win, 'alpha');
    const alpha = await projectIdOf(win, 'alpha');
    await widen(win, alpha, 0);
    await waitOut(win, alpha, 0, 'mock-claude ready');

    // Enabled baseline (positive controls for everything below).
    expect(await bus(win, alpha, 0, '/bus-env')).toMatch(/server=http:\/\/127\.0\.0\.1:\d+\/mcp\/claude token=present/);
    expect(await bus(win, alpha, 0, '/bus-send human first')).toMatch(/^BUS-RESULT sent/);
    await waitChat(win, alpha, 'first');
    const enabledPlain = await launchPlainShell(win, alpha);
    await waitPrompt(win, alpha, enabledPlain);
    expect(await shellVar(win, alpha, enabledPlain, 'METAIDE_BUS_TOKEN'), 'enabled plain shell has a token').not.toBe('');
    expect(await commandKind(win, alpha, enabledPlain, 'claude'), 'enabled plain shell has the bus function').toBe('function');

    await setChoice(win, alpha, 'off');

    // AC21: shell 0 still holds its token; every tool call is refused with the exact text and creates nothing.
    const reportsBefore = (mainLog(h.home).match(/\[feedback\] agent report ready/g) ?? []).length;
    expect(await bus(win, alpha, 0, '/bus-send human second')).toBe(`BUS-RESULT ${REFUSED_TEXT}`);
    expect(await bus(win, alpha, 0, '/bus-status refused status')).toBe(`BUS-RESULT ${REFUSED_TEXT}`);
    expect(await bus(win, alpha, 0, '/bus-report bug refused report')).toBe(`BUS-RESULT ${REFUSED_TEXT}`);
    expect(await bus(win, alpha, 0, '/bus-read 5')).toBe(`BUS-RESULT ${REFUSED_TEXT}`);
    expect(chatFile(h.dir('alpha'))).not.toContain('second');
    expect((mainLog(h.home).match(/\[feedback\] agent report ready/g) ?? []).length, 'no feedback report').toBe(reportsBefore);
    expect(JSON.stringify(await invoke(win, 'intent:list', { projectId: alpha }))).not.toContain('refused status');

    // AC20: a new plain shell has no METAIDE_BUS_* and no bus functions; a new launch-setting agent gets no server.
    const offPlain = await launchPlainShell(win, alpha);
    await waitPrompt(win, alpha, offPlain);
    for (const name of ['METAIDE_BUS_URL', 'METAIDE_BUS_TOKEN', 'METAIDE_BUS_ROOT']) {
      expect(await shellVar(win, alpha, offPlain, name), `${name} unset in the disabled project's new shell`).toBe('');
    }
    expect(await commandKind(win, alpha, offPlain, 'claude'), 'no bus function in the disabled project').not.toBe('function');
    const offAgent = await launchCliShell(win, alpha, [h.shims.claude]);
    await waitOut(win, alpha, offAgent, 'mock-claude ready');
    expect(await bus(win, alpha, offAgent, '/bus-env')).toBe('BUS-ENV plugin-dirs=0 server=none token=absent');

    // AC24: another project's shell is unaffected.
    await openProjectUi(win, 'beta');
    const beta = await projectIdOf(win, 'beta');
    await widen(win, beta, 0);
    await waitOut(win, beta, 0, 'mock-claude ready');
    expect(await bus(win, beta, 0, '/bus-env')).toMatch(/token=present/);
    expect(await bus(win, beta, 0, '/bus-send human beta ok')).toMatch(/^BUS-RESULT sent/);

    // AC22: re-enable; the same shell's next call succeeds with no action in the shell.
    await setChoice(win, alpha, null);
    expect(await bus(win, alpha, 0, '/bus-send human third')).toMatch(/^BUS-RESULT sent/);
    await waitChat(win, alpha, 'third');

    // AC23: the shell started while disabled stays tokenless; a shell started now gets the tools.
    expect(await shellVar(win, alpha, offPlain, 'METAIDE_BUS_TOKEN'), 'still tokenless after re-enable').toBe('');
    const newPlain = await launchPlainShell(win, alpha);
    await waitPrompt(win, alpha, newPlain);
    expect(await shellVar(win, alpha, newPlain, 'METAIDE_BUS_TOKEN')).not.toBe('');
  } finally {
    await h.close();
  }
});

/* ───────────────────────── Outbox files (AC16, AC17, AC18, AC19) ───────────────────────── */

test('AC16/AC18: outbox lines of a disabled project are ignored; after enable only lines appended later are processed', async () => {
  const h = await launchWorld({ projects: ['alpha', 'beta'], warm: true, firstLaunch: 'plain' });
  try {
    const alpha = await projectIdOf(h.win, 'alpha');
    const beta = await projectIdOf(h.win, 'beta');
    await setChoice(h.win, alpha, 'off');

    // Same lines into both projects: beta (enabled) is the positive control for the alpha negatives.
    appendOutboxTriple(h.dir('alpha'), 'alpha-off');
    appendOutboxTriple(h.dir('beta'), 'beta-ctl');
    await expect.poll(() => processed(h, beta, 'beta-ctl'), { timeout: 15_000, message: 'enabled project processes all three outbox files' }).toEqual(ALL_PROCESSED);
    await h.win.waitForTimeout(1500);
    expect(await processed(h, alpha, 'alpha-off'), 'AC16: nothing from the disabled project').toEqual(NONE_PROCESSED);
    expect(chatFile(h.dir('alpha')) ?? '').not.toContain('alpha-off');

    // AC18: enable at runtime. The old lines stay unprocessed; new lines are processed.
    await setChoice(h.win, alpha, null);
    appendOutboxTriple(h.dir('alpha'), 'alpha-on', 4);
    await expect.poll(() => processed(h, alpha, 'alpha-on'), { timeout: 15_000, message: 'lines appended after enable are processed' }).toEqual(ALL_PROCESSED);
    expect(await processed(h, alpha, 'alpha-off'), 'AC18: lines already in the file are not processed').toEqual(NONE_PROCESSED);
  } finally {
    await h.close();
  }
});

test('AC17: at start, agent chat creates no .metaide in a disabled project (and does in an enabled one)', async () => {
  let h = await launchWorld({ projects: ['fresh', 'kept'], firstLaunch: 'plain' });
  try {
    const kept = await projectIdOf(h.win, 'kept');
    await setIde(h.win, false);
    await setChoice(h.win, kept, 'on');
    // Seed: the runtime add may have created .metaide already; start from a project folder without one.
    for (const name of ['fresh', 'kept']) rmSync(join(h.dir(name), '.metaide'), { recursive: true, force: true });
    for (const name of ['fresh', 'kept']) expect(existsSync(join(h.dir(name), '.metaide')), `seed: ${name} has no .metaide before the restart`).toBe(false);

    h = await relaunch(h);
    expect(await getIde(h.win), 'seed: IDE switch is off after restart').toBe(false);
    // positive control: the project that is enabled by its own choice gets its folder at start
    await expect.poll(() => existsSync(join(h.dir('kept'), '.metaide')), { timeout: 15_000, message: 'enabled project gets .metaide at start' }).toBe(true);
    await h.win.waitForTimeout(1500);
    expect(existsSync(join(h.dir('fresh'), '.metaide')), 'AC17: no .metaide in the disabled project').toBe(false);
    expect(readdirSync(h.dir('fresh')).filter((n) => n.includes('outbox') || n === '.metaide')).toEqual([]);
  } finally {
    await h.close();
  }
});

test('AC19: a project added while metaIDE runs has its outbox lines processed when enabled, and ignored when added disabled', async () => {
  const h = await launchWorld({ projects: ['late'] }); // cold: `late` is discovered by the runtime roots:add
  const root2 = tempDir('metaide-chat-root2-');
  try {
    const late = await projectIdOf(h.win, 'late');
    await expect.poll(() => existsSync(join(h.dir('late'), '.metaide')), { timeout: 15_000, message: 'runtime-added project is watched (folder made)' }).toBe(true);
    appendOutboxTriple(h.dir('late'), 'late-on');
    await expect.poll(() => processed(h, late, 'late-on'), { timeout: 15_000, message: 'runtime-added enabled project processes outbox lines' }).toEqual(ALL_PROCESSED);

    // Added while disabled: lines ignored (positive control: the same project processes later lines once enabled).
    await setIde(h.win, false);
    seedRepo(join(root2, 'lateoff'));
    await invoke(h.win, 'roots:add', { path: root2 });
    const lateoff = await projectIdOf(h.win, 'lateoff');
    expect((await projectByName(h.win, 'lateoff')).config.agentChat ?? null).toBeNull();
    appendOutboxTriple(join(root2, 'lateoff'), 'lateoff-off');
    await h.win.waitForTimeout(1500);
    expect(await processed(h, lateoff, 'lateoff-off'), 'added disabled: ignored').toEqual(NONE_PROCESSED);
    await setChoice(h.win, lateoff, 'on');
    appendOutboxTriple(join(root2, 'lateoff'), 'lateoff-on', 4);
    await expect.poll(() => processed(h, lateoff, 'lateoff-on'), { timeout: 15_000 }).toEqual(ALL_PROCESSED);
    expect(await processed(h, lateoff, 'lateoff-off')).toEqual(NONE_PROCESSED);
  } finally {
    await h.close();
    rmSync(root2, { recursive: true, force: true });
  }
});

/* ───────────────────────── Old-block banner (AC30) ───────────────────────── */

test('AC30: a disabled project still gets the old-block removal offer, and Remove works as for an enabled one', async () => {
  const V4 = LEGACY_BLOCKS.find((b) => b.version === 4)!.text;
  const PREFIX = '# Project rules\n\nUse tabs.\n\n';
  if (!V4.startsWith('# metaide-chat-bus@v4\n')) throw new Error('seed: legacy v4 block fixture is not what the spec assumes');
  let h: BusApp = await launchWorld({
    projects: ['dis', 'ena'],
    projectFiles: { dis: { 'CLAUDE.md': PREFIX + V4 }, ena: { 'CLAUDE.md': PREFIX + V4 } },
    warm: true,
    firstLaunch: 'plain',
  });
  try {
    await setChoice(h.win, await projectIdOf(h.win, 'dis'), 'off');
    h = await relaunch(h); // offers are made at start
    const prompt = h.win.getByTestId('legacy-block-prompt');
    const seen: string[] = [];
    for (let i = 0; i < 4 && (await prompt.waitFor({ timeout: 10_000 }).then(() => true, () => false)); i++) {
      const text = (await prompt.textContent()) ?? '';
      const name = text.startsWith('dis: ') ? 'dis' : text.startsWith('ena: ') ? 'ena' : '';
      expect(name, `offer names a known project: ${text}`).not.toBe('');
      expect(text).toContain('CLAUDE.md still has the old metaIDE chat block');
      seen.push(name);
      // Remove for the disabled project (the AC), Keep for the enabled one.
      await prompt.getByRole('button', { name: name === 'dis' ? 'Remove' : 'Keep', exact: true }).click();
      await expect.poll(async () => ((await prompt.textContent({ timeout: 1000 }).catch(() => '')) ?? '').startsWith(`${name}: `) ? 'same' : 'next').toBe('next');
    }
    expect([...seen].sort(), 'both offered: the enabled project is the positive control').toEqual(['dis', 'ena']);
    await expect.poll(() => readFileSync(join(h.dir('dis'), 'CLAUDE.md'), 'utf8'), 'Remove strips only the block').toBe(PREFIX);
    expect(readFileSync(join(h.dir('ena'), 'CLAUDE.md'), 'utf8'), 'Keep leaves the file').toBe(PREFIX + V4);
  } finally {
    await h.close();
  }
});
