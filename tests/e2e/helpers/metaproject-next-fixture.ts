import type { ElectronApplication } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import { HOST, REMOTE_ID } from './metaproject-fixture';
import { fixtureTickets } from './metaproject-next-tickets';

export const PROJECT_UID = '0192f0c1-7a10-7000-8000-00000000002a';
/** A project of the other company that uses the same letters. */
export const TWIN_UID = '0192f0c1-7a10-7000-8000-00000000002c';
export const CREATED_UID = '0192f0c1-7a10-7000-8000-00000000002b';
export const CODE = '123456';
export const NEXT_CREDENTIALS = {
  username: 'nora@fixture.invalid',
  password: 'fixture-only-password',
};
const companies = [
  { id: 'company-north', name: 'North', create: true },
  { id: 'company-south', name: 'South', create: true },
];
const signInShape = z.object({
  email: z.literal(NEXT_CREDENTIALS.username),
  password: z.literal(NEXT_CREDENTIALS.password),
});
// The real server refuses every other field, too.
const createShape = z.strictObject({ company: z.string(), name: z.string().min(1) });

export interface NextFixture {
  readonly origin: string;
  /** Method and path of everything that was asked, upgrades included. */
  readonly asked: string[];
  readonly created: Array<z.output<typeof createShape>>;
  readonly state: { signIns: number; signOuts: number };
  readonly tickets: ReturnType<typeof fixtureTickets>;
  expire(): void;
  close(): Promise<void>;
}

const boardScript = `const write = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const show = (id, text) => { document.getElementById(id).textContent = text; };
async function read() {
  const reply = await write('/api/read', { name: 'workspace' });
  if (reply.status === 401) { location.reload(); return; }
  show('title', (await reply.json()).title);
}
document.getElementById('refresh').onclick = read;
document.getElementById('sign-out').onclick = async () => { await write('/api/auth/sign-out', {}); location.replace('/signin'); };
read();
new WebSocket(location.origin.replace('http', 'ws') + '/sync/live').onopen = () => show('live', 'Live');`;
const boardPage = `<!doctype html><title>MetaProject</title><h1 id="title"></h1><output id="live"></output>
<button id="refresh">Refresh</button><button id="sign-out">Sign out</button><script src="/assets/board.js"></script>`;

