/**
 * MCP handler behaviour beyond the protocol replay: the SDK handler is built once, the per-request context
 * reaches the tool, refusals and tool failures become `isError` results without leaking internals, a
 * malformed context is refused, and the observed legacy SSE framing (documented, not changed).
 */
import log from 'electron-log/main';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const sdk = vi.hoisted(() => ({ created: 0 }));
vi.mock('@modelcontextprotocol/server', async (importOriginal) => {
  const real = await importOriginal<typeof import('@modelcontextprotocol/server')>();
  return {
    ...real,
    createMcpHandler: (...args: Parameters<typeof real.createMcpHandler>) => {
      sdk.created += 1;
      return real.createMcpHandler(...args);
    },
  };
});

const { createBusMcpHandler, pipeBody } = await import('@main/agent-bus/mcp-handler');
type Tool = import('@main/agent-bus/tools').BusTool;
type Ctx = import('@main/agent-bus/tools').BusRequestContext;

const CTX: Ctx = { projectId: 9, shellIndex: 4, family: 'opencode' };
const META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

/** A response recorder implementing the adapter's NodeResponseLike, with a way to simulate a client hang-up. */
function recorder() {
  const closers: Array<() => void> = [];
  const r = {
    status: 0,
    headers: {} as Record<string, string>,
    chunks: [] as Buffer[],
    ended: false,
    writeHead(s: number, h: Record<string, string>) {
      r.status = s;
      r.headers = h;
    },
    write(c: Uint8Array) {
      r.chunks.push(Buffer.from(c));
    },
    end(c?: Uint8Array) {
      if (c) r.chunks.push(Buffer.from(c));
      r.ended = true;
    },
    once(_event: 'close', listener: () => void) {
      closers.push(listener);
    },
    text: () => Buffer.concat(r.chunks).toString('utf8'),
    hangUp: () => closers.forEach((l) => l()),
  };
  return r;
}

function tool(run: Tool['run']): Tool {
  return {
    name: 'set_status',
    description: 'd',
    inputSchema: z.strictObject({ text: z.string() }),
    run,
  };
}

async function call(
  handler: ReturnType<typeof createBusMcpHandler>,
  ctx: Ctx,
  extraHeaders: Record<string, string> = {},
) {
  const body = Buffer.from(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'set_status', arguments: { text: 'hi' }, _meta: META },
    }),
  );
  const res = recorder();
  await handler.serve(
    {
      method: 'POST',
      url: '/mcp/opencode',
      headers: {
        host: '127.0.0.1:1',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        ...extraHeaders,
      },
    },
    body,
    res,
    ctx,
  );
  return {
    status: res.status,
    result: (
      JSON.parse(res.text()) as { result: { content: Array<{ text: string }>; isError?: boolean } }
    ).result,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('createBusMcpHandler', () => {
  it('builds the SDK handler once and serves many requests from it', async () => {
    const before = sdk.created;
    const handler = createBusMcpHandler({
      tools: [tool(async () => ({ text: 'ok' }))],
      instructions: 'i',
      version: '1',
      maxBodyBytes: 65536,
    });
    await call(handler, CTX);
    await call(handler, CTX);
    expect(sdk.created - before).toBe(1);
  });

  it('hands the request context to the tool', async () => {
    const run = vi.fn(async () => ({ text: 'status set' }));
    const handler = createBusMcpHandler({
      tools: [tool(run)],
      instructions: 'i',
      version: '1',
      maxBodyBytes: 65536,
    });
    const { result } = await call(handler, CTX);
    expect(run).toHaveBeenCalledWith(CTX, { text: 'hi' });
    expect(result.content[0]!.text).toBe('status set');
    expect(result.isError).toBeUndefined();
  });

  it('marks a refusal as an error result with its text', async () => {
    const handler = createBusMcpHandler({
      tools: [tool(async () => ({ text: 'refused: text is empty', refused: true }))],
      instructions: 'i',
      version: '1',
      maxBodyBytes: 65536,
    });
    const { result } = await call(handler, CTX);
    expect(result).toMatchObject({ isError: true, content: [{ text: 'refused: text is empty' }] });
  });

  it('turns a throwing tool into a generic error result and logs it', async () => {
    const err = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    const handler = createBusMcpHandler({
      tools: [
        tool(async () => {
          throw new Error('/secret/path ENOENT');
        }),
      ],
      instructions: 'i',
      version: '1',
      maxBodyBytes: 65536,
    });
    const { status, result } = await call(handler, CTX);
    expect(status).toBe(200);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe('failed: metaIDE could not complete this call');
    expect(err).toHaveBeenCalledWith(
      '[agent-bus] tool failed',
      expect.objectContaining({ tool: 'set_status', projectId: 9 }),
    );
  });

  it.each([
    ['an unknown family', { ...CTX, family: 'evil' }],
    ['a non-integer shell', { ...CTX, shellIndex: 1.5 }],
  ])('refuses a call whose context has %s, without running the tool', async (_label, ctx) => {
    const run = vi.fn(async () => ({ text: 'ok' }));
    const handler = createBusMcpHandler({
      tools: [tool(run)],
      instructions: 'i',
      version: '1',
      maxBodyBytes: 65536,
    });
    const { result } = await call(handler, ctx as Ctx);
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: 'refused: no metaIDE identity' }],
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('answers a body over maxBodyBytes with 413', async () => {
    const handler = createBusMcpHandler({
      tools: [tool(async () => ({ text: 'ok' }))],
      instructions: 'i',
      version: '1',
      maxBodyBytes: 64,
    });
    const res = recorder();
    await handler.serve(
      {
        method: 'POST',
        url: '/mcp/opencode',
        headers: {
          host: '127.0.0.1:1',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
      },
      Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: { pad: 'x'.repeat(200) },
        }),
      ),
      res,
      CTX,
    );
    expect(res.status).toBe(413);
  });

  it('observed: the legacy leg answers SSE when Accept allows it (left as the SDK does it)', async () => {
    const handler = createBusMcpHandler({
      tools: [tool(async () => ({ text: 'ok' }))],
      instructions: 'i',
      version: '1',
      maxBodyBytes: 65536,
    });
    const res = recorder();
    await handler.serve(
      {
        method: 'POST',
        url: '/mcp/codex',
        headers: {
          host: '127.0.0.1:1',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
        },
      },
      Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })),
      res,
      { ...CTX, family: 'codex' },
    );
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(res.text()).toContain('event: message');
  });
});

