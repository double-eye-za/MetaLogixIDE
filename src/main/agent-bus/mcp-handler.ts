/**
 * MCP protocol layer of the agent bus: one `createMcpHandler` from @modelcontextprotocol/server, built once,
 * serving both protocol eras (2026-07-28 per-request envelope, and 2025-06-18 through the SDK's stateless
 * legacy fallback). Each request gets a fresh McpServer from the same factory, bound to the caller's
 * `{projectId, shellIndex, family}` context, which travels to the factory as `authInfo.extra`. A small
 * node-request → web `Request` adapter replaces @modelcontextprotocol/node: it drops the Authorization header
 * (the token stops at the HTTP gate) and fills a missing `Mcp-Method` / `Mcp-Name` header from the body for
 * modern requests, never overwriting one the client sent. Responses are streamed, not buffered, so a
 * long-lived `subscriptions/listen` stream gets its headers and acknowledgement at once and ends when the client
 * hangs up. The tool list never changes, so `tools.listChanged` is not advertised.
 */
import type { IncomingHttpHeaders } from 'node:http';
import log from 'electron-log/main';
import {
  createMcpHandler,
  McpServer,
  type AuthInfo,
  type CallToolResult,
  type McpRequestContext,
} from '@modelcontextprotocol/server';
import { AGENT_HARNESSES } from '@shared/agent-harness';
import { SERVER_NAME } from './contract';
import type { BusRequestContext, BusTool } from './tools';

/** The request fields the adapter reads. */
export interface NodeRequestLike {
  method?: string;
  url?: string;
  headers: IncomingHttpHeaders;
}

/** The response fields the adapter writes; `close` fires when the client hangs up (or the response ends). */
export interface NodeResponseLike {
  writeHead(status: number, headers: Record<string, string>): unknown;
  write(chunk: Uint8Array): unknown;
  end(chunk?: Uint8Array): unknown;
  once(event: 'close', listener: () => void): unknown;
}

/** The built protocol handler. */
export interface BusMcpHandler {
  /** Serves one request whose body the HTTP layer has already read, writing the full response. */
  serve(
    req: NodeRequestLike,
    body: Buffer,
    res: NodeResponseLike,
    ctx: BusRequestContext,
  ): Promise<void>;
  close(): Promise<void>;
}

/** What the handler serves: the tools, the MCP instructions, the server version, and the body-size bound. */
export interface BusMcpHandlerOptions {
  tools: readonly BusTool[];
  instructions: string;
  version: string;
  /** Upper bound on a body the SDK reads; the HTTP gate enforces the same bound first. */
  maxBodyBytes: number;
}

const CONTEXT_KEY = 'metaideBus';
const MODERN_VERSION_META = 'io.modelcontextprotocol/protocolVersion';

function isFamily(value: unknown): value is BusRequestContext['family'] {
  return typeof value === 'string' && (AGENT_HARNESSES as readonly string[]).includes(value);
}

/** Reads the bus context back out of `authInfo.extra`, or null when it is absent or malformed. */
function contextOf(info: AuthInfo | undefined): BusRequestContext | null {
  const raw = info?.extra?.[CONTEXT_KEY];
  if (!raw || typeof raw !== 'object') return null;
  const { projectId, shellIndex, family } = raw as Record<string, unknown>;
  if (!Number.isInteger(projectId) || !Number.isInteger(shellIndex) || !isFamily(family))
    return null;
  return { projectId: projectId as number, shellIndex: shellIndex as number, family };
}

function textResult(text: string, isError: boolean): CallToolResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

async function runTool(
  tool: BusTool,
  ctx: BusRequestContext | null,
  args: unknown,
): Promise<CallToolResult> {
  if (!ctx) return textResult('refused: no metaIDE identity', true);
  log.info('[agent-bus] tool call', { tool: tool.name, ...ctx });
  try {
    const result = await tool.run(ctx, args);
    return textResult(result.text, result.refused === true);
  } catch (err) {
    log.error('[agent-bus] tool failed', { tool: tool.name, ...ctx, err });
    return textResult('failed: metaIDE could not complete this call', true);
  }
}

