/**
 * The mock agent CLIs (scripts/mock-{claude,codex,opencode}.mjs) driven through the real bus decorator
 * and the real generated plugin/config files, against a loopback fake MCP server. Proves the mocks
 * pick up exactly what the decorator hands them (argv, env, files) and reach the tools, so the E2E
 * suite can rely on them. Spawns `node` children and binds 127.0.0.1 only; no real agent runs.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBusDecorator } from '@main/agent-bus/bus-decorator';
import { writeBusFiles } from '@main/agent-bus/files';
import { busPaths, TOOL_NAMES, type AgentBusHandle, type BusPaths } from '@main/agent-bus/contract';
import type { ResolvedLaunch } from '@main/domain/launch';

const TOKEN = 'mock-agents-token-0123456789';
const INSTRUCTIONS = 'MOCK-INSTRUCTIONS line one\nline two';
const SCRIPTS = resolve(__dirname, '../../../../scripts');

interface Seen { path: string; auth: string | undefined; version: string | undefined; method: string; params: Record<string, unknown> | undefined }

const seen: Seen[] = [];
let server: Server;
let baseUrl = '';
let home = '';
let paths: BusPaths;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok) => {
    let data = '';
    req.on('data', (c: Buffer) => { data += c.toString(); });
    req.on('end', () => ok(data));
  });
}

function reply(method: string, params: Record<string, unknown> | undefined): unknown {
  switch (method) {
    case 'initialize': return { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'metaide', version: '1' }, instructions: INSTRUCTIONS };
    case 'server/discover': return { resultType: 'complete', instructions: INSTRUCTIONS };
    case 'tools/list': return { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [...TOOL_NAMES, 'decoy'].map((name) => ({ name })) };
    case 'tools/call': return { resultType: 'complete', content: [{ type: 'text', text: `called ${String(params?.name)} ${JSON.stringify(params?.arguments)}` }] };
    default: return {};
  }
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = JSON.parse(await readBody(req)) as { id?: number; method: string; params?: Record<string, unknown> };
    const auth = req.headers.authorization;
    seen.push({ path: req.url ?? '', auth, version: req.headers['mcp-protocol-version'] as string | undefined, method: body.method, params: body.params });
    if (auth !== `Bearer ${TOKEN}`) { res.writeHead(401).end('{}'); return; }
    if (body.id === undefined) { res.writeHead(202).end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: reply(body.method, body.params) }));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/mcp`;
  home = mkdtempSync(join(tmpdir(), 'a2-mock-agents-'));
  paths = busPaths(home);
  await writeBusFiles(paths, { platform: 'linux', shellFiles: () => [] });
});

afterAll(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  rmSync(home, { recursive: true, force: true });
});

function decorated(argv: string[], env: Record<string, string> = {}, token = TOKEN): ResolvedLaunch {
  const handle: AgentBusHandle = {
    paths, baseUrl: () => baseUrl, issue: () => ({ token, shellId: 's1' }), skipFilePath: () => null, stop: async () => {},
  };
  const decorate = createBusDecorator({ handle: () => handle, shellIntegrationEnabled: () => false, rewriteShell: (l) => l, platform: 'linux', inheritedEnv: () => ({}) });
  return decorate(1, 0, { argv, env, cwd: home, variant: 'first' });
}

function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('METAIDE_') && k !== 'OPENCODE_CONFIG') env[k] = v;
  return env;
}

/** Runs a mock: `launch.argv[0]` names the script; one command at a time, each awaited by its reply marker. */
class Mock {
  private out = '';
  private readonly child: ChildProcessWithoutNullStreams;

  constructor(launch: ResolvedLaunch) {
    const script = join(SCRIPTS, `mock-${launch.argv[0]}.mjs`);
    this.child = spawn(process.execPath, [script, ...launch.argv.slice(1)], { env: { ...cleanEnv(), ...launch.env, ELECTRON_RUN_AS_NODE: '1' } });
    this.child.stdout.on('data', (c: Buffer) => { this.out += c.toString(); });
  }

  async until(re: RegExp, from = 0): Promise<string> {
    for (let i = 0; i < 200; i += 1) {
      const m = re.exec(this.out.slice(from));
      if (m) return m[0];
      await new Promise((ok) => setTimeout(ok, 10));
    }
    throw new Error(`timeout waiting for ${re} in:\n${this.out}`);
  }

