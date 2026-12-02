/**
 * Agent bus — identity and access (plan §7 E2E `agent-bus-identity`). Calls the real loopback service
 * directly with tokens read from real metaIDE shells, so every refusal is checked against a token that
 * provably worked a moment earlier (positive control).
 *
 * ACs: attribution comes from the shell, never from arguments; two shells are kept apart; a closed shell's
 * token, a token from before a restart, a made-up token and no token are refused and change nothing; same
 * machine only (Origin/Host gate, loopback bind).
 */
import { test, expect } from '@playwright/test';
import { networkInterfaces } from 'node:os';
import {
  callText, chatList, killShell, launchBus, launchPlainShell, mcp, projectIdOf, rawPost, relaunch, shellVar,
  waitPrompt, type BusApp, type HttpReply,
} from './helpers/agent-bus-harness';

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let h: BusApp;
let pid: number;
const opened: number[] = [];

async function plainCreds(app: BusApp, projectId: number): Promise<{ shell: number; url: string; token: string }> {
  const shell = await launchPlainShell(app.win, projectId);
  opened.push(shell);
  await waitPrompt(app.win, projectId, shell);
  const url = await shellVar(app.win, projectId, shell, 'METAIDE_BUS_URL');
  const token = await shellVar(app.win, projectId, shell, 'METAIDE_BUS_TOKEN');
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  return { shell, url, token };
}

const send = (url: string, token: string | null, body: string, extra: Record<string, unknown> = {}, family: 'claude' | 'codex' | 'opencode' = 'claude', headers: Record<string, string> = {}): Promise<HttpReply> =>
  mcp(url, family, token, 'tools/call', { name: 'send_chat', arguments: { to: [{ agent: 'human' }], body, ...extra } }, headers);

test.beforeAll(async () => {
  test.setTimeout(240_000);
  h = await launchBus({ projects: ['proj'], firstLaunch: 'plain' });
  pid = await projectIdOf(h.win, 'proj');
});

test.afterAll(async () => { await h?.close(); });

// the app caps live shells per project; close what each test opened
test.afterEach(async () => {
  for (const shell of opened.splice(0)) await killShell(h.win, pid, shell).catch(() => undefined);
});

