/**
 * The agent-bus HTTP gate on a real ephemeral loopback port (plan §2.3): loopback bind, check order
 * (405 → 404 → Host/Origin 403 → 401 → 429 → 413 → JSON), generic 401 bodies with nothing reaching the
 * handler, per-token rate limit, body bound, family/shell pass-through, server limits, and no token in logs.
 */
import { request as httpRequest } from 'node:http';
import log from 'electron-log/main';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startBusHttpServer, type BusHttpServer } from '@main/agent-bus/http-server';
import type { BusRequestContext } from '@main/agent-bus/tools';
import type { BusShellKey } from '@main/agent-bus/contract';

const GOOD = 'good-token-0123456789abcdefghijklmnopqrstu';
const OTHER = 'other-token-0123456789abcdefghijklmnopqrst';
const SHELLS: Record<string, BusShellKey> = {
  [GOOD]: { projectId: 3, shellIndex: 2 },
  [OTHER]: { projectId: 3, shellIndex: 5 },
};

interface Seen {
  ctx: BusRequestContext;
  body: string;
}
interface Reply {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

let server: BusHttpServer | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
  vi.restoreAllMocks();
});

async function start(
  over: {
    now?: () => number;
    handle?: (ctx: BusRequestContext, body: Buffer) => Promise<void> | void;
  } = {},
) {
  const seen: Seen[] = [];
  const resolve = vi.fn((token: string | null) => (token ? (SHELLS[token] ?? null) : null));
  server = await startBusHttpServer({
    resolve,
    now: over.now,
    handle: async (_req, body, res, ctx) => {
      seen.push({ ctx, body: body.toString('utf8') });
      await over.handle?.(ctx, body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    },
  });
  return { seen, resolve, port: server.port };
}

function send(
  port: number,
  opts: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string | string[];
    setHost?: boolean;
  },
): Promise<Reply> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'POST',
        path: opts.path ?? '/mcp/claude',
        headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...opts.headers },
        setHost: opts.setHost,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
          }),
        );
      },
    );
    req.on('error', reject);
    for (const part of [opts.body ?? '{}'].flat()) req.write(part);
    req.end();
  });
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('binding', () => {
  it('listens on 127.0.0.1 on an ephemeral port and reports the base URL', async () => {
    const { port } = await start();
    expect(server!.server.address()).toMatchObject({ address: '127.0.0.1', port });
    expect(port).toBeGreaterThan(0);
    expect(server!.baseUrl).toBe(`http://127.0.0.1:${port}/mcp`);
  });

  it('applies the request, header and connection limits', async () => {
    await start();
    expect(server!.server.requestTimeout).toBe(10_000);
    expect(server!.server.headersTimeout).toBe(5_000);
    expect(server!.server.maxConnections).toBe(64);
  });

  it('close stops accepting connections', async () => {
    const { port } = await start();
    await server!.close();
    server = null;
    await expect(send(port, { headers: auth(GOOD) })).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe('gate order and refusals', () => {
  it.each(['GET', 'PUT', 'DELETE'])('%s is 405 before any other check', async (method) => {
    const { port, seen, resolve } = await start();
    const reply = await send(port, { method, headers: { origin: 'http://evil' }, body: '' });
    expect(reply.status).toBe(405);
    expect(seen).toEqual([]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    '/',
    '/mcp',
    '/mcp/',
    '/mcp/claudex',
    '/mcp/ollama',
    '/mcp/claude/extra',
    '/MCP/claude',
  ])('path %s is 404 before auth', async (path) => {
    const { port, resolve } = await start();
    expect((await send(port, { path })).status).toBe(404);
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    'evil.example:80',
    'evil.example',
    'localhost',
    '127.0.0.1',
    '127.0.0.2:PORT',
    '127.0.0.1:1',
  ])('Host %s is 403 before auth', async (host) => {
    const { port, resolve, seen } = await start();
    const reply = await send(port, {
      headers: { ...auth(GOOD), host: host.replace('PORT', String(port)) },
    });
    expect(reply.status).toBe(403);
    expect(resolve).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it('a missing Host is 403', async () => {
    const { port } = await start();
    const reply = await new Promise<number>((res, rej) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/mcp/claude',
          setHost: false,
          headers: auth(GOOD),
        },
        (r) => {
          r.resume();
          res(r.statusCode ?? 0);
        },
      );
      req.on('error', rej);
      req.end('{}');
    });
    expect([400, 403]).toContain(reply);
  });

  it.each(['localhost:PORT', '127.0.0.1:PORT'])('Host %s is accepted', async (host) => {
    const { port, seen } = await start();
    expect(
      (await send(port, { headers: { ...auth(GOOD), host: host.replace('PORT', String(port)) } }))
        .status,
    ).toBe(200);
    expect(seen).toHaveLength(1);
  });

  it.each(['http://127.0.0.1:PORT', 'null', 'https://evil.example'])(
    'any Origin (%s) is 403 before auth',
    async (origin) => {
      const { port, resolve } = await start();
      const reply = await send(port, {
        headers: { ...auth(GOOD), origin: origin.replace('PORT', String(port)) },
      });
      expect(reply.status).toBe(403);
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['missing', {}],
    ['unknown', auth('made-up-token')],
    ['empty bearer', { authorization: 'Bearer ' }],
    ['basic scheme', { authorization: `Basic ${GOOD}` }],
    ['token without scheme', { authorization: GOOD }],
  ])(
    '%s credentials get a generic 401 and nothing reaches the handler',
    async (_label, headers) => {
      const { port, seen } = await start();
      const reply = await send(port, { headers });
      expect(reply.status).toBe(401);
      expect(JSON.parse(reply.body)).toEqual({ error: 'unauthorized' });
      expect(reply.headers['www-authenticate']).toBe('Bearer');
      expect(seen).toEqual([]);
    },
  );

  it('a revoked token (resolve now null) is 401', async () => {
    const { port, resolve, seen } = await start();
    resolve.mockReturnValue(null);
    expect((await send(port, { headers: auth(GOOD) })).status).toBe(401);
    expect(seen).toEqual([]);
  });

  it('accepts a lower-case bearer scheme', async () => {
    const { port } = await start();
    expect((await send(port, { headers: { authorization: `bearer ${GOOD}` } })).status).toBe(200);
  });

  it('a body that is not JSON is 400 and never reaches the handler', async () => {
    const { port, seen } = await start();
    const reply = await send(port, { headers: auth(GOOD), body: 'not json' });
    expect(reply.status).toBe(400);
    expect(seen).toEqual([]);
  });
});

describe('body size', () => {
  it('accepts exactly 64 KiB', async () => {
    const { port, seen } = await start();
    const body = JSON.stringify({ pad: 'x'.repeat(64 * 1024 - 10) });
    expect(body.length).toBe(64 * 1024);
    expect((await send(port, { headers: auth(GOOD), body })).status).toBe(200);
    expect(seen[0]!.body).toBe(body);
  });

  it('a declared Content-Length over 64 KiB is 413', async () => {
    const { port, seen } = await start();
    const body = JSON.stringify({ pad: 'x'.repeat(64 * 1024) });
    const reply = await send(port, {
      headers: { ...auth(GOOD), 'content-length': String(Buffer.byteLength(body)) },
      body,
    });
    expect(reply.status).toBe(413);
    expect(seen).toEqual([]);
  });

  it('a chunked body that grows past 64 KiB is 413', async () => {
    const { port, seen } = await start();
    const part = 'x'.repeat(20 * 1024);
    const reply = await send(port, {
      headers: auth(GOOD),
      body: ['{"pad":"', part, part, part, part, '"}'],
    });
    expect(reply.status).toBe(413);
    expect(seen).toEqual([]);
  });
});

describe('rate limit', () => {
  it('allows 20 requests per second per token, then 429; other tokens unaffected; recovers after the window', async () => {
    let t = 1_000_000;
    const { port } = await start({ now: () => t });
    for (let i = 0; i < 20; i++)
      expect((await send(port, { headers: auth(GOOD) })).status).toBe(200);
    expect((await send(port, { headers: auth(GOOD) })).status).toBe(429);
    expect((await send(port, { headers: auth(OTHER) })).status).toBe(200);
    t += 999;
    expect((await send(port, { headers: auth(GOOD) })).status).toBe(429);
    t += 2;
    expect((await send(port, { headers: auth(GOOD) })).status).toBe(200);
  });

  it('an unauthorized flood does not consume a token budget', async () => {
    const { port } = await start({ now: () => 5 });
    for (let i = 0; i < 25; i++) await send(port, { headers: auth('made-up') });
    expect((await send(port, { headers: auth(GOOD) })).status).toBe(200);
  });
});

describe('dispatch', () => {
  it.each(['claude', 'codex', 'opencode'] as const)(
    'passes family %s from the route and the shell from the token',
    async (family) => {
      const { port, seen } = await start();
      await send(port, { path: `/mcp/${family}`, headers: auth(OTHER), body: '{"a":1}' });
      expect(seen).toEqual([{ ctx: { projectId: 3, shellIndex: 5, family }, body: '{"a":1}' }]);
    },
  );

  it('reassembles a body sent in several chunks', async () => {
    const { port, seen } = await start();
    await send(port, { headers: auth(GOOD), body: ['{"jsonrpc":', '"2.0",', '"id":1}'] });
    expect(seen[0]!.body).toBe('{"jsonrpc":"2.0","id":1}');
  });

  it('ignores a query string when routing', async () => {
    const { port, seen } = await start();
    expect((await send(port, { path: '/mcp/codex?x=1', headers: auth(GOOD) })).status).toBe(200);
    expect(seen[0]!.ctx.family).toBe('codex');
  });

  it('a throwing handler gives a generic 500 and is logged', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    const { port } = await start({
      handle: () => {
        throw new Error('internal detail /home/x');
      },
    });
    const reply = await send(port, { headers: auth(GOOD) });
    expect(reply.status).toBe(500);
    expect(reply.body).not.toContain('internal detail');
    expect(error).toHaveBeenCalled();
  });
});

describe('logging', () => {
  it('never logs a presented token, valid or not', async () => {
    const spies = (['error', 'warn', 'info', 'verbose', 'debug', 'silly', 'log'] as const).map(
      (level) => vi.spyOn(log, level).mockImplementation(() => undefined),
    );
    const { port } = await start({
      handle: () => {
        throw new Error('boom');
      },
    });
    await send(port, { headers: auth(GOOD) });
    await send(port, { headers: auth('made-up-secret-token') });
    await send(port, { headers: { ...auth(GOOD), origin: 'http://x' } });
    await send(port, { headers: auth(GOOD), body: 'bad json' });
    const calls = spies.flatMap((s) => s.mock.calls);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      const text = JSON.stringify(call, (_k, v: unknown) =>
        v instanceof Error ? `${v.message} ${v.stack ?? ''}` : v,
      );
      expect(text).not.toContain(GOOD);
      expect(text).not.toContain('made-up-secret-token');
    }
  });
});

describe('rate gate memory (gate L4)', () => {
  it('forgets a shell once its window is empty, and keeps the ones still inside it', async () => {
    const { createRateGate } = await import('@main/agent-bus/http-server');
    let t = 0;
    const rate = createRateGate(2, () => t);
    expect(rate.allow('7:1')).toBe(true);
    expect(rate.allow('7:2')).toBe(true);
    expect(rate.size()).toBe(2);
    t = 600;
    expect(rate.allow('7:2')).toBe(true);
    t = 1000;
    expect(rate.allow('7:3')).toBe(true);
    expect(rate.size()).toBe(2);
    t = 5000;
    expect(rate.allow('7:3')).toBe(true);
    expect(rate.size()).toBe(1);
  });
});
