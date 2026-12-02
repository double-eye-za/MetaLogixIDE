/**
 * Protocol replay: feeds the request flows that Claude 2.1.332, opencode 2.4.3 and Codex 0.172.0 send
 * (tests/fixtures/agent-bus/*.json) through the Node adapter and the MCP handler, and asserts each response
 * carries exactly what those clients require — the strict 2026-07-28 result fields, the server instructions,
 * the four bus tools, working tools/call, and errors for unknown tools and bad arguments. A1 keeps this file
 * as the regression contract when the real handler lands in src/main/agent-bus/.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BUS_INSTRUCTIONS,
  BUS_TOOL_NAMES,
  buildBusMcpHandler,
  type NodeRequestLike,
  type NodeResponseLike,
  type ToolCallRecord,
} from './helpers/sdk-mcp-handler';
import { toWebRequest, type BusMcpHandler } from '@main/agent-bus/mcp-handler';
import type { BusRequestContext } from '@main/agent-bus/tools';

type Json = Record<string, unknown>;

interface FlowStep {
  name: string;
  source: 'captured' | 'reconstructed';
  headers: Record<string, string>;
  body: Json;
}

interface Flow {
  client: string;
  era: string;
  path: string;
  steps: FlowStep[];
}

interface Reply {
  status: number;
  headers: Record<string, string>;
  text: string;
  message: Json | undefined;
}

const TOKEN = 'test-token-not-secret';
const CTX: BusRequestContext = { projectId: 3, shellIndex: 1, family: 'claude' };
const FIXTURES = resolve(__dirname, '../../../fixtures/agent-bus');

function loadFlow(file: string): Flow {
  return JSON.parse(
    readFileSync(resolve(FIXTURES, file), 'utf8').replaceAll('<TOKEN>', TOKEN),
  ) as Flow;
}

function step(flow: Flow, name: string): FlowStep {
  const found = flow.steps.find((s) => s.name === name);
  if (!found) throw new Error(`fixture ${flow.client} has no step ${name}`);
  return structuredClone(found);
}

function parseMessage(contentType: string, text: string): Json | undefined {
  if (text.length === 0) return undefined;
  if (contentType.startsWith('text/event-stream')) {
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0);
    const last = data.at(-1);
    return last === undefined ? undefined : (JSON.parse(last) as Json);
  }
  return JSON.parse(text) as Json;
}

type BusFetchHandler = BusMcpHandler;

async function send(
  handler: BusFetchHandler,
  path: string,
  s: { headers: Record<string, string>; body: unknown },
): Promise<Reply> {
  const raw = Buffer.from(JSON.stringify(s.body));
  const req = {
    method: 'POST',
    url: path,
    headers: { host: '127.0.0.1:4555', 'content-length': String(raw.length), ...s.headers },
  };
  return sendRaw(handler, req, raw);
}

async function sendRaw(
  handler: BusFetchHandler,
  req: NodeRequestLike,
  body: Buffer,
): Promise<Reply> {
  let status = 0;
  let headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  const res: NodeResponseLike = {
    writeHead(code, h) {
      status = code;
      headers = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
    },
    write(chunk) {
      chunks.push(Buffer.from(chunk));
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.from(chunk));
    },
    once() {
      return undefined;
    },
  };
  await handler.serve(req, body, res, CTX);
  const text = Buffer.concat(chunks).toString('utf8');
  return { status, headers, text, message: parseMessage(headers['content-type'] ?? '', text) };
}

function resultOf(reply: Reply): Json {
  expect(reply.status).toBe(200);
  expect(reply.message?.error).toBeUndefined();
  const result = reply.message?.result;
  expect(result).toBeTypeOf('object');
  return result as Json;
}

function expectCacheable(result: Json): void {
  expect(result.ttlMs).toBeTypeOf('number');
  expect(['public', 'private']).toContain(result.cacheScope);
}

function toolNames(result: Json): string[] {
  return (result.tools as Array<{ name: string }>).map((t) => t.name).sort();
}

function expectUnknownToolError(reply: Reply): void {
  expect(reply.message?.result).toBeUndefined();
  expect(reply.message?.error).toMatchObject({
    code: -32602,
    message: expect.stringContaining('extra_tool'),
  });
}

function expectToolInputError(reply: Reply): void {
  const result = resultOf(reply);
  expect(result.isError).toBe(true);
  expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('validation') }]);
}

const modernFlows = [loadFlow('claude-2.1.332.json'), loadFlow('opencode-2.4.3.json')];
const codex = loadFlow('codex-0.172.0.json');

let calls: ToolCallRecord[];
let bus: ReturnType<typeof buildBusMcpHandler>;

beforeEach(() => {
  calls = [];
  bus = buildBusMcpHandler((record) => {
    calls.push(record);
    return record.tool === 'read_chat' ? '12:00 @human#0 -> @claude: hello' : 'ok';
  });
});

describe.each(modernFlows)('$client $era flow', (flow) => {
  it('server/discover advertises 2026-07-28, delivers the instructions and a complete result', async () => {
    const result = resultOf(await send(bus, flow.path, step(flow, 'server/discover')));
    expect(result.resultType).toBe('complete');
    expect(result.supportedVersions).toContain('2026-07-28');
    expect(result.instructions).toBe(BUS_INSTRUCTIONS);
    expect(result.capabilities).toMatchObject({ tools: expect.any(Object) });
  });

  it('tools/list returns exactly the four bus tools with resultType, ttlMs and cacheScope', async () => {
    const result = resultOf(await send(bus, flow.path, step(flow, 'tools/list')));
    expect(result.resultType).toBe('complete');
    expectCacheable(result);
    expect(toolNames(result)).toEqual([...BUS_TOOL_NAMES].sort());
    for (const tool of result.tools as Json[]) {
      expect(tool.inputSchema).toMatchObject({ type: 'object' });
    }
  });

  it('tools/call runs the tool and returns a complete text result', async () => {
    const result = resultOf(await send(bus, flow.path, step(flow, 'tools/call')));
    expect(result.resultType).toBe('complete');
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: '12:00 @human#0 -> @claude: hello' }]);
    expect(calls).toEqual([{ tool: 'read_chat', args: {}, ctx: CTX }]);
  });

  it('tools/call of an unknown tool is an error and runs nothing', async () => {
    const s = step(flow, 'tools/call');
    (s.body.params as Json).name = 'extra_tool';
    s.headers['mcp-name'] = 'extra_tool';
    expectUnknownToolError(await send(bus, flow.path, s));
    expect(calls).toEqual([]);
  });

  it('tools/call with arguments outside the strict schema is an error and runs nothing', async () => {
    const s = step(flow, 'tools/call');
    Object.assign(s.body.params as Json, {
      name: 'send_chat',
      arguments: { body: 'hi', from: '@human' },
    });
    s.headers['mcp-name'] = 'send_chat';
    expectToolInputError(await send(bus, flow.path, s));
    expect(calls).toEqual([]);
  });

  it('tools/call whose Mcp-Name header disagrees with the body is rejected before dispatch', async () => {
    const s = step(flow, 'tools/call');
    s.headers['mcp-name'] = 'send_chat';
    const reply = await send(bus, flow.path, s);
    expect(reply.status).toBe(400);
    expect(reply.message?.error).toMatchObject({ code: -32020 });
    expect(calls).toEqual([]);
  });
});

describe('codex 2025-06-18 legacy flow (stateless, every request on a fresh instance)', () => {
  it('initialize echoes 2025-06-18 and delivers the instructions and tools capability', async () => {
    const result = resultOf(await send(bus, codex.path, step(codex, 'initialize')));
    expect(result.protocolVersion).toBe('2025-06-18');
    expect(result.instructions).toBe(BUS_INSTRUCTIONS);
    expect(result.capabilities).toMatchObject({ tools: expect.any(Object) });
    expect(result.serverInfo).toMatchObject({
      name: expect.any(String),
      version: expect.any(String),
    });
  });

  it('notifications/initialized is accepted with 202 and no body', async () => {
    const reply = await send(bus, codex.path, step(codex, 'notifications/initialized'));
    expect(reply.status).toBe(202);
    expect(reply.message).toBeUndefined();
  });

  it('tools/list returns the four bus tools without a session', async () => {
    const reply = await send(bus, codex.path, step(codex, 'tools/list'));
    expect(reply.headers['mcp-session-id']).toBeUndefined();
    expect(toolNames(resultOf(reply))).toEqual([...BUS_TOOL_NAMES].sort());
  });

  it('tools/call runs the tool and returns its text', async () => {
    const result = resultOf(await send(bus, codex.path, step(codex, 'tools/call')));
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: '12:00 @human#0 -> @claude: hello' }]);
    expect(calls).toEqual([{ tool: 'read_chat', args: {}, ctx: CTX }]);
  });

  it('the whole flow replays in order with every step answered', async () => {
    const statuses: number[] = [];
    for (const s of codex.steps) statuses.push((await send(bus, codex.path, s)).status);
    expect(statuses).toEqual([200, 202, 200, 200]);
  });

  it('tools/call of an unknown tool is an error and runs nothing', async () => {
    const s = step(codex, 'tools/call');
    (s.body.params as Json).name = 'extra_tool';
    expectUnknownToolError(await send(bus, codex.path, s));
    expect(calls).toEqual([]);
  });

  it('tools/call with a missing required argument is an error and runs nothing', async () => {
    const s = step(codex, 'tools/call');
    Object.assign(s.body.params as Json, { name: 'report_issue', arguments: { type: 'bug' } });
    expectToolInputError(await send(bus, codex.path, s));
    expect(calls).toEqual([]);
  });

  it('passes validated arguments through to the tool unchanged, with the request context', async () => {
    const s = step(codex, 'tools/call');
    Object.assign(s.body.params as Json, {
      name: 'set_status',
      arguments: { text: '  writing tests  ' },
    });
    const result = resultOf(await send(bus, codex.path, s));
    expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(calls).toEqual([{ tool: 'set_status', args: { text: '  writing tests  ' }, ctx: CTX }]);
  });
});

describe('node adapter', () => {
  const bodyOf = (s: FlowStep) => Buffer.from(JSON.stringify(s.body));

  it('joins repeated headers and builds the URL on the Host', () => {
    const s = step(codex, 'tools/list');
    const request = toWebRequest(
      {
        method: 'post',
        url: codex.path,
        headers: { ...s.headers, host: 'localhost:4555', 'x-trace': ['a', 'b'] },
      },
      bodyOf(s),
    );
    expect(request.method).toBe('POST');
    expect(request.headers.get('x-trace')).toBe('a, b');
    expect(request.url).toBe(`http://localhost:4555${codex.path}`);
  });

  it('never forwards the Authorization header to the SDK', () => {
    const s = step(codex, 'tools/list');
    expect(s.headers.authorization).toContain(TOKEN);
    expect(
      toWebRequest({ method: 'POST', url: codex.path, headers: s.headers }, bodyOf(s)).headers.has(
        'authorization',
      ),
    ).toBe(false);
  });

  it('fills a missing Mcp-Method on a modern request so the SDK does not 400 it', async () => {
    for (const flow of modernFlows) {
      const s = step(flow, 'tools/list');
      delete s.headers['mcp-method'];
      const result = resultOf(await send(bus, flow.path, s));
      expect(toolNames(result)).toEqual([...BUS_TOOL_NAMES].sort());
    }
  });

  it('fills a missing Mcp-Name (and Mcp-Method) on a modern tools/call', async () => {
    for (const flow of modernFlows) {
      const s = step(flow, 'tools/call');
      delete s.headers['mcp-name'];
      delete s.headers['mcp-method'];
      expect(resultOf(await send(bus, flow.path, s)).content).toEqual([
        { type: 'text', text: '12:00 @human#0 -> @claude: hello' },
      ]);
    }
    expect(calls.map((c) => c.tool)).toEqual(['read_chat', 'read_chat']);
  });

  it('never overwrites a header the client sent', () => {
    const s = step(modernFlows[0]!, 'tools/call');
    s.headers['mcp-name'] = 'send_chat';
    const request = toWebRequest(
      { method: 'POST', url: '/mcp/claude', headers: s.headers },
      bodyOf(s),
    );
    expect(request.headers.get('mcp-name')).toBe('send_chat');
    expect(request.headers.get('mcp-method')).toBe('tools/call');
  });

  it('adds nothing to a legacy (2025) request or a body that is not a JSON object', () => {
    const s = step(codex, 'tools/call');
    const legacy = toWebRequest({ method: 'POST', url: codex.path, headers: s.headers }, bodyOf(s));
    expect(legacy.headers.has('mcp-method')).toBe(false);
    expect(legacy.headers.has('mcp-name')).toBe(false);
    for (const raw of ['not json', '[1,2]', 'null']) {
      const r = toWebRequest({ method: 'POST', url: codex.path, headers: {} }, Buffer.from(raw));
      expect(r.headers.has('mcp-method')).toBe(false);
    }
  });

  it('serves a request with no Host or URL', async () => {
    const s = step(codex, 'tools/list');
    expect(
      toolNames(resultOf(await sendRaw(bus, { method: 'POST', headers: s.headers }, bodyOf(s)))),
    ).toEqual([...BUS_TOOL_NAMES].sort());
  });

  it.each(['GET', 'get', undefined])('answers a bodiless %s request with 405', async (method) => {
    const reply = await sendRaw(
      bus,
      { method, url: codex.path, headers: { host: '127.0.0.1:4555' } },
      Buffer.alloc(0),
    );
    expect(reply.status).toBe(405);
    expect(calls).toEqual([]);
  });
});