  async send(line: string, re = /(BUS-[A-Z]+[^\n]*(\n(?!> )[^\n]*)*)\n> /): Promise<string> {
    const from = this.out.length;
    this.child.stdin.write(`${line}\n`);
    return (await this.until(re, from)).replace(/\n> $/, '');
  }

  text(): string { return this.out; }

  stop(): void { this.child.kill(); }
}

describe('mock-claude with the decorated launch', () => {
  it('loads the generated plugin, lists the tools, prints the instructions, calls send_chat and read_chat', async () => {
    seen.length = 0;
    const launch = decorated(['claude', '--continue']);
    const m = new Mock(launch);
    try {
      await m.until(/mock-claude resumed/);
      expect(await m.send('/bus-env')).toBe(`BUS-ENV plugin-dirs=1 server=${baseUrl}/claude token=present`);
      expect(await m.send('/bus-tools')).toBe(`BUS-TOOLS ${[...TOOL_NAMES, 'decoy'].join(',')}`);
      expect(await m.send('/bus-instructions')).toBe(`BUS-INSTRUCTIONS-BEGIN\n${INSTRUCTIONS}\nBUS-INSTRUCTIONS-END`);
      expect(await m.send('/bus-send codex hello there')).toBe('BUS-RESULT called send_chat {"to":[{"agent":"codex"}],"body":"hello there"}');
      expect(await m.send('/bus-read 5')).toBe('BUS-RESULT called read_chat {"limit":5}');
      const claudeCalls = seen.filter((s) => s.path === '/mcp/claude');
      expect(claudeCalls.map((s) => s.method)).toEqual(['tools/list', 'server/discover', 'tools/call', 'tools/call']);
      expect(claudeCalls.every((s) => s.auth === `Bearer ${TOKEN}` && s.version === '2026-07-28')).toBe(true);
      expect(m.text()).not.toContain(TOKEN);
    } finally {
      m.stop();
    }
  });

  it('the generated hook allows exactly the four tools; others are refused without a server call', async () => {
    const m = new Mock(decorated(['claude']));
    try {
      await m.until(/mock-claude ready/);
      for (const t of TOOL_NAMES) expect(await m.send(`/bus-allow ${t}`)).toBe(`BUS-ALLOW ${t} yes`);
      expect(await m.send('/bus-allow decoy')).toBe('BUS-ALLOW decoy no');
      expect(await m.send('/bus-allow send_chat_extra')).toBe('BUS-ALLOW send_chat_extra no');
    } finally {
      m.stop();
    }
  });

  it('without --plugin-dir it has no server and existing commands still work', async () => {
    const m = new Mock({ argv: ['claude'], env: {}, cwd: home, variant: 'first' });
    try {
      await m.until(/mock-claude ready/);
      expect(await m.send('/bus-env')).toBe('BUS-ENV plugin-dirs=0 server=none token=absent');
      expect(await m.send('/bus-tools')).toBe('BUS-ERROR no metaide server configured');
      expect(await m.send('/model opus', /model set to opus/)).toBe('model set to opus');
    } finally {
      m.stop();
    }
  });

  it('a wrong token surfaces as BUS-ERROR HTTP 401', async () => {
    const m = new Mock(decorated(['claude'], {}, 'wrong'));
    try {
      await m.until(/mock-claude ready/);
      expect(await m.send('/bus-tools')).toBe('BUS-ERROR HTTP 401');
    } finally {
      m.stop();
    }
  });
});