test('two shells are attributed to their own shell; the family comes from the route; identity arguments are rejected', async () => {
  const a = await plainCreds(h, pid);
  const b = await plainCreds(h, pid);
  expect(a.token).not.toBe(b.token);
  expect(callText(await send(a.url, a.token, 'from shell a')).text).toMatch(/^sent/);
  expect(callText(await send(b.url, b.token, 'from shell b', {}, 'codex')).text).toMatch(/^sent/);
  const entries = await chatList(h.win, pid);
  expect(entries.find((e) => e.body === 'from shell a')!.from).toMatchObject({ agent: 'claude', shell: a.shell });
  expect(entries.find((e) => e.body === 'from shell b')!.from).toMatchObject({ agent: 'codex', shell: b.shell });

  // an agent that tries to claim another identity is refused outright, and nothing is posted
  for (const forged of [{ from: { agent: 'human', shell: 99 } }, { shell: b.shell }, { agent: 'codex' }, { project: 1 }, { projectId: 1 }]) {
    const res = callText(await send(a.url, a.token, `forged ${JSON.stringify(forged)}`, forged));
    expect(res.isError, JSON.stringify(forged)).toBe(true);
  }
  expect((await chatList(h.win, pid)).some((e) => e.body.startsWith('forged'))).toBe(false);
  // an unknown family route does not exist
  const r = await rawPost(`${a.url}/human`, '{}', { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' });
  expect(r.status).toBe(404);
});

test('a closed shell\'s token is refused (401) and changes nothing, while a live shell keeps working', async () => {
  const a = await plainCreds(h, pid);
  const b = await plainCreds(h, pid);
  expect(callText(await send(a.url, a.token, 'a before close')).text).toMatch(/^sent/);
  const killedAt = Date.now();
  await killShell(h.win, pid, a.shell);
  // poll with a read-only request (a mutating one would post during the window under test)
  let status = 0;
  while (Date.now() - killedAt < 10_000) {
    status = (await mcp(a.url, 'claude', a.token, 'tools/list')).status;
    if (status === 401) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(status).toBe(401);
  const latency = Date.now() - killedAt;
  test.info().annotations.push({ type: 'revoke-latency-ms', description: String(latency) });
  // revoked as the shell closes, not at the 3 s SIGKILL fallback (O1)
  expect(latency, 'token refused within ~1 s of closing the shell').toBeLessThan(1000);
  const refused = await send(a.url, a.token, 'a after close');
  expect(refused.status).toBe(401);
  expect(refused.body).toBe('{"error":"unauthorized"}');
  expect(refused.headers['www-authenticate']).toMatch(/^Bearer/);
  expect(callText(await send(b.url, b.token, 'b still works')).text).toMatch(/^sent/);
  const bodies = (await chatList(h.win, pid)).map((e) => e.body);
  expect(bodies).toContain('a before close');
  expect(bodies).toContain('b still works');
  expect(bodies.some((x) => x.startsWith('a after close'))).toBe(false);
});

test('made-up, malformed and missing tokens get the same generic 401', async () => {
  const live = await plainCreds(h, pid);
  const cases: Array<[string, Record<string, string>]> = [
    ['made up', { authorization: `Bearer ${'A'.repeat(43)}` }],
    ['live token with one char changed', { authorization: `Bearer ${live.token.slice(0, -1)}${live.token.endsWith('A') ? 'B' : 'A'}` }],
    ['basic scheme', { authorization: `Basic ${live.token}` }],
    ['empty bearer', { authorization: 'Bearer ' }],
  ];
  for (const [name, headers] of cases) {
    const res = await send(live.url, null, `bad ${name}`, {}, 'claude', headers);
    expect(res.status, name).toBe(401);
    expect(res.body, name).toBe('{"error":"unauthorized"}');
  }
  const none = await send(live.url, null, 'no token');
  expect(none.status).toBe(401);
  // positive control: the same request with the real token goes through
  expect((await send(live.url, live.token, 'good token')).status).toBe(200);
  expect((await chatList(h.win, pid)).some((e) => e.body.startsWith('bad ') || e.body === 'no token')).toBe(false);
});

test('same machine only: any Origin is 403, a foreign Host is 403, the port is not reachable off loopback', async () => {
  const live = await plainCreds(h, pid);
  for (const origin of ['http://evil.example', 'null', `http://127.0.0.1:${new URL(live.url).port}`]) {
    const res = await send(live.url, live.token, `origin ${origin}`, {}, 'claude', { origin });
    expect(res.status, origin).toBe(403);
  }
  const port = new URL(live.url).port;
  for (const host of ['evil.example', `evil.example:${port}`, `127.0.0.1.nip.io:${port}`]) {
    const res = await rawPost(`${live.url}/claude`, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }), {
      host, authorization: `Bearer ${live.token}`, 'content-type': 'application/json',
    });
    expect(res.status, host).toBe(403);
  }
  expect((await rawPost(`${live.url}/claude`, '', { authorization: `Bearer ${live.token}` }, 'GET')).status).toBe(405);
  // positive control for all of the above
  expect((await send(live.url, live.token, 'no origin, right host')).status).toBe(200);
  expect((await chatList(h.win, pid)).some((e) => e.body.startsWith('origin '))).toBe(false);

  const external = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  test.info().annotations.push({ type: 'external-ip', description: external ?? 'none (check skipped)' });
  if (external) {
    const err = await rawPost(`http://${external}:${port}/mcp/claude`, '{}', { authorization: `Bearer ${live.token}` }).then(() => null, (e: NodeJS.ErrnoException) => e.code);
    expect(err).toBe('ECONNREFUSED');
  }
});

test('after a metaIDE restart old tokens are refused and new shells work', async () => {
  const old = await plainCreds(h, pid);
  expect((await send(old.url, old.token, 'before restart')).status).toBe(200);
  h = await relaunch(h);
  pid = await projectIdOf(h.win, 'proj');
  const fresh = await plainCreds(h, pid);
  expect(fresh.token).not.toBe(old.token);
  // old token against the new service
  const stale = await send(fresh.url, old.token, 'old token after restart');
  expect(stale.status).toBe(401);
  // the old URL is gone or refuses too
  const oldUrl = await send(old.url, old.token, 'old url after restart').then((r) => r.status, (e: NodeJS.ErrnoException) => e.code);
  expect([401, 'ECONNREFUSED']).toContain(oldUrl);
  expect(callText(await send(fresh.url, fresh.token, 'after restart')).text).toMatch(/^sent/);
  const bodies = (await chatList(h.win, pid)).map((e) => e.body);
  expect(bodies).toContain('after restart');
  expect(bodies).not.toContain('old token after restart');
  expect(bodies).not.toContain('old url after restart');
});
