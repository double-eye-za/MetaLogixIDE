/**
 * Agent bus — routing (plan §7 E2E `agent-bus-routing`). Three launch-setting mock agents in one project:
 * Claude (shell 0, MCP 2026-07-28), Codex (legacy 2025-06-18 flow, SSE replies) and opencode (2026-07-28).
 *
 * ACs: send_chat delivers exactly like an outbox line (chat entry + `[metaide-chat …]` injection into each
 * addressed agent's shell, nobody else's); bodies over 8192 characters and empty bodies are refused;
 * read_chat returns this project's chat newest last, 20 by default, 1–100; report_issue shares the
 * 3-per-10-minutes-per-family budget with the feedback outbox and refuses over budget with a message.
 */
import { test, expect } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  bus, callText, chatList, headersWithin, invoke, launchBus, launchCliShell, launchPlainShell, mainLog, mcp, openProjectUi,
  projectIdOf, shellOut, shellVar, waitChat, waitOut, waitPrompt, widen, type BusApp,
} from './helpers/agent-bus-harness';

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let h: BusApp;
let pid: number;
let claude: number;
let codex: number;
let opencode: number;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  h = await launchBus({ projects: ['proj'], warm: true });
  await openProjectUi(h.win, 'proj');
  pid = await projectIdOf(h.win, 'proj');
  claude = 0;
  await widen(h.win, pid, claude);
  await waitOut(h.win, pid, claude, 'mock-claude ready');
  codex = await launchCliShell(h.win, pid, [h.shims.codex], 'codex');
  opencode = await launchCliShell(h.win, pid, [h.shims.opencode], 'opencode');
  await waitOut(h.win, pid, codex, 'mock-codex ready');
  await waitOut(h.win, pid, opencode, 'mock-opencode ready');
  // self-check of the fixture: every agent really is wired to the service before any routing assertion
  expect(await shellOut(h.win, pid, codex)).toMatch(/CODEX-BUS url=http:\/\/127\.0\.0\.1:\d+\/mcp\/codex token=present approval=approve/);
  expect(await shellOut(h.win, pid, opencode)).toMatch(/OPENCODE-BUS config=\S+opencode\.json standalone=yes server=http:\/\/127\.0\.0\.1:\d+\/mcp\/opencode token=present/);
  // the injector only targets shells it lists in the roster
  await expect.poll(async () => {
    const { rows } = await invoke<{ rows: Array<{ projectId: number; shell: number; agent: string }> }>(h.win, 'chat:roster', {});
    return rows.filter((r) => r.projectId === pid).map((r) => `${r.shell}:${r.agent}`).sort();
  }, { timeout: 15_000, message: 'roster lists the three agent shells' }).toEqual([`${claude}:claude`, `${codex}:codex`, `${opencode}:opencode`].sort());
});

test.afterAll(async () => { await h?.close(); });

const injected = (out: string, from: string, body: string): boolean =>
  out.split(/\r?\n/).some((l) => l.includes(`[metaide-chat from=@${from}`) && l.includes(body));

test('a send to codex is typed into the codex shell only, as a [metaide-chat …] line the agent reads', async () => {
  const body = 'can you review x.ts';
  expect(await bus(h.win, pid, claude, `/bus-send codex ${body}`)).toMatch(/^BUS-RESULT sent \(id \S+\)$/);
  const entry = await waitChat(h.win, pid, body);
  expect(entry.from).toMatchObject({ agent: 'claude', shell: claude });
  expect(entry.to).toEqual([{ agent: 'codex' }]);
  // the mock echoes what it read from stdin as `echo: …`, so this proves the agent process received it
  const out = await waitOut(h.win, pid, codex, new RegExp(`echo: .*\\[metaide-chat from=@claude\\S* reply=- \\] ${body}`));
  expect(injected(out, 'claude', body)).toBe(true);
  // not addressed: opencode and the sender itself get nothing (positive control: codex above)
  await h.win.waitForTimeout(500);
  expect(injected(await shellOut(h.win, pid, opencode), 'claude', body)).toBe(false);
  expect(injected(await shellOut(h.win, pid, claude), 'claude', body)).toBe(false);
});