describe('mock-codex with the decorated launch', () => {
  it('echoes the -c options, filters to enabled tools, speaks the legacy flow and calls the tools', async () => {
    seen.length = 0;
    const m = new Mock(decorated(['codex', 'resume', '--last']));
    try {
      await m.until(/CODEX-BUS[^\n]*\n/);
      expect(m.text()).toContain(`CODEX-BUS url=${baseUrl}/codex token=present approval=approve enabled=${TOOL_NAMES.join(',')}`);
      expect(m.text()).toMatch(/CODEX-ARGV \["-c",.*"resume","--last"\]/);
      expect(await m.send('/bus-tools')).toBe(`BUS-TOOLS ${TOOL_NAMES.join(',')}`);
      expect(await m.send('/bus-instructions')).toBe(`BUS-INSTRUCTIONS-BEGIN\n${INSTRUCTIONS}\nBUS-INSTRUCTIONS-END`);
      expect(await m.send('/bus-status reviewing')).toBe('BUS-RESULT called set_status {"text":"reviewing"}');
      expect(await m.send('/bus-report bug it broke')).toBe('BUS-RESULT called report_issue {"type":"bug","title":"it broke"}');
      expect(seen.map((s) => s.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'tools/call']);
      expect(seen.every((s) => s.path === '/mcp/codex' && s.auth === `Bearer ${TOKEN}`)).toBe(true);
      expect(m.text()).not.toContain(TOKEN);
    } finally {
      m.stop();
    }
  });

  it('without the options: no server, token reported absent even with the env token set', async () => {
    const m = new Mock({ argv: ['codex'], env: { METAIDE_BUS_TOKEN: TOKEN }, cwd: home, variant: 'first' });
    try {
      await m.until(/CODEX-BUS[^\n]*\n/);
      expect(m.text()).toContain('CODEX-BUS url=none token=absent approval=none enabled=all');
      expect(await m.send('/bus-read')).toBe('BUS-ERROR no metaide server configured');
    } finally {
      m.stop();
    }
  });

  it('without approval mode a tool call is refused like codex exec', async () => {
    const argv = ['codex', '-c', `mcp_servers.metaide.url="${baseUrl}/codex"`, '-c', 'mcp_servers.metaide.bearer_token_env_var="METAIDE_BUS_TOKEN"'];
    const m = new Mock({ argv, env: { METAIDE_BUS_TOKEN: TOKEN }, cwd: home, variant: 'first' });
    try {
      await m.until(/CODEX-BUS[^\n]*\n/);
      expect(await m.send('/bus-read')).toBe('BUS-REFUSED approval required');
    } finally {
      m.stop();
    }
  });
});

describe('mock-opencode with the decorated launch', () => {
  it('reads OPENCODE_CONFIG, runs standalone and calls the tools over 2026-07-28', async () => {
    seen.length = 0;
    const m = new Mock(decorated(['opencode']));
    try {
      await m.until(/OPENCODE-BUS[^\n]*\n/);
      expect(m.text()).toContain(`OPENCODE-ARGV ["--standalone"]`);
      expect(m.text()).toContain(`OPENCODE-BUS config=${paths.opencodeConfig} standalone=yes server=${baseUrl}/opencode token=present`);
      expect(await m.send('/bus-tools')).toBe(`BUS-TOOLS ${[...TOOL_NAMES, 'decoy'].join(',')}`);
      expect(await m.send('/bus-send human hi')).toBe('BUS-RESULT called send_chat {"to":[{"agent":"human"}],"body":"hi"}');
      expect(seen.map((s) => [s.path, s.version, s.method])).toEqual([
        ['/mcp/opencode', '2026-07-28', 'tools/list'],
        ['/mcp/opencode', '2026-07-28', 'tools/call'],
      ]);
      expect(m.text()).not.toContain(TOKEN);
    } finally {
      m.stop();
    }
  });

  it('a subcommand passes through: no --standalone, calls refused', async () => {
    const m = new Mock(decorated(['opencode', 'mcp', 'list']));
    try {
      await m.until(/OPENCODE-BUS[^\n]*\n/);
      expect(m.text()).toContain('OPENCODE-ARGV ["mcp","list"]');
      expect(m.text()).toMatch(/standalone=no/);
      expect(await m.send('/bus-tools')).toMatch(/^BUS-ERROR not standalone/);
    } finally {
      m.stop();
    }
  });

  it('a user OPENCODE_CONFIG is left alone: the mock sees the user file and no metaide server', async () => {
    const m = new Mock(decorated(['opencode'], { OPENCODE_CONFIG: join(home, 'mine.json') }));
    try {
      await m.until(/OPENCODE-BUS[^\n]*\n/);
      expect(m.text()).toContain(`OPENCODE-BUS config=${join(home, 'mine.json')} standalone=no server=none token=absent`);
    } finally {
      m.stop();
    }
  });
});
