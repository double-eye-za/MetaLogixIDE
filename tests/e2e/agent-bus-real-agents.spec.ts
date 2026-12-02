/**
 * Agent bus — OPT-IN real-agent smoke (plan §7 E2E; spike C1/C2, X1/X2, O1/O2 replayed against the real
 * service). Skipped unless METAIDE_E2E_REAL_AGENTS=1. Not for CI: it runs the installed `claude`, `codex`
 * and `opencode` headless against the user's real credentials (read-only use; this spec never writes
 * under ~/.claude, ~/.codex or ~/.config/opencode itself) and spends a few model calls.
 *
 * The app runs from the built dev bundle with an isolated HOME. Each agent is TYPED BY HAND into a plain
 * metaIDE bash shell, so the hand-typed path (shell functions) is what is exercised, with HOME switched
 * back to the real home for that shell only so the agent finds its login. cwd is a throwaway git repo.
 * No permission-bypass flag is ever passed. Every run is bounded by an in-shell 120 s watchdog, and the
 * spec refuses to start more than 15 runs.
 *
 * Proxied runs send the agent through a loopback recording proxy (helpers/agent-bus-proxy.ts) that
 * forwards to the real service unchanged, to capture what the real client sends (Mcp-Method / Mcp-Name on
 * tools/call, protocol era, SSE on Codex's legacy leg). Direct runs then repeat a call with no proxy.
 */
import { test, expect } from '@playwright/test';
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import {
  invoke, killShell, launchBus, launchPlainShell, projectIdOf, shellOut, shellVar, tempDir, typeLine, waitOut,
  waitPrompt, type BusApp,
} from './helpers/agent-bus-harness';
import { startRecordingProxy, type RecordingProxy } from './helpers/agent-bus-proxy';

const ENABLED = process.env.METAIDE_E2E_REAL_AGENTS === '1';
test.skip(!ENABLED, 'opt-in: set METAIDE_E2E_REAL_AGENTS=1 to run the installed agents');
test.skip(process.platform === 'win32', 'hand-typed path is macOS/Linux only');
// not serial: one agent failing must not hide the others' results (each worker restart relaunches the app)
test.setTimeout(240_000);

const MAX_RUNS = 15;
const REAL_HOME = userInfo().homedir;
/** Run budget survives worker restarts: one line per started agent run. Delete the file to reset. */
const RUN_LOG = process.env.METAIDE_E2E_REAL_RUN_LOG ?? join(tmpdir(), 'metaide-e2e-real-agent-runs.log');
const runsSoFar = (): number => (existsSync(RUN_LOG) ? readFileSync(RUN_LOG, 'utf8').split('\n').filter(Boolean).length : 0);
function startRun(label: string): void {
  if (runsSoFar() >= MAX_RUNS) throw new Error(`real-agent run budget (${MAX_RUNS}) used up; see ${RUN_LOG}`);
  appendFileSync(RUN_LOG, `${new Date().toISOString()} ${label}\n`);
}
let h: BusApp;
let pid: number;
let proxy: RecordingProxy;
let work: string;
let seed: string;
const results: Record<string, unknown> = {};

const FULL_PROMPT = [
  'This is an automated integration check of an MCP server named "metaide".',
  'If its tools are not visible yet, use tool search with "metaide" to find them.',
  'Do exactly this and nothing else. Do not run shell commands and do not edit files.',
  '1. Call the metaide read_chat tool with limit 3.',
  '2. Answer with exactly three lines:',
  'TOOLS: <comma-separated names of every tool the metaide server provides>',
  'CHAT: <the text read_chat returned, on one line>',
  'INSTR: <the exact sentence from the metaide server instructions that begins with "Call set_status">',
].join('\n');

const MINI_PROMPT = [
  'Call the read_chat tool of the MCP server named "metaide" with limit 1 (use tool search with "metaide" if needed).',
  'Do not run shell commands or edit files. Then answer with one line: CHAT: <the text it returned>.',
].join('\n');

