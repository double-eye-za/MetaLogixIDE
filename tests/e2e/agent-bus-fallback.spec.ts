/**
 * Agent bus — fallback (plan §7 E2E `agent-bus-fallback`).
 *
 * ACs: the `.metaide/chat-outbox.jsonl`, `intent-outbox.jsonl` and `feedback-outbox.jsonl` files keep
 * working as before; if the tool service cannot start (`METAIDE_AGENT_BUS_FAIL=1`), shells and agents still
 * start normally, the outbox files still work, and the failure is logged.
 */
import { test, expect } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  WINDOWS, bus, commandKind, intentList, launchBus, launchPlainShell, mainLog, openProjectUi, projectIdOf,
  resolvedCommand, shellVar, typeLine, waitChat, waitOut, waitPrompt, widen, type BusApp,
} from './helpers/agent-bus-harness';

test.setTimeout(300_000);

/** Writes one line to each outbox and checks the chat entry, the badge and the accepted report. */
async function outboxesWork(h: BusApp, pid: number, tag: string): Promise<void> {
  const dir = join(h.dir('proj'), '.metaide');
  mkdirSync(dir, { recursive: true });
  const ready = () => (mainLog(h.home).match(new RegExp(`\\[feedback\\] agent report ready.*outbox ${tag}`, 'g')) ?? []).length;
  appendFileSync(join(dir, 'chat-outbox.jsonl'), `${JSON.stringify({ from: { agent: 'codex', shell: 3 }, to: [{ agent: 'human' }], body: `outbox chat ${tag}` })}\n`);
  appendFileSync(join(dir, 'intent-outbox.jsonl'), `${JSON.stringify({ from: { agent: 'codex', shell: 3 }, text: `outbox badge ${tag}` })}\n`);
  appendFileSync(join(dir, 'feedback-outbox.jsonl'), `${JSON.stringify({ type: 'idea', title: `outbox ${tag}`, from: { agent: 'codex', shell: 3 } })}\n`);
  const entry = await waitChat(h.win, pid, `outbox chat ${tag}`);
  expect(entry.from).toMatchObject({ agent: 'codex', shell: 3 });
  await expect.poll(async () => (await intentList(h.win, pid)).find((u) => u.agent === 'codex' && u.shell === 3)?.text, { timeout: 10_000 }).toBe(`outbox badge ${tag}`);
  await expect.poll(ready, { timeout: 15_000, message: 'feedback outbox line accepted' }).toBe(1);
}

test('with the service up, the three outbox files still work next to the tools', async () => {
  const h = await launchBus({ projects: ['proj'], warm: true });
  try {
    await openProjectUi(h.win, 'proj');
    const pid = await projectIdOf(h.win, 'proj');
    await widen(h.win, pid, 0);
    await waitOut(h.win, pid, 0, 'mock-claude ready');
    // positive control for the failure case below: here the bus is up and wired
    expect(await bus(h.win, pid, 0, '/bus-env')).toMatch(/server=http:\/\/127\.0\.0\.1:\d+\/mcp\/claude token=present/);
    await outboxesWork(h, pid, 'up');
    expect(mainLog(h.home)).toMatch(/\[agent-bus\] started/);
  } finally {
    await h.close();
  }
});

test('METAIDE_AGENT_BUS_FAIL=1: shells and agents start normally without tools, outboxes work, failure logged', async () => {
  const h = await launchBus({ projects: ['proj'], warm: true, env: { METAIDE_AGENT_BUS_FAIL: '1' } });
  try {
    await openProjectUi(h.win, 'proj');
    const pid = await projectIdOf(h.win, 'proj');
    await widen(h.win, pid, 0);
    // the launch-setting agent starts and simply has no metaide server
    await waitOut(h.win, pid, 0, 'mock-claude ready');
    expect(await bus(h.win, pid, 0, '/bus-env')).toBe('BUS-ENV plugin-dirs=0 server=none token=absent');
    expect(await bus(h.win, pid, 0, '/bus-tools')).toBe('BUS-ERROR no metaide server configured');

    // a plain shell starts with the user's rc and no bus environment or functions
    const plain = await launchPlainShell(h.win, pid);
    await waitPrompt(h.win, pid, plain);
    for (const v of ['METAIDE_BUS_URL', 'METAIDE_BUS_TOKEN', 'METAIDE_BUS_ROOT', 'ZDOTDIR']) expect(await shellVar(h.win, pid, plain, v), v).toBe('');
    if (!WINDOWS) {
      expect(await commandKind(h.win, pid, plain, 'codex')).toBe('file');
      expect(await resolvedCommand(h.win, pid, plain, 'codex')).toBe(h.shims.codex);
      await typeLine(h.win, pid, plain, 'codex');
      const out = await waitOut(h.win, pid, plain, /CODEX-BUS .*/);
      expect(out).toContain('CODEX-ARGV []');
      expect(out).toContain('CODEX-BUS url=none token=absent');
    }

    await outboxesWork(h, pid, 'down');
    expect(mainLog(h.home)).toMatch(/\[agent-bus\] not started.*METAIDE_AGENT_BUS_FAIL=1/);
    expect(mainLog(h.home)).not.toMatch(/\[agent-bus\] started/);
  } finally {
    await h.close();
  }
});