function buildServer(opts: BusMcpHandlerOptions, request: McpRequestContext): McpServer {
  const ctx = contextOf(request.authInfo);
  const server = new McpServer(
    { name: SERVER_NAME, version: opts.version },
    { instructions: opts.instructions, capabilities: { tools: { listChanged: false } } },
  );
  for (const tool of opts.tools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      (args: unknown) => runTool(tool, ctx, args),
    );
  }
  return server;
}

function parseBody(body: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The `Mcp-Method` / `Mcp-Name` values a modern request implies, from its body. */
function impliedHeaders(body: Buffer): Record<string, string> {
  const msg = parseBody(body);
  const params =
    msg?.params && typeof msg.params === 'object' ? (msg.params as Record<string, unknown>) : null;
  const meta =
    params?._meta && typeof params._meta === 'object'
      ? (params._meta as Record<string, unknown>)
      : null;
  if (!msg || typeof msg.method !== 'string' || meta?.[MODERN_VERSION_META] === undefined)
    return {};
  const out: Record<string, string> = { 'mcp-method': msg.method };
  if (msg.method === 'tools/call' && typeof params?.name === 'string')
    out['mcp-name'] = params.name;
  return out;
}

/** Copies the node headers into web Headers, minus Authorization, then fills implied headers only when absent. */
export function toWebHeaders(raw: IncomingHttpHeaders, body: Buffer): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || key.toLowerCase() === 'authorization') continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v);
  }
  for (const [key, value] of Object.entries(impliedHeaders(body))) {
    if (!headers.has(key)) headers.set(key, value);
  }
  return headers;
}

/** Builds the web Request for one node request on its own Host; `signal` aborts it when the client hangs up. */
export function toWebRequest(req: NodeRequestLike, body: Buffer, signal?: AbortSignal): Request {
  const method = (req.method ?? 'GET').toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  return new Request(`http://${req.headers.host ?? '127.0.0.1'}${req.url ?? '/'}`, {
    method,
    headers: toWebHeaders(req.headers, body),
    body: hasBody ? Uint8Array.from(body) : undefined,
    signal,
  });
}

/** Copies the response body to the client chunk by chunk as it arrives; stops when the client hangs up. */
export async function pipeBody(
  response: Response,
  res: NodeResponseLike,
  hangUp: AbortSignal,
): Promise<void> {
  const reader = response.body?.getReader();
  if (reader) {
    hangUp.addEventListener('abort', () => void reader.cancel().catch(() => undefined), {
      once: true,
    });
    try {
      for (let next = await reader.read(); !next.done; next = await reader.read())
        res.write(next.value);
    } catch (err) {
      if (!hangUp.aborted) throw err;
    }
  }
  res.end();
}

function authInfoFor(ctx: BusRequestContext): AuthInfo {
  return {
    token: '',
    clientId: `${ctx.family}#${ctx.shellIndex}`,
    scopes: [],
    extra: { [CONTEXT_KEY]: ctx },
  };
}

/** Builds the handler once; every request is served by a fresh McpServer bound to that request's context. */
export function createBusMcpHandler(opts: BusMcpHandlerOptions): BusMcpHandler {
  const handler = createMcpHandler((request) => buildServer(opts, request), {
    responseMode: 'json',
    legacy: 'stateless',
    keepAliveMs: 0,
    maxRequestBodySize: opts.maxBodyBytes,
    onerror: (err) => log.debug('[agent-bus] protocol error', { message: err.message }),
  });
  return {
    async serve(req, body, res, ctx) {
      const hangUp = new AbortController();
      res.once('close', () => hangUp.abort());
      const request = toWebRequest(req, body, hangUp.signal);
      const response = await handler.fetch(request, { authInfo: authInfoFor(ctx) });
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      await pipeBody(response, res, hangUp.signal);
    },
    close: () => handler.close(),
  };
}