const COMMANDS: Record<'claude' | 'codex' | 'opencode', (prompt: string) => string> = {
  claude: (p) => `claude -p "$(cat ${p})" --model haiku --output-format stream-json --verbose`,
  codex: (p) => `codex exec --json --skip-git-repo-check "$(cat ${p})"`,
  opencode: (p) => `opencode run --format json -m openai/gpt-5.6-luna "$(cat ${p})"`,
};

/** Types one bounded headless run into `shell`; returns exit code and the captured stdout/stderr. */
async function headless(shell: number, label: string, command: string): Promise<{ rc: number; out: string; err: string }> {
  startRun(label);
  const out = join(work, `${label}.out`);
  const err = join(work, `${label}.err`);
  const line = `${command} </dev/null >"${out}" 2>"${err}" & p=$!; ( sleep 120; kill -TERM -- -$p 2>/dev/null ) & w=$!; wait $p; echo "RC-${label}=$?"; kill -- -$w 2>/dev/null`;
  await typeLine(h.win, pid, shell, line);
  const screen = await waitOut(h.win, pid, shell, new RegExp(`^RC-${label}=\\d+`, 'm'), 135_000);
  const rc = Number(new RegExp(`^RC-${label}=(\\d+)`, 'm').exec(screen)![1]);
  return { rc, out: existsSync(out) ? readFileSync(out, 'utf8') : '', err: existsSync(err) ? readFileSync(err, 'utf8') : '' };
}

/** A plain metaIDE bash shell, HOME back to the real home, optionally routed through the proxy. */
async function agentShell(viaProxy: boolean): Promise<number> {
  const s = await launchPlainShell(h.win, pid);
  await waitPrompt(h.win, pid, s);
  expect(await shellVar(h.win, pid, s, 'METAIDE_BUS_TOKEN')).not.toBe('');
  await typeLine(h.win, pid, s, `export HOME=${REAL_HOME}${viaProxy ? `; export METAIDE_BUS_URL=${proxy.url}` : ''}; echo SHELL-READY`);
  await waitOut(h.win, pid, s, /^SHELL-READY/m);
  return s;
}

const jsonLines = (text: string): Array<Record<string, unknown>> =>
  text.split('\n').map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return null; } }).filter((x): x is Record<string, unknown> => x !== null);

function claudeFacts(out: string) {
  const L = jsonLines(out);
  const init = L.find((m) => m.subtype === 'init') as { mcp_servers?: Array<{ name: string; status: string }>; tools?: string[] } | undefined;
  const uses: string[] = [];
  const toolResults: Array<{ isError: boolean; text: string }> = [];
  for (const m of L) {
    const content = (m.message as { content?: Array<Record<string, unknown>> } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (m.type === 'assistant' && c.type === 'tool_use') uses.push(String(c.name));
      if (m.type === 'user' && c.type === 'tool_result') toolResults.push({ isError: c.is_error === true, text: JSON.stringify(c.content).slice(0, 300) });
    }
  }
  const result = L.find((m) => m.type === 'result') as { result?: string; is_error?: boolean } | undefined;
  return {
    servers: init?.mcp_servers?.filter((s) => /metaide/.test(s.name)),
    metaideTools: (init?.tools ?? []).filter((t) => /metaide/.test(t)),
    uses, toolResults, answer: result?.result ?? '',
  };
}

function codexFacts(out: string) {
  const L = jsonLines(out);
  const items = L.map((m) => m.item as Record<string, unknown> | undefined).filter(Boolean) as Array<Record<string, unknown>>;
  return {
    mcpCalls: items.filter((i) => i.type === 'mcp_tool_call').map((i) => ({ server: i.server, tool: i.tool, status: i.status, error: i.error, result: JSON.stringify(i.result ?? '').slice(0, 300) })),
    commands: items.filter((i) => i.type === 'command_execution').length,
    answer: items.filter((i) => i.type === 'agent_message').map((i) => String(i.text)).join('\n'),
    errors: L.filter((m) => /error|fail/.test(String(m.type))).map((m) => JSON.stringify(m).slice(0, 300)),
  };
}

