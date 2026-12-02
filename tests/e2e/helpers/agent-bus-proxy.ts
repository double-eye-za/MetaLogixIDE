/**
 * A loopback recording proxy for the opt-in real-agent smoke: a real agent CLI is pointed at
 * `http://127.0.0.1:<proxy>/mcp` (via METAIDE_BUS_URL in its shell) and every request is forwarded
 * unchanged to the real metaIDE agent-bus service, except that `Host` is rewritten to the service's
 * own host:port (the service refuses foreign Hosts). It records what the real client sent — notably
 * whether `Mcp-Method` / `Mcp-Name` headers are present on tools/call — and what the service answered.
 * The bearer token is never recorded, only whether it was present.
 */
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';

export interface ProxyRecord {
  /** ms since the proxy started when the request arrived, and the service's answer time. */
  at: number;
  ms: number;
  path: string;
  httpMethod: string;
  rpcMethod: string | null;
  toolName: string | null;
  headers: { mcpMethod: string | null; mcpName: string | null; protocolVersion: string | null; accept: string | null; userAgent: string | null; auth: 'present' | 'absent' };
  bodyProtocolVersion: string | null;
  status: number;
  contentType: string | null;
  /** tools/list: the names in the result; tools/call: the result text (first 300 chars); discover/initialize: instructions present. */
  summary: string;
}

export interface RecordingProxy {
  url: string;
  records: ProxyRecord[];
  close(): Promise<void>;
}

const h1 = (headers: IncomingHttpHeaders, name: string): string | null => {
  const v = headers[name];
  return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v;
};

function parseBody(contentType: string, text: string): unknown {
  try {
    if (contentType.startsWith('text/event-stream')) {
      const data = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean);
      return data.length ? JSON.parse(data[data.length - 1]!) : undefined;
    }
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

function summarise(rpcMethod: string | null, reply: unknown): string {
  const result = (reply as { result?: Record<string, unknown>; error?: { message?: string } } | undefined)?.result;
  const error = (reply as { error?: { message?: string } } | undefined)?.error;
  if (error) return `error: ${error.message ?? ''}`.slice(0, 300);
  if (!result) return '';
  if (rpcMethod === 'tools/list') return ((result.tools as Array<{ name: string }> | undefined) ?? []).map((t) => t.name).join(',');
  if (rpcMethod === 'tools/call') {
    const content = (result.content as Array<{ type: string; text?: string }> | undefined) ?? [];
    return `${result.isError ? 'isError ' : ''}${content.map((c) => c.text ?? '').join(' ')}`.slice(0, 300);
  }
  if (rpcMethod === 'initialize' || rpcMethod === 'server/discover') return `instructions=${typeof result.instructions === 'string' ? (result.instructions as string).length : 'none'}`;
  return '';
}

/** Starts a proxy forwarding `<proxy>/mcp/...` to `<target>/mcp/...` (target = the service base URL `http://127.0.0.1:N/mcp`). */
export async function startRecordingProxy(target: string): Promise<RecordingProxy> {
  const t = new URL(target);
  const records: ProxyRecord[] = [];
  const t0 = Date.now();
  const server: Server = createServer((req, res) => {
    const arrived = Date.now();
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      let parsed: { method?: string; params?: { name?: string; protocolVersion?: string; _meta?: Record<string, unknown> } } | undefined;
      try { parsed = JSON.parse(body.toString('utf8')); } catch { parsed = undefined; }
      const headers = { ...req.headers, host: `${t.hostname}:${t.port}` };
      const fwd = request({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers }, (up) => {
        const out: Buffer[] = [];
        up.on('data', (c: Buffer) => out.push(c));
        up.on('end', () => {
          const text = Buffer.concat(out).toString('utf8');
          const contentType = h1(up.headers, 'content-type');
          const rpcMethod = parsed?.method ?? null;
          records.push({
            at: arrived - t0,
            ms: Date.now() - arrived,
            path: req.url ?? '',
            httpMethod: req.method ?? '',
            rpcMethod,
            toolName: parsed?.params?.name ?? null,
            headers: {
              mcpMethod: h1(req.headers, 'mcp-method'),
              mcpName: h1(req.headers, 'mcp-name'),
              protocolVersion: h1(req.headers, 'mcp-protocol-version'),
              accept: h1(req.headers, 'accept'),
              userAgent: h1(req.headers, 'user-agent'),
              auth: req.headers.authorization ? 'present' : 'absent',
            },
            bodyProtocolVersion: (parsed?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] as string | undefined) ?? parsed?.params?.protocolVersion ?? null,
            status: up.statusCode ?? 0,
            contentType,
            summary: summarise(rpcMethod, parseBody(contentType ?? '', text)),
          });
          res.writeHead(up.statusCode ?? 502, up.headers);
          res.end(Buffer.concat(out));
        });
      });
      fwd.on('error', () => { res.writeHead(502); res.end(); });
      fwd.end(body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    records,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
