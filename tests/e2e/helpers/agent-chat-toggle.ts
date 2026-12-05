/**
 * Helpers for the agent chat on/off switch E2E suite (tests/e2e/agent-chat-toggle.spec.ts).
 *
 * Built on the agent-bus harness (real Electron main, real SQLite settings repo, real PTYs, mock agent
 * shims, one git repo per project). Every seeded-state assumption is asserted at seed time with a message
 * naming the cause, so a wrong belief fails loudly instead of passing as a stale comment.
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Project } from '../../../src/shared/types';
import { AGENT_CHAT_COPY, AGENT_CHAT_SETTING, AGENT_CHAT_TESTIDS } from '../../../src/renderer/agent-chat-contract';
import type { Api } from './claude-harness';
import { openSettingsTab } from './settings-nav';
import {
  chatList, intentList, invoke, launchBus, mainLog, projectIdOf, type BusApp, type BusLaunchOptions,
} from './agent-bus-harness';

export { AGENT_CHAT_COPY, AGENT_CHAT_SETTING, AGENT_CHAT_TESTIDS };

/** Literal on purpose (not imported): a drift of the refusal text must fail here. */
export const OFF_REASON = 'agent chat is off for this project';
export const REFUSED_TEXT = `refused: ${OFF_REASON}`;

export type Choice = 'on' | 'off' | null;

/* ───────────────────────── launch + seed ───────────────────────── */

/**
 * Launches the real app (mock claude as the launch-setting agent by default) and asserts the world the
 * specs assume: the projects are registered, the IDE switch is at its default (on) and no project has a
 * stored choice.
 */
export async function launchWorld(opts: BusLaunchOptions): Promise<BusApp> {
  const h = await launchBus({ firstLaunch: 'claude', ...opts });
  try {
    await expectFreshDefaults(h.win, opts.projects);
  } catch (error) {
    await h.close();
    throw error;
  }
  return h;
}

export async function expectFreshDefaults(win: Page, names: string[]): Promise<void> {
  expect(await getIde(win), 'seed: a fresh profile must default agent_chat_enabled to true (AC1)').toBe(true);
  for (const name of names) {
    const p = await projectIdOf(win, name).then(() => projectByName(win, name));
    expect(p.config.agentChat ?? null, `seed: ${name} must start with no stored agent chat choice (AC4)`).toBeNull();
  }
}

export async function projectByName(win: Page, name: string): Promise<Project> {
  const { projects } = await invoke<{ projects: Project[] }>(win, 'projects:list');
  const p = projects.find((x) => x.name === name);
  if (!p) throw new Error(`seed: project ${name} is not registered`);
  return p;
}

export async function getIde(win: Page): Promise<unknown> {
  return (await invoke<{ value: unknown }>(win, 'settings:get', { key: AGENT_CHAT_SETTING })).value;
}

/** Writes the IDE switch (any value, including a non-boolean) and checks the repository kept it as given. */
export async function setIde(win: Page, value: unknown): Promise<void> {
  await invoke(win, 'settings:set', { key: AGENT_CHAT_SETTING, value });
  expect(await getIde(win), `seed: settings:set must store ${JSON.stringify(value)} unchanged (resolver, not the repo, normalises it, AC3)`).toEqual(value);
}

/** Saves a project's choice through the real `projects:set-agent-chat` channel and checks the stored config. */
export async function setChoice(win: Page, projectId: number, choice: Choice): Promise<void> {
  await invoke(win, 'projects:set-agent-chat', { projectId, choice });
  const { projects } = await invoke<{ projects: Project[] }>(win, 'projects:list');
  const stored = projects.find((p) => p.id === projectId)?.config.agentChat ?? null;
  expect(stored, `seed: project ${projectId} choice persisted through projects:set-agent-chat`).toBe(choice);
}

/** Plants a raw `config_json.agentChat` value (e.g. a non-choice string) and checks it was stored as given. */
export async function seedRawChoice(win: Page, name: string, raw: unknown): Promise<void> {
  const p = await projectByName(win, name);
  await invoke(win, 'projects:update-config', { id: p.id, config: { ...p.config, agentChat: raw } });
  const stored = (await projectByName(win, name)).config.agentChat as unknown;
  expect(stored, `seed: ${name}.config.agentChat must hold ${JSON.stringify(raw)} (AC3 needs a stored non-choice value)`).toEqual(raw);
}

/** The error message of an invoke that is expected to reject, or null when it resolved. */
export async function invokeError(win: Page, channel: string, request: unknown): Promise<string | null> {
  return win.evaluate(async ({ c, r }) => {
    try {
      await (window as unknown as { api: Api }).api.invoke(c, r);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, { c: channel, r: request });
}

/** Makes the next call of an IPC channel reject with `message`; the real handler is restored right after. */
export async function failNextInvoke(app: ElectronApplication, channel: string, message: string): Promise<void> {
  await app.evaluate(({ ipcMain }, args) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, (event: unknown, request: unknown) => unknown> })._invokeHandlers;
    if (!(handlers instanceof Map)) throw new Error('test setup: Electron invoke-handler map unavailable');
    const original = handlers.get(args.channel);
    if (typeof original !== 'function') throw new Error(`test setup: missing ${args.channel} handler`);
    handlers.set(args.channel, () => {
      handlers.set(args.channel, original);
      throw new Error(args.message);
    });
  }, { channel, message });
}