function opencodeFacts(out: string) {
  const L = jsonLines(out);
  const tools = L.filter((m) => m.type === 'tool_use').map((m) => {
    const part = m.part as { tool?: string; state?: { status?: string; output?: string; error?: string } };
    return { tool: part.tool, status: part.state?.status, output: String(part.state?.output ?? part.state?.error ?? '').slice(0, 300) };
  });
  const answer = L.filter((m) => m.type === 'text').map((m) => String((m.part as { text?: string }).text ?? '')).join('\n');
  return { tools, answer, types: [...new Set(L.map((m) => String(m.type)))] };
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  work = tempDir('metaide-real-agents-');
  writeFileSync(join(work, 'full.txt'), FULL_PROMPT);
  writeFileSync(join(work, 'mini.txt'), MINI_PROMPT);
  h = await launchBus({ projects: ['smoke'], firstLaunch: 'plain', shell: 'bash', noShims: true, warm: true });
  pid = await projectIdOf(h.win, 'smoke');
  seed = `smoke seed ${Math.random().toString(36).slice(2, 8)}`;
  await invoke(h.win, 'chat:append', { projectId: pid, from: { agent: 'human', shell: 0 }, to: [], body: seed });
  const probe = await launchPlainShell(h.win, pid);
  await waitPrompt(h.win, pid, probe);
  const url = await shellVar(h.win, pid, probe, 'METAIDE_BUS_URL');
  await killShell(h.win, pid, probe);
  proxy = await startRecordingProxy(url);
  results.versions = 'claude 2.1.332, codex-cli 0.172.0, opencode 2.4.3 (checked before the run)';
});

test.afterAll(async () => {
  results.runs = runsSoFar();
  results.proxy = proxy?.records;
  if (work) writeFileSync(join(work, `results-${Date.now()}.json`), JSON.stringify(results, null, 2));
  test.info().annotations.push({ type: 'results-file', description: join(work ?? '', 'results.json') });
  console.log(`REAL-AGENT-RESULTS ${join(work ?? '', 'results.json')}`);
  await proxy?.close();
  await h?.close();
});

for (const family of ['claude', 'codex', 'opencode'] as const) {
  test(`${family}: lists the four metaide tools, gets the instructions, read_chat round-trip with no approval (proxied)`, async () => {
    const s = await agentShell(true);
    const before = proxy.records.length;
    const run = await headless(s, `${family}-full`, COMMANDS[family](join(work, 'full.txt')));
    const recs = proxy.records.slice(before).filter((r) => r.path.endsWith(`/${family}`));
    const facts = family === 'claude' ? claudeFacts(run.out) : family === 'codex' ? codexFacts(run.out) : opencodeFacts(run.out);
    results[`${family}-full`] = { rc: run.rc, facts, stderrTail: run.err.slice(-800), requests: recs };
    await killShell(h.win, pid, s);

    expect(run.rc, `${family} exit code; stderr: ${run.err.slice(-500)}`).toBe(0);
    // the service listed exactly the four tools to this client
    const list = recs.find((r) => r.rpcMethod === 'tools/list' && r.status === 200);
    expect(list?.summary.split(',').sort(), 'tools/list answered with the four tools').toEqual(['read_chat', 'report_issue', 'send_chat', 'set_status']);
    // one tools/call read_chat accepted, carrying the seeded chat
    const call = recs.find((r) => r.rpcMethod === 'tools/call' && r.toolName === 'read_chat');
    expect(call, 'a read_chat tools/call reached the service').toBeTruthy();
    expect(call!.status).toBe(200);
    expect(call!.summary).toContain(seed);
    expect(call!.summary.startsWith('isError')).toBe(false);
    // the agent got the instructions (asserted on instruction text, no nonce) and the chat
    const answer = (facts as { answer: string }).answer;
    expect(answer, 'answer quotes the set_status instruction').toMatch(/current task shifts/i);
    expect(answer).toContain(seed);
    if (family === 'codex') {
      expect(call!.contentType ?? '', 'legacy leg answers SSE').toMatch(/^text\/event-stream/);
      expect((facts as ReturnType<typeof codexFacts>).mcpCalls.some((c) => c.tool === 'read_chat' && c.status === 'completed')).toBe(true);
    }
    if (family === 'claude') {
      const f = facts as ReturnType<typeof claudeFacts>;
      // the init event can report the plugin server as still "pending"; the call above proves it connected
      expect(f.servers?.length).toBe(1);
      expect(f.toolResults.some((r) => !r.isError && r.text.includes(seed))).toBe(true);
    }
  });
}