describe('change subscriptions (B2: the tool list never changes)', () => {
  const modernHeaders = (method: string) => ({
    host: '127.0.0.1:1',
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
  });
  const build = () =>
    createBusMcpHandler({
      tools: [tool(async () => ({ text: 'ok' }))],
      instructions: 'i',
      version: '1',
      maxBodyBytes: 65536,
    });

  it('server/discover does not advertise tools.listChanged', async () => {
    const res = recorder();
    await build().serve(
      { method: 'POST', url: '/mcp/claude', headers: modernHeaders('server/discover') },
      Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'server/discover',
          params: { _meta: META },
        }),
      ),
      res,
      { ...CTX, family: 'claude' },
    );
    const result = (
      JSON.parse(res.text()) as { result: { capabilities: { tools?: { listChanged?: boolean } } } }
    ).result;
    expect(result.capabilities.tools).toBeDefined();
    expect(result.capabilities.tools?.listChanged).not.toBe(true);
  });

  it('subscriptions/listen gets its headers and acknowledgement within milliseconds, and ends when the client hangs up', async () => {
    const res = recorder();
    const served = build().serve(
      { method: 'POST', url: '/mcp/claude', headers: modernHeaders('subscriptions/listen') },
      Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 7,
          method: 'subscriptions/listen',
          params: { notifications: { toolsListChanged: true }, _meta: META },
        }),
      ),
      res,
      { ...CTX, family: 'claude' },
    );
    await vi.waitFor(() => expect(res.status).toBe(200), { timeout: 300, interval: 5 });
    await vi.waitFor(
      () => expect(res.text()).toContain('notifications/subscriptions/acknowledged'),
      {
        timeout: 300,
        interval: 5,
      },
    );
    await served;
    expect(res.text()).toContain('"id":7');
    expect(res.ended).toBe(true);
  });
});

describe('pipeBody (streamed, not buffered)', () => {
  function openStream() {
    let push: (text: string) => void = () => undefined;
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => controller.enqueue(new TextEncoder().encode(text));
      },
      cancel: cancelled,
    });
    return { response: new Response(stream), push: (t: string) => push(t), cancelled };
  }

  it('writes each chunk as soon as it arrives, while the stream is still open', async () => {
    const { response, push } = openStream();
    const res = recorder();
    const hangUp = new AbortController();
    const piping = pipeBody(response, res, hangUp.signal);
    push('event: message\n\n');
    await vi.waitFor(() => expect(res.text()).toBe('event: message\n\n'), {
      timeout: 200,
      interval: 5,
    });
    expect(res.ended).toBe(false);
    hangUp.abort();
    await piping;
  });

  it('cancels the stream and ends the response when the client hangs up', async () => {
    const { response, cancelled } = openStream();
    const res = recorder();
    const hangUp = new AbortController();
    const piping = pipeBody(response, res, hangUp.signal);
    hangUp.abort();
    await piping;
    expect(cancelled).toHaveBeenCalled();
    expect(res.ended).toBe(true);
  });

  it('ends a bodiless response', async () => {
    const res = recorder();
    await pipeBody(new Response(null, { status: 202 }), res, new AbortController().signal);
    expect(res.ended).toBe(true);
    expect(res.chunks).toEqual([]);
  });
});
