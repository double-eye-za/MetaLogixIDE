#!/usr/bin/env node
// Deterministic fake `opencode` CLI for agent-bus tests. Never prints the token.
//
// On start it prints:
//   mock-opencode ready
//   OPENCODE-ARGV <argv after argv[0], as JSON>
//   OPENCODE-BUS config=<$OPENCODE_CONFIG or none> standalone=<yes|no> server=<url or none> token=<present|absent>
// Like opencode 2.4.3, the metaide server is read from `mcp.servers.metaide` of the file named by
// OPENCODE_CONFIG, with `{env:NAME}` references expanded, and is only used with `--standalone` (without it
// the real CLI talks to a background service that never sees this shell's env). The MCP client speaks
// 2026-07-28 (server/discover, tools/list, tools/call; no initialize).
//
// Stdin commands (one per line):
//   /bus-tools                -> BUS-TOOLS <comma-separated names>
//   /bus-instructions         -> BUS-INSTRUCTIONS-BEGIN / <text> / BUS-INSTRUCTIONS-END
//   /bus-send <agent> <body>  -> BUS-RESULT <text>   (send_chat to {agent})
//   /bus-read [limit]         -> BUS-RESULT <text>   (read_chat)
//   /bus-status <text>        -> BUS-RESULT <text>   (set_status)
//   /bus-report <bug|idea> <title> -> BUS-RESULT <text> (report_issue)
// Failures print BUS-ERROR <reason>. `exit` or stdin EOF ends the process.
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const standalone = args.includes('--standalone');
const configPath = process.env.OPENCODE_CONFIG || null;
const VERSION = '2026-07-28';
const META = {
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'mock-opencode', version: '0.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

function expandEnv(value) {
  return value.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => process.env[name] ?? '');
}

/** The metaide server from OPENCODE_CONFIG with env references expanded, or null. */
function loadServer() {
  if (!configPath) return null;
  try {
    const server = JSON.parse(readFileSync(configPath, 'utf8'))?.mcp?.servers?.metaide;
    if (!server || typeof server.url !== 'string') return null;
    const headers = Object.fromEntries(Object.entries(server.headers ?? {}).map(([k, v]) => [k, expandEnv(String(v))]));
    return { url: expandEnv(server.url), headers };
  } catch {
    return null;
  }
}

const server = loadServer();
const hasToken = Boolean(server && /^Bearer .+/.test(server.headers.Authorization ?? ''));

// ─── Minimal MCP client (2026-07-28) ───────────────────────────────────────
let nextId = 0;

function parseReply(contentType, text) {
  if (text.trim() === '') return undefined;
  if (contentType.startsWith('text/event-stream')) {
    const data = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean);
    return data.length ? JSON.parse(data[data.length - 1]) : undefined;
  }
  return JSON.parse(text);
}

async function request(method, params = {}) {
  const headers = {
    'content-type': 'application/json', accept: 'application/json, text/event-stream',
    'mcp-protocol-version': VERSION, 'mcp-method': method, ...server.headers,
  };
  if (params.name) headers['mcp-name'] = params.name;
  const body = { jsonrpc: '2.0', id: nextId++, method, params: { ...params, _meta: META } };
  const res = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const msg = parseReply(res.headers.get('content-type') ?? '', text);
  if (msg?.error) throw new Error(msg.error.message ?? 'error');
  return msg?.result;
}

function resultText(result) {
  return (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}

async function callTool(name, toolArgs) {
  return `BUS-RESULT ${resultText(await request('tools/call', { name, arguments: toolArgs }))}`;
}

async function run(line) {
  if (!server) return 'BUS-ERROR no metaide server configured';
  if (!standalone) return 'BUS-ERROR not standalone: the background service does not see this shell';
  const [cmd, ...rest] = line.split(' ');
  const tail = rest.join(' ');
  if (cmd === '/bus-tools') return `BUS-TOOLS ${((await request('tools/list')).tools ?? []).map((t) => t.name).join(',')}`;
  if (cmd === '/bus-instructions') return `BUS-INSTRUCTIONS-BEGIN\n${(await request('server/discover'))?.instructions ?? ''}\nBUS-INSTRUCTIONS-END`;
  if (cmd === '/bus-send') return callTool('send_chat', { to: [{ agent: rest[0] ?? 'human' }], body: rest.slice(1).join(' ') });
  if (cmd === '/bus-read') return callTool('read_chat', tail ? { limit: Number(tail) } : {});
  if (cmd === '/bus-status') return callTool('set_status', { text: tail });
  if (cmd === '/bus-report') return callTool('report_issue', { type: rest[0], title: rest.slice(1).join(' ') });
  return null;
}

process.stdout.write('mock-opencode ready\n');
process.stdout.write(`OPENCODE-ARGV ${JSON.stringify(args)}\n`);
process.stdout.write(
  `OPENCODE-BUS config=${configPath ?? 'none'} standalone=${standalone ? 'yes' : 'no'} ` +
  `server=${server?.url ?? 'none'} token=${hasToken ? 'present' : 'absent'}\n> `,
);

let queue = Promise.resolve();
let pending = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  pending += chunk;
  const lines = pending.split(/\r?\n|\r/);
  pending = lines.pop();
  for (const raw of lines) {
    const line = raw.trim();
    queue = queue.then(async () => {
      if (line === 'exit') process.exit(0);
      let out;
      try {
        out = await run(line);
      } catch (err) {
        out = `BUS-ERROR ${err instanceof Error ? err.message : String(err)}`;
      }
      process.stdout.write(`${out ?? `echo: ${line}`}\n> `);
    });
  }
});
process.stdin.on('end', () => { queue.then(() => process.exit(0)); });