for (const family of ['claude', 'codex', 'opencode'] as const) {
  test(`${family}: read_chat straight against the real service (no proxy)`, async () => {
    const s = await agentShell(false);
    const run = await headless(s, `${family}-direct`, COMMANDS[family](join(work, 'mini.txt')));
    const facts = family === 'claude' ? claudeFacts(run.out) : family === 'codex' ? codexFacts(run.out) : opencodeFacts(run.out);
    results[`${family}-direct`] = { rc: run.rc, facts, stderrTail: run.err.slice(-800) };
    await killShell(h.win, pid, s);
    expect(run.rc, `stderr: ${run.err.slice(-500)}`).toBe(0);
    expect((facts as { answer: string }).answer).toContain(seed);
  });
}

test('S5: interactive opencode (TUI, no subcommand) typed by hand reaches the service', async () => {
  const s = await agentShell(true);
  startRun('S5-opencode-tui');
  const before = proxy.records.length;
  await typeLine(h.win, pid, s, 'opencode');
  await expect.poll(() => proxy.records.slice(before).filter((r) => r.path.endsWith('/opencode') && r.status === 200).map((r) => r.rpcMethod), { timeout: 90_000 })
    .toContain('tools/list');
  results.S5 = { requests: proxy.records.slice(before) };
  await killShell(h.win, pid, s);
});

for (const family of ['claude', 'codex'] as const) {
  test(`S7: interactive ${family} calls read_chat with no approval prompt`, async () => {
    const s = await agentShell(true);
    startRun(`S7-${family}`);
    const before = proxy.records.length;
    const cmd = family === 'claude'
      ? `claude --model haiku "$(cat ${join(work, 'mini.txt')})"`
      : `codex "$(cat ${join(work, 'mini.txt')})"`;
    await typeLine(h.win, pid, s, cmd);
    const deadline = Date.now() + 110_000;
    let outcome = 'timeout';
    let screen = '';
    while (Date.now() < deadline) {
      await h.win.waitForTimeout(2000);
      screen = await shellOut(h.win, pid, s);
      const called = proxy.records.slice(before).some((r) => r.rpcMethod === 'tools/call' && r.toolName === 'read_chat' && r.status === 200);
      if (/trust\s*(the\s*files\s*in\s*)?this\s*folder|Do\s*you\s*trust|Is\s*this\s*a\s*project\s*you\s*created/i.test(screen)) { outcome = 'trust-dialog'; break; }
      if (/Do you want to (proceed|allow)|Allow (this|the) (tool|MCP)|approve this/i.test(screen) && !called) { outcome = 'approval-prompt'; break; }
      if (called && screen.includes(seed)) { outcome = 'called-no-prompt'; break; }
    }
    results[`S7-${family}`] = { outcome, screenTail: screen.slice(-1500), requests: proxy.records.slice(before) };
    await killShell(h.win, pid, s);
    // A trust dialog would need accepting, which writes the agent's own config: not done here (reported NOT RUN).
    test.skip(outcome === 'trust-dialog', `${family} showed its folder-trust dialog; accepting it would write the user's agent config`);
    expect(outcome).toBe('called-no-prompt');
  });
}