/** Contract-derived fake of the new server: its checks on writes, its sign-in and one page for every address. */
export async function startNextFixture({
  code = false,
  port = 0,
  /** Without them the server is one from before it had the ticket routes. */
  tickets: offersTickets = true,
} = {}): Promise<NextFixture> {
  const asked: string[] = [];
  const created: NextFixture['created'] = [];
  const state = { signIns: 0, signOuts: 0 };
  const tickets = fixtureTickets({ [PROJECT_UID]: 'Billing', [TWIN_UID]: 'Bicycles' });
  const sessions = new Set<string>();
  const waiting = new Set<string>();
  const projects = [
    {
      id: PROJECT_UID,
      key: 'BIL',
      name: 'Billing',
      company: 'company-north',
      address: '/bil/board',
      former: [REMOTE_ID],
    },
    {
      id: TWIN_UID,
      key: 'BIL',
      name: 'Bicycles',
      company: 'company-south',
      address: '/south-bil/board',
      former: [],
    },
  ];
  let origin = '';

  const send = (res: ServerResponse, status: number, body: string, type: string) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, body: object) =>
    send(res, status, JSON.stringify(body), 'application/json');
  const cookie = (req: IncomingMessage, name: string) =>
    new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '')?.[1] ?? '';
  const issue = (res: ServerResponse, name: string, known: Set<string>) => {
    const id = randomBytes(24).toString('hex');
    known.add(id);
    res.setHeader('Set-Cookie', `${name}=${id}; HttpOnly; Path=/; SameSite=Lax`);
  };

  async function write(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const site = req.headers['sec-fetch-site'] ?? '';
    if (req.headers.origin !== origin || ['cross-site', 'same-site'].includes(String(site)))
      return json(res, 403, { code: 'REFUSED' });
    if (req.headers['content-type']?.split(';')[0] !== 'application/json')
      return json(res, 415, { code: 'REFUSED' });
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const body: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (path === '/api/auth/sign-in/email') {
      if (!signInShape.safeParse(body).success)
        return json(res, 401, { code: 'INVALID_EMAIL_OR_PASSWORD' });
      if (code) {
        issue(res, 'challenge', waiting);
        return json(res, 200, { twoFactorRedirect: true });
      }
      issue(res, 'session', sessions);
      state.signIns++;
      return json(res, 200, { user: {} });
    }
    if (path === '/api/auth/two-factor/verify-totp') {
      if (!waiting.has(cookie(req, 'challenge')))
        return json(res, 401, { code: 'INVALID_TWO_FACTOR_COOKIE' });
      if (!z.object({ code: z.literal(CODE) }).safeParse(body).success)
        return json(res, 401, { code: 'INVALID_CODE' });
      issue(res, 'session', sessions);
      state.signIns++;
      return json(res, 200, { user: {} });
    }
    if (!sessions.has(cookie(req, 'session'))) return json(res, 401, { code: 'REFUSED' });
    if (path === '/api/auth/sign-out') {
      sessions.delete(cookie(req, 'session'));
      state.signOuts++;
      return json(res, 200, { success: true });
    }
    if (path === '/api/read') return json(res, 200, { title: 'Billing board' });
    if (path === '/api/tickets/start' && offersTickets) {
      const answer = tickets.start(body);
      return json(res, answer.status, answer.body);
    }
    if (path !== '/api/projects') return json(res, 404, { error: 'missing' });
    const input = createShape.safeParse(body);
    if (!input.success) return json(res, 400, { code: 'REFUSED' });
    created.push(input.data);
    const project = {
      id: CREATED_UID,
      key: 'NEW',
      ...input.data,
      address: '/new/board',
      former: [],
    };
    projects.push(project);
    return json(res, 201, { project });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { pathname: path, search, searchParams } = new URL(req.url ?? '/', origin);
    asked.push(`${req.method} ${path}${path === '/api/tickets' ? search : ''}`);
    if (req.method !== 'GET') return write(req, res, path);
    if (path === '/api/agents/mcp.json')
      return json(res, 200, {
        mcpServers: { metaproject: { type: 'http', url: `${origin}/mcp` } },
      });
    if (path === '/assets/board.js') return send(res, 200, boardScript, 'text/javascript');
    if (!path.startsWith('/api/')) return send(res, 200, boardPage, 'text/html; charset=utf-8');
    if (!sessions.has(cookie(req, 'session'))) return json(res, 401, { code: 'REFUSED' });
    if (path === '/api/tickets' && offersTickets) {
      const answer = tickets.read(searchParams);
      return json(res, answer.status, answer.body);
    }
    if (path !== '/api/projects') return json(res, 404, { error: 'missing' });
    const person = { id: 'person-nora', name: 'Nora', mail: NEXT_CREDENTIALS.username };
    return json(res, 200, { person, companies, projects });
  }

  const http = createServer((req, res) => {
    void handle(req, res).catch(() => res.destroy());
  });
  http.on('upgrade', (req, socket) => {
    const { pathname } = new URL(req.url ?? '/', origin);
    asked.push(`UPGRADE ${pathname}`);
    socket.on('error', () => socket.destroy());
    if (pathname !== '/sync/live' || !sessions.has(cookie(req, 'session'))) {
      socket.destroy();
      return;
    }
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    http.once('close', () => socket.destroy());
    sockets.add(socket);
  });
  const sockets = new Set<{ destroy(): void }>();
  const listening = once(http, 'listening');
  http.listen(port, HOST);
  await listening;
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
  origin = `http://${HOST}:${address.port}`;
  return {
    origin,
    asked,
    created,
    state,
    tickets,
    expire: () => sessions.clear(),
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        http.close(() => resolve());
        http.closeAllConnections();
      }),
  };
}

/** What the attached native board shows, or null while there is none at that address. */
export async function boardText(app: ElectronApplication, url: string): Promise<string | null> {
  return inBoard(
    app,
    url,
    `typeof window.api === 'undefined' ? document.getElementById('title').textContent + ' ' + document.getElementById('live').textContent : 'bridge leaked'`,
  );
}

export async function pressInBoard(
  app: ElectronApplication,
  url: string,
  button: 'refresh' | 'sign-out',
): Promise<void> {
  await inBoard(app, url, `setTimeout(() => document.getElementById('${button}').click(), 0); ''`);
}

async function inBoard(
  app: ElectronApplication,
  url: string,
  script: string,
): Promise<string | null> {
  return app.evaluate(
    async ({ BrowserWindow, WebContentsView }, data) => {
      const window = BrowserWindow.getAllWindows().find((candidate) =>
        candidate.webContents.getURL().startsWith('file:'),
      );
      const view = window?.contentView.children.find(
        (child) => child instanceof WebContentsView && child.webContents.getURL() === data.url,
      );
      if (!(view instanceof WebContentsView) || view.webContents.isDestroyed()) return null;
      return String(await view.webContents.executeJavaScript(data.script));
    },
    { url, script },
  );
}