/* ───────────────────────── files ───────────────────────── */

/** Raw bytes of `.metaide/chat.jsonl`, or null when it does not exist. */
export function chatFile(dir: string): string | null {
  const p = join(dir, '.metaide', 'chat.jsonl');
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

const SHELL = 3;

/** Appends one line to each of the three outbox files in the documented line shapes. Tag shows up in every payload. */
export function appendOutboxTriple(dir: string, tag: string, shell = SHELL): void {
  const meta = join(dir, '.metaide');
  mkdirSync(meta, { recursive: true });
  const line = (o: unknown): string => `${JSON.stringify(o)}\n`;
  appendFileSync(join(meta, 'chat-outbox.jsonl'), line({ from: { agent: 'codex', shell }, to: [{ agent: 'human' }], body: `outbox chat ${tag}` }));
  appendFileSync(join(meta, 'intent-outbox.jsonl'), line({ from: { agent: 'codex', shell }, text: `outbox badge ${tag}` }));
  appendFileSync(join(meta, 'feedback-outbox.jsonl'), line({ type: 'idea', title: `outbox ${tag}`, from: { agent: 'codex', shell } }));
}

export interface Processed { chat: boolean; intent: boolean; feedback: boolean }

/** What the app made of the lines `appendOutboxTriple` wrote for `tag`. */
export async function processed(h: BusApp, projectId: number, tag: string): Promise<Processed> {
  return {
    chat: (await chatList(h.win, projectId, 500)).some((e) => e.body === `outbox chat ${tag}`),
    intent: (await intentList(h.win, projectId)).some((u) => u.text === `outbox badge ${tag}`),
    feedback: new RegExp(`\\[feedback\\] agent report ready.*outbox ${tag}`).test(mainLog(h.home)),
  };
}

export const ALL_PROCESSED: Processed = { chat: true, intent: true, feedback: true };
export const NONE_PROCESSED: Processed = { chat: false, intent: false, feedback: false };

/* ───────────────────────── UI ───────────────────────── */

export const DOCK = 'agents-dock';
export const AGENTS_BUTTON = 'ab-agents';
/** A sibling ActivityBar button that is always rendered: the positive control for "Agents button is gone". */
export const BAR_CONTROL = 'ab-tasks';
export const DOCK_KEY = 'metaide.agentsDockOpen';
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

export const storedDock = (win: Page): Promise<string | null> => win.evaluate((k) => localStorage.getItem(k), DOCK_KEY);

/** Selects a project from the sidebar without waiting for a terminal (works from any main tab). */
export async function selectRow(win: Page, name: string): Promise<void> {
  const row = win.locator('[data-testid="project-row"]').filter({ has: win.getByText(name, { exact: true }) }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click();
  await expect.poll(() => win.title(), { timeout: 10_000 }).toBe(`${name} — MetaLogix IDE`);
}

/** Opens Settings on the Agents tab (the Agent chat and activity switches moved there; the name is kept for callers). */
export async function openSettingsAgents(win: Page): Promise<void> {
  const dialog = await openSettingsTab(win, 'Agents');
  await expect(dialog.getByTestId(AGENT_CHAT_TESTIDS.ideToggle)).toBeVisible();
}

export const openSettingsGeneral = openSettingsAgents;

export async function closeSettings(win: Page): Promise<void> {
  await win.getByTestId('settings-done').click();
  await expect(win.getByTestId('settings-modal')).toBeHidden();
}

export const ideSwitch = (win: Page) => win.getByRole('dialog', { name: 'Settings' }).getByTestId(AGENT_CHAT_TESTIDS.ideToggle);
export const ideNotice = (win: Page) => win.getByTestId(AGENT_CHAT_TESTIDS.ideNotice);

/** Opens the local project settings tab of an already selected project. */
export async function openProjectSettings(win: Page): Promise<void> {
  await win.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(projectSelect(win)).toBeVisible();
}

export async function leaveProjectSettings(win: Page): Promise<void> {
  await win.getByRole('button', { name: 'Shell', exact: true }).click();
  await expect(projectSelect(win)).toHaveCount(0);
}

export const projectSelect = (win: Page) => win.getByTestId(AGENT_CHAT_TESTIDS.projectSelect);
export const projectNotice = (win: Page) => win.getByTestId(AGENT_CHAT_TESTIDS.projectNotice);
export const projectError = (win: Page) => win.getByTestId(AGENT_CHAT_TESTIDS.projectError);
export const displayedChoice = (win: Page): Promise<string> => projectSelect(win).locator('option:checked').innerText();
export const optionLabels = (win: Page): Promise<string[]> => projectSelect(win).locator('option').allInnerTexts();

/** Counts of the dock and the Agents button, plus the always-present sibling button as control. */
export async function dockView(win: Page): Promise<{ dock: number; button: number; control: number }> {
  return {
    dock: await win.getByTestId(DOCK).count(),
    button: await win.getByTestId(AGENTS_BUTTON).count(),
    control: await win.getByTestId(BAR_CONTROL).count(),
  };
}
