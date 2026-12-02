/**
 * Agent bus — Claude (plan §7 E2E `agent-bus-claude`). Real built app, real PTYs, real loopback MCP
 * service; the agent is scripts/mock-claude.mjs, which loads `--plugin-dir` exactly like Claude Code
 * (`.mcp.json` + PreToolUse hook) and speaks MCP 2026-07-28.
 *
 * ACs: 4 tools in the agent's list (launch setting and hand-typed); send_chat lands in the chat pane
 * attributed to the shell; set_status updates the badge, latest wins; two shells attributed separately;
 * instructions (≤15 lines) reach the agent; pre-approval covers exactly the four tools.
 */
import { test, expect } from '@playwright/test';
import {
  TOOL_NAMES, WINDOWS, bus, chatList, intentList, launchBus, launchCliShell, launchPlainShell, openAgentsPane,
  openProjectUi, projectIdOf, resolvedCommand, typeLine, waitChat, waitOut, waitPrompt, widen, type BusApp,
} from './helpers/agent-bus-harness';

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

let h: BusApp;
let pid: number;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  h = await launchBus({ projects: ['proj'], warm: true });
  await openProjectUi(h.win, 'proj');
  pid = await projectIdOf(h.win, 'proj');
  await widen(h.win, pid, 0);
  await waitOut(h.win, pid, 0, 'mock-claude ready');
});

test.afterAll(async () => { await h?.close(); });

test('launch-setting Claude gets the metaide server with a token and lists exactly the four tools', async () => {
  const env = await bus(h.win, pid, 0, '/bus-env');
  expect(env).toMatch(/^BUS-ENV plugin-dirs=1 server=http:\/\/127\.0\.0\.1:\d+\/mcp\/claude token=present$/);
  const tools = await bus(h.win, pid, 0, '/bus-tools');
  expect(tools.replace('BUS-TOOLS ', '').split(',').sort()).toEqual([...TOOL_NAMES].sort());
});

test('pre-approval hook allows exactly the four metaide tools and nothing else', async () => {
  for (const tool of TOOL_NAMES) expect(await bus(h.win, pid, 0, `/bus-allow ${tool}`)).toBe(`BUS-ALLOW ${tool} yes`);
  // negative cases, with the four "yes" above as positive control on the same matcher
  for (const other of ['Bash', 'send_chat_x', 'xsend_chat', 'delete_file']) {
    expect(await bus(h.win, pid, 0, `/bus-allow ${other}`)).toBe(`BUS-ALLOW ${other} no`);
  }
});

test('send_chat posts to the chat pane attributed to this shell and to claude', async () => {
  await openAgentsPane(h.win);
  const body = 'hello human from shell zero';
  const res = await bus(h.win, pid, 0, `/bus-send human ${body}`);
  expect(res).toMatch(/^BUS-RESULT sent \(id \S+\)$/);
  const entry = await waitChat(h.win, pid, body);
  expect(entry.from.agent).toBe('claude');
  expect(entry.from.shell).toBe(0);
  expect(entry.to).toEqual([{ agent: 'human' }]);
  const panel = h.win.getByTestId('agent-chat-panel');
  const row = panel.locator('div.text-sm', { hasText: body });
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(row).toContainText('@claude');
});

test('set_status updates the shell badge in the Agents pane and the latest call wins', async () => {
  await openAgentsPane(h.win);
  expect(await bus(h.win, pid, 0, '/bus-status writing the first draft')).toBe('BUS-RESULT status set');
  await expect.poll(async () => (await intentList(h.win, pid)).find((u) => u.shell === 0)?.text).toBe('writing the first draft');
  const bar = h.win.getByTestId('agent-chat-bar');
  await expect(bar).toContainText('writing the first draft', { timeout: 10_000 });
  expect(await bus(h.win, pid, 0, '/bus-status reviewing the tests')).toBe('BUS-RESULT status set');
  await expect(bar).toContainText('reviewing the tests', { timeout: 10_000 });
  await expect(bar).not.toContainText('writing the first draft');
  const updates = (await intentList(h.win, pid)).filter((u) => u.shell === 0);
  expect(updates).toHaveLength(1);
  expect(updates[0]).toMatchObject({ agent: 'claude', shell: 0, text: 'reviewing the tests' });
  // empty text is refused and leaves the badge alone
  const empty = await bus(h.win, pid, 0, '/bus-status ');
  expect(empty).toMatch(/refused: text is empty/);
  await expect(bar).toContainText('reviewing the tests');
});