test('codex (legacy protocol, SSE replies) answers claude, and a send to all reaches both other agents', async () => {
  expect(await bus(h.win, pid, codex, '/bus-send claude done with x.ts')).toMatch(/^BUS-RESULT sent/);
  await waitOut(h.win, pid, claude, /\[metaide-chat from=@codex\S* reply=- \] done with x\.ts/);
  expect((await waitChat(h.win, pid, 'done with x.ts')).from).toMatchObject({ agent: 'codex', shell: codex });

  expect(await bus(h.win, pid, opencode, '/bus-send all standup in five')).toMatch(/^BUS-RESULT sent/);
  await waitOut(h.win, pid, claude, /\[metaide-chat from=@opencode\S* reply=- \] standup in five/);
  await waitOut(h.win, pid, codex, /\[metaide-chat from=@opencode\S* reply=- \] standup in five/);
  await h.win.waitForTimeout(300);
  expect(injected(await shellOut(h.win, pid, opencode), 'opencode', 'standup in five')).toBe(false);
});

test('a send to human is logged for the pane and typed into no agent shell', async () => {
  const body = 'only for the human';
  expect(await bus(h.win, pid, codex, `/bus-send human ${body}`)).toMatch(/^BUS-RESULT sent/);
  await waitChat(h.win, pid, body);
  await h.win.waitForTimeout(500);
  for (const s of [claude, codex, opencode]) expect(injected(await shellOut(h.win, pid, s), 'codex', body)).toBe(false);
});

