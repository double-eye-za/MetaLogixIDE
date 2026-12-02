/**
 * IO layer of the agent bus: one `node:http` server bound to 127.0.0.1 on an ephemeral port. Every request
 * passes the gate of plan §2.3, cheapest check first: POST only (405), `/mcp/<family>` route (404), exact
 * loopback Host with our port (403), no Origin at all (403, DNS-rebinding defence), a bearer token that
 * resolves to a live shell (generic 401), 20 requests per second per shell (429), a body of at most 64 KiB
 * (413) that parses as JSON (400). Only then is the request handed on with `{projectId, shellIndex, family}`.
 * Neither the token nor request bodies are ever logged.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import log from 'electron-log/main';
import { AGENT_HARNESSES } from '@shared/agent-harness';
import type { AgentFamily, BusShellKey } from './contract';
import type { BusRequestContext } from './tools';

/** Gate limits; the defaults are the plan's values. */
export interface BusHttpLimits {
  maxBodyBytes: number;
  requestsPerSecond: number;
  requestTimeoutMs: number;
  headersTimeoutMs: number;
  maxConnections: number;
}

/** The plan's gate limits: 64 KiB bodies, 20 requests/s per shell, 10 s request and 5 s header timeouts, 64 connections. */
export const DEFAULT_BUS_LIMITS: BusHttpLimits = {
  maxBodyBytes: 64 * 1024,
  requestsPerSecond: 20,
  requestTimeoutMs: 10_000,
  headersTimeoutMs: 5_000,
  maxConnections: 64,
};

/** What the gate needs: token resolution, the handler for admitted requests, and optional limit and clock overrides. */
export interface BusHttpDeps {
  /** Maps a presented bearer token to its live shell, or null. */
  resolve(token: string | null): BusShellKey | null;
  /** Serves a request that passed the gate; its body is already read and known to be JSON. */
  handle(
    req: IncomingMessage,
    body: Buffer,
    res: ServerResponse,
    ctx: BusRequestContext,
  ): Promise<void>;
  limits?: Partial<BusHttpLimits>;
  now?: () => number;
}

/** A listening gate: its port, base URL and node server, and `close` to stop it and drop open connections. */
export interface BusHttpServer {
  port: number;
  /** `http://127.0.0.1:<port>/mcp`; each agent's route is `<baseUrl>/<family>`. */
  baseUrl: string;
  server: Server;
  close(): Promise<void>;
}

const RATE_WINDOW_MS = 1000;
const BEARER = /^Bearer +(\S+)$/i;

class GateError extends Error {
  constructor(
    readonly status: number,
    readonly publicMessage: string,
  ) {
    super(publicMessage);
  }
}

function familyOf(url: string | undefined): AgentFamily | null {
  const path = (url ?? '').split('?')[0]!;
  const match = /^\/mcp\/([a-z]+)$/.exec(path);
  const family = match?.[1];
  return family && (AGENT_HARNESSES as readonly string[]).includes(family)
    ? (family as AgentFamily)
    : null;
}

function bearerOf(req: IncomingMessage): string | null {
  return BEARER.exec(req.headers.authorization ?? '')?.[1] ?? null;
}

/** A per-shell request budget: `allow` spends one request from the key's window; `size` counts the keys it tracks. */
export interface RateGate {
  allow(key: string): boolean;
  size(): number;
}

/** Sliding one-second window per shell; a shell whose window has emptied is forgotten on the next request. */
export function createRateGate(perSecond: number, now: () => number): RateGate {
  const hits = new Map<string, number[]>();
  const prune = (t: number): void => {
    for (const [key, at] of hits)
      if (t - (at[at.length - 1] ?? -Infinity) >= RATE_WINDOW_MS) hits.delete(key);
  };
  return {
    allow(key) {
      const t = now();
      prune(t);
      const recent = (hits.get(key) ?? []).filter((at) => t - at < RATE_WINDOW_MS);
      if (recent.length >= perSecond) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      return true;
    },
    size: () => hits.size,
  };
}

function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > max)
    return Promise.reject(new GateError(413, 'body too large'));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        req.removeAllListeners('data');
        reject(new GateError(413, 'body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function assertJson(body: Buffer): void {
  try {
    JSON.parse(body.toString('utf8'));
  } catch {
    throw new GateError(400, 'body must be JSON');
  }
}

function sendError(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  message: string,
): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    connection: 'close',
  };
  if (status === 401) headers['www-authenticate'] = 'Bearer';
  res.writeHead(status, headers);
  res.end(JSON.stringify({ error: message }));
  res.on('finish', () => req.destroy());
}

interface Gate {
  allowedHosts: Set<string>;
  limits: BusHttpLimits;
  rate: RateGate;
  resolve: BusHttpDeps['resolve'];
}

/** Runs the header checks in plan order and returns the caller's context, or throws a GateError. */
function admit(req: IncomingMessage, gate: Gate): BusRequestContext {
  if (req.method !== 'POST') throw new GateError(405, 'method not allowed');
  const family = familyOf(req.url);
  if (!family) throw new GateError(404, 'not found');
  if (!gate.allowedHosts.has(req.headers.host ?? '')) throw new GateError(403, 'forbidden');
  if (req.headers.origin !== undefined) throw new GateError(403, 'forbidden');
  const shell = gate.resolve(bearerOf(req));
  if (!shell) throw new GateError(401, 'unauthorized');
  if (!gate.rate.allow(`${shell.projectId}:${shell.shellIndex}`))
    throw new GateError(429, 'too many requests');
  return { projectId: shell.projectId, shellIndex: shell.shellIndex, family };
}

async function serveRequest(
  req: IncomingMessage,
  res: ServerResponse,
  gate: Gate,
  handle: BusHttpDeps['handle'],
): Promise<void> {
  try {
    const ctx = admit(req, gate);
    const body = await readBody(req, gate.limits.maxBodyBytes);
    assertJson(body);
    await handle(req, body, res, ctx);
  } catch (err) {
    if (err instanceof GateError) {
      log.debug('[agent-bus] request refused', {
        status: err.status,
        path: (req.url ?? '').split('?')[0],
      });
      sendError(req, res, err.status, err.publicMessage);
      return;
    }
    log.error('[agent-bus] request failed', { path: (req.url ?? '').split('?')[0], err });
    sendError(req, res, 500, 'internal error');
  }
}

function listen(server: Server): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server.address() as AddressInfo);
    });
  });
}

/** Starts the gate on 127.0.0.1:0 and resolves once it is listening; rejects if it cannot bind. */
export async function startBusHttpServer(deps: BusHttpDeps): Promise<BusHttpServer> {
  const limits = { ...DEFAULT_BUS_LIMITS, ...deps.limits };
  const gate: Gate = {
    allowedHosts: new Set(),
    limits,
    rate: createRateGate(limits.requestsPerSecond, deps.now ?? Date.now),
    resolve: deps.resolve,
  };
  const server = createServer((req, res) => void serveRequest(req, res, gate, deps.handle));
  server.requestTimeout = limits.requestTimeoutMs;
  server.headersTimeout = limits.headersTimeoutMs;
  server.maxConnections = limits.maxConnections;
  const { port } = await listen(server);
  gate.allowedHosts.add(`127.0.0.1:${port}`);
  gate.allowedHosts.add(`localhost:${port}`);
  log.info('[agent-bus] listening', { port });
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/mcp`,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
