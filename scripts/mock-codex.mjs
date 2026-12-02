#!/usr/bin/env node
// Deterministic fake `codex` CLI for agent-bus tests. Never prints the token.
//
// On start it prints:
//   mock-codex ready
//   CODEX-ARGV <argv after argv[0], as JSON>
//   CODEX-BUS url=<mcp_servers.metaide.url or none> token=<present|absent> approval=<mode or none> enabled=<list or all>
// The `-c mcp_servers.metaide.*` values are parsed the way real Codex reads them; the bearer token comes
// from the env variable named by `bearer_token_env_var`, as in Codex. The MCP client speaks the legacy
// 2025-06-18 flow Codex 0.172.0 uses (initialize, notifications/initialized, tools/list, tools/call).
//
// Stdin commands (one per line):
//   /bus-tools                -> BUS-TOOLS <comma-separated names, filtered by enabled_tools>
//   /bus-instructions         -> BUS-INSTRUCTIONS-BEGIN / <text> / BUS-INSTRUCTIONS-END
//   /bus-send <agent> <body>  -> BUS-RESULT <text>   (send_chat to {agent})
//   /bus-read [limit]         -> BUS-RESULT <text>   (read_chat)
//   /bus-status <text>        -> BUS-RESULT <text>   (set_status)
//   /bus-report <bug|idea> <title> -> BUS-RESULT <text> (report_issue)
// Failures print BUS-ERROR <reason>. Without approval mode "approve", a call prints
// BUS-REFUSED approval required (what `codex exec` does). `exit` or stdin EOF ends the process.

const args = process.argv.slice(2);
const SERVER = 'mcp_servers.metaide.';

/** Collects `-c key=value` / `--config key=value` pairs for the metaide server, values unquoted. */
function serverConfig(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if ((argv[i] !== '-c' && argv[i] !== '--config') || argv[i + 1] === undefined) continue;
    const pair = argv[i + 1];
    const eq = pair.indexOf('=');
    if (eq === -1 || !pair.startsWith(SERVER)) continue;
    out[pair.slice(SERVER.length, eq)] = parseValue(pair.slice(eq + 1));
  }
  return out;
}

function parseValue(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const config = serverConfig(args);
const tokenVar = typeof config.bearer_token_env_var === 'string' ? config.bearer_token_env_var : null;
const token = tokenVar ? process.env[tokenVar] ?? '' : '';
const enabled = Array.isArray(config.enabled_tools) ? config.enabled_tools : null;

// ─── Minimal MCP client (2025-06-18 legacy flow) ───────────────────────────
let nextId = 0;
let initialized = null;

function parseReply(contentType, text) {
  if (text.trim() === '') return undefined;
  if (contentType.startsWith('text/event-stream')) {
    const data = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean);
    return data.length ? JSON.parse(data[data.length - 1]) : undefined;
  }
  return JSON.parse(text);
}

async function post(body, withVersion) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (withVersion) headers['mcp-protocol-version'] = '2025-06-18';
  const res = await fetch(config.url, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const msg = parseReply(res.headers.get('content-type') ?? '', text);
  if (msg?.error) throw new Error(msg.error.message ?? 'error');
  return msg?.result;
}

function session() {
  initialized ??= (async () => {
    const result = await post({
      jsonrpc: '2.0', id: nextId++, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mock-codex', version: '0.0.0' } },
    }, false);
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, true);
    return result;
  })();
  return initialized;
}

async function request(method, params) {
  await session();
  return post({ jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) }, true);
}

function resultText(result) {
  return (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}

async function callTool(name, toolArgs) {
  if (config.default_tools_approval_mode !== 'approve') return 'BUS-REFUSED approval required';
  if (enabled && !enabled.includes(name)) return `BUS-ERROR tool ${name} not enabled`;
  return `BUS-RESULT ${resultText(await request('tools/call', { name, arguments: toolArgs }))}`;
}

async function run(line) {
  if (typeof config.url !== 'string') return 'BUS-ERROR no metaide server configured';
  const [cmd, ...rest] = line.split(' ');
  const tail = rest.join(' ');
  if (cmd === '/bus-tools') {
    const names = ((await request('tools/list')).tools ?? []).map((t) => t.name).filter((n) => !enabled || enabled.includes(n));
    return `BUS-TOOLS ${names.join(',')}`;
  }
  if (cmd === '/bus-instructions') return `BUS-INSTRUCTIONS-BEGIN\n${(await session())?.instructions ?? ''}\nBUS-INSTRUCTIONS-END`;
  if (cmd === '/bus-send') return callTool('send_chat', { to: [{ agent: rest[0] ?? 'human' }], body: rest.slice(1).join(' ') });
  if (cmd === '/bus-read') return callTool('read_chat', tail ? { limit: Number(tail) } : {});
  if (cmd === '/bus-status') return callTool('set_status', { text: tail });
  if (cmd === '/bus-report') return callTool('report_issue', { type: rest[0], title: rest.slice(1).join(' ') });
  return null;
}

process.stdout.write('mock-codex ready\n');
process.stdout.write(`CODEX-ARGV ${JSON.stringify(args)}\n`);
process.stdout.write(
  `CODEX-BUS url=${config.url ?? 'none'} token=${token ? 'present' : 'absent'} ` +
  `approval=${config.default_tools_approval_mode ?? 'none'} enabled=${enabled ? enabled.join(',') : 'all'}\n> `,
);

let queue = Promise.resolve();
process.stdin.setEncoding('utf8');
let pending = '';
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