test('read_chat returns this project\'s chat oldest first, newest last: 20 by default, exactly n for 1..100', async () => {
  for (let i = 1; i <= 25; i++) {
    await invoke(h.win, 'chat:append', { projectId: pid, from: { agent: 'human', shell: 0 }, to: [], body: `history ${String(i).padStart(2, '0')}` });
  }
  await waitChat(h.win, pid, 'history 25');
  const expected = (await chatList(h.win, pid)).map((e) => e.body);

  const def = (await bus(h.win, pid, claude, '/bus-read')).replace(/^BUS-RESULT /, '').split('\n');
  expect(def).toHaveLength(20);
  expect(def.map((l) => l.replace(/^.*?: /, ''))).toEqual(expected.slice(-20));
  expect(def[19]).toMatch(/@human#0 → @all: history 25$/);

  const three = (await bus(h.win, pid, codex, '/bus-read 3')).replace(/^BUS-RESULT /, '').split('\n');
  expect(three.map((l) => l.replace(/^.*?: /, ''))).toEqual(['history 23', 'history 24', 'history 25']);
  const one = (await bus(h.win, pid, opencode, '/bus-read 1')).replace(/^BUS-RESULT /, '').split('\n');
  expect(one).toHaveLength(1);
  expect(one[0]).toMatch(/history 25$/);
  const hundred = (await bus(h.win, pid, claude, '/bus-read 100')).replace(/^BUS-RESULT /, '').split('\n');
  expect(hundred.length).toBe(Math.min(100, expected.length));

  // out of range: refused, and no chat content leaks into the reply
  for (const bad of ['0', '101', '-1']) {
    const reply = await bus(h.win, pid, claude, `/bus-read ${bad}`);
    expect(reply, `limit ${bad}`).not.toContain('history 25');
    expect(reply).toMatch(/BUS-(RESULT|ERROR)/);
  }
});

test('send_chat refuses an empty body and a body over 8192 characters, and stores nothing for them', async () => {
  // a long body cannot pass through a PTY line, so this calls the service directly with a real shell token
  const plain = await launchPlainShell(h.win, pid);
  await waitPrompt(h.win, pid, plain);
  const url = await shellVar(h.win, pid, plain, 'METAIDE_BUS_URL');
  const token = await shellVar(h.win, pid, plain, 'METAIDE_BUS_TOKEN');
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  const before = (await chatList(h.win, pid, 500)).length;
  const send = (body: string) => mcp(url, 'claude', token, 'tools/call', { name: 'send_chat', arguments: { to: [{ agent: 'human' }], body } });

  const ok = callText(await send('x'.repeat(8192)));
  expect(ok.isError).toBe(false);
  expect(ok.text).toMatch(/^sent \(id /);
  const over = callText(await send('y'.repeat(8193)));
  expect(over).toEqual({ text: 'refused: body over 8192 characters', isError: true });
  const empty = callText(await send('   '));
  expect(empty).toEqual({ text: 'refused: body is empty', isError: true });
  const after = await chatList(h.win, pid, 500);
  expect(after.length).toBe(before + 1);
  expect(after.some((e) => e.body.startsWith('yyyy'))).toBe(false);
  expect(after.at(-1)!.body).toBe('x'.repeat(8192));
  expect(after.at(-1)!.from).toMatchObject({ agent: 'claude', shell: plain });
});

test('report_issue: 3 per 10 minutes per family, refused over budget with a message; other families unaffected', async () => {
  for (const n of [1, 2, 3]) expect(await bus(h.win, pid, claude, `/bus-report bug claude report ${n}`)).toBe('BUS-RESULT reported');
  const refused = await bus(h.win, pid, claude, '/bus-report bug claude report 4');
  expect(refused).toMatch(/^BUS-RESULT refused: 3 reports per 10 minutes for claude; try again in ~\d+ min$/);
  // positive control: the budget is per family
  expect(await bus(h.win, pid, codex, '/bus-report idea codex idea 1')).toBe('BUS-RESULT reported');
});

test('report_issue shares one budget with the feedback outbox file', async () => {
  const outbox = join(h.dir('proj'), '.metaide', 'feedback-outbox.jsonl');
  mkdirSync(join(h.dir('proj'), '.metaide'), { recursive: true });
  const readyCount = () => (mainLog(h.home).match(/\[feedback\] agent report ready/g) ?? []).length;
  const before = readyCount();
  for (const n of [1, 2]) {
    appendFileSync(outbox, `${JSON.stringify({ type: 'bug', title: `outbox report ${n}`, from: { agent: 'opencode', shell: opencode } })}\n`);
  }
  await expect.poll(readyCount, { timeout: 15_000, message: 'two outbox reports accepted' }).toBe(before + 2);
  expect(await bus(h.win, pid, opencode, '/bus-report bug tool report 3')).toBe('BUS-RESULT reported');
  expect(await bus(h.win, pid, opencode, '/bus-report bug tool report 4')).toMatch(/^BUS-RESULT refused: 3 reports per 10 minutes for opencode/);
  // and the outbox now hits the same exhausted budget
  appendFileSync(outbox, `${JSON.stringify({ type: 'bug', title: 'outbox report 5', from: { agent: 'opencode', shell: opencode } })}\n`);
  await expect.poll(() => /\[feedback\] agent report rejected/.test(mainLog(h.home)), { timeout: 15_000 }).toBe(true);
  expect(readyCount()).toBe(before + 3);
});

test('a modern client\'s connect is not held up: discover does not advertise tools.listChanged, and subscriptions/listen still answers promptly', async () => {
  // Real Claude 2.1.332 and opencode 2.4.3 open subscriptions/listen while connecting when the server advertises
  // listChanged; an unanswered listen made them wait ~25 s and cancel (first real-agent smoke, B2).
  const plain = await launchPlainShell(h.win, pid);
  await waitPrompt(h.win, pid, plain);
  const url = await shellVar(h.win, pid, plain, 'METAIDE_BUS_URL');
  const token = await shellVar(h.win, pid, plain, 'METAIDE_BUS_TOKEN');
  const discover = await mcp(url, 'claude', token, 'server/discover');
  expect(discover.status).toBe(200);
  const tools = (discover.json as { result?: { capabilities?: { tools?: { listChanged?: boolean } } } }).result?.capabilities?.tools;
  expect(tools, 'discover still advertises the tools capability').toBeTruthy();
  expect(tools?.listChanged === true, 'discover must not advertise tools.listChanged').toBe(false);
  // positive control: an ordinary request answers well inside the window
  expect(await headersWithin(url, 'claude', token, 'tools/list', {}, 2000)).toMatchObject({ status: 200 });
  // a client that sends listen anyway must not hang
  const listen = await headersWithin(url, 'claude', token, 'subscriptions/listen', { notifications: { toolsListChanged: true } }, 2000);
  test.info().annotations.push({ type: 'listen-response', description: JSON.stringify(listen) });
  expect(listen, 'subscriptions/listen got no response headers within 2 s').not.toBeNull();
});