test('a second launch-setting Claude shell is attributed to its own shell', async () => {
  const second = await launchCliShell(h.win, pid, [h.shims.claude], 'claude-2');
  expect(second).not.toBe(0);
  await waitOut(h.win, pid, second, 'mock-claude ready');
  expect(await bus(h.win, pid, second, '/bus-send human from the second shell')).toMatch(/^BUS-RESULT sent/);
  expect(await bus(h.win, pid, 0, '/bus-send human from the first shell again')).toMatch(/^BUS-RESULT sent/);
  const a = await waitChat(h.win, pid, 'from the second shell');
  const b = await waitChat(h.win, pid, 'from the first shell again');
  expect(a.from).toMatchObject({ agent: 'claude', shell: second });
  expect(b.from).toMatchObject({ agent: 'claude', shell: 0 });
  expect(await bus(h.win, pid, second, '/bus-status second shell busy')).toBe('BUS-RESULT status set');
  await expect.poll(async () => (await intentList(h.win, pid)).map((u) => `${u.shell}:${u.text}`).sort())
    .toEqual([`${second}:second shell busy`, '0:reviewing the tests'].sort());
});

test('the instructions reach the agent: at most 15 lines, chat line format, send_chat and the style rule', async () => {
  const block = await bus(h.win, pid, 0, '/bus-instructions');
  const text = block.replace(/^BUS-INSTRUCTIONS /, '');
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  expect(lines.length).toBeGreaterThan(3);
  expect(lines.length).toBeLessThanOrEqual(15);
  expect(text).toContain('[metaide-chat from=');
  expect(text).toContain('send_chat');
  expect(text).toContain('set_status');
  expect(text).toContain('read_chat');
  expect(text).toMatch(/lead with what a human would notice/i);
  expect(text).toMatch(/one or two sentences/i);
});

test('hand-typed claude in a plain zsh shell gets the same tools through the shell function', async () => {
  test.skip(WINDOWS, 'hand-typed agents get the tools only on macOS and Linux');
  const plain = await launchPlainShell(h.win, pid);
  await waitPrompt(h.win, pid, plain);
  expect(await resolvedCommand(h.win, pid, plain, 'claude'), 'fixture: the mock is the claude on PATH').toBe(h.shims.claude);
  await typeLine(h.win, pid, plain, 'claude');
  await waitOut(h.win, pid, plain, 'mock-claude ready');
  expect(await bus(h.win, pid, plain, '/bus-env')).toMatch(/^BUS-ENV plugin-dirs=1 server=http:\/\/127\.0\.0\.1:\d+\/mcp\/claude token=present$/);
  const tools = await bus(h.win, pid, plain, '/bus-tools');
  expect(tools.replace('BUS-TOOLS ', '').split(',').sort()).toEqual([...TOOL_NAMES].sort());
  expect(await bus(h.win, pid, plain, '/bus-send human typed by hand')).toMatch(/^BUS-RESULT sent/);
  const entry = await waitChat(h.win, pid, 'typed by hand');
  expect(entry.from).toMatchObject({ agent: 'claude', shell: plain });
  // all messages so far kept their own shells
  const shells = (await chatList(h.win, pid)).map((e) => e.from.shell);
  expect(new Set(shells).size).toBeGreaterThanOrEqual(3);
});

test('set_status also works in a project added during this session (no restart)', async () => {
  // A user adds a project and starts Claude in it without restarting metaIDE. The other tests use a
  // project that existed at app start (warm launch); this one is added to the running app.
  const fresh = await launchBus({ projects: ['added-later'] });
  try {
    await openProjectUi(fresh.win, 'added-later');
    const fpid = await projectIdOf(fresh.win, 'added-later');
    await widen(fresh.win, fpid, 0);
    await waitOut(fresh.win, fpid, 0, 'mock-claude ready');
    // positive control: the tools themselves work in this project
    expect(await bus(fresh.win, fpid, 0, '/bus-send human added later works')).toMatch(/^BUS-RESULT sent/);
    expect(await bus(fresh.win, fpid, 0, '/bus-status working in a new project')).toBe('BUS-RESULT status set');
    await expect.poll(async () => (await intentList(fresh.win, fpid)).find((u) => u.shell === 0)?.text).toBe('working in a new project');
  } finally {
    await fresh.close();
  }
});
