import { expect, it, vi } from 'vitest';
import { detectServer } from '@main/metaproject/server-detection';
import { WebFailure, type WebReply, type WebRequest } from '@main/metaproject/web-session';
import { parseMetaprojectOrigin } from '@shared/metaproject-contract';

vi.mock('electron', () => ({ net: {}, session: {} }));

const signal = new AbortController().signal;

function origin() {
  const parsed = parseMetaprojectOrigin('https://example.test', false);
  if (!parsed) throw new Error('invalid fixture origin');
  return parsed;
}

function json(value: unknown, status = 200): WebReply {
  return { status, contentType: 'application/json', body: Buffer.from(JSON.stringify(value)) };
}

function announce(url: string): WebReply {
  return json({ mcpServers: { metaproject: { type: 'http', url } } });
}

it('recognizes the new server by the address it announces, without a session', async () => {
  const request = vi.fn<WebRequest>(async () => announce('https://example.test/mcp'));
  await expect(detectServer(origin(), request, signal)).resolves.toBe('next');
  expect(request.mock.calls).toEqual([[{ path: '/api/agents/mcp.json', signal }]]);
});

it.each<[string, WebReply]>([
  ['a redirect to its sign-in page', { status: 302, location: '/auth/login?next=%2Fapi%2Fagents%2Fmcp.json' }],
  ['an unknown address', json({ success: false }, 404)],
  ['a refused address', json({ success: false }, 401)],
  ['a forbidden address', json({ success: false }, 403)],
  ['a web page', { status: 200, contentType: 'text/html', body: Buffer.from('<h1>Metaproject</h1>') }],
  ['other JSON', json({ success: true })],
  ['broken JSON', { status: 200, contentType: 'application/json', body: Buffer.from('{') }],
])('takes %s as the answer of the current server', async (_name, reply) => {
  await expect(detectServer(origin(), async () => reply, signal)).resolves.toBe('classic');
});

it.each<[number, string]>([[500, 'network'], [502, 'network'], [503, 'network'], [408, 'network'], [429, 'throttled']])('does not decide on a passing failure (%i)', async (status, reason) => {
  await expect(detectServer(origin(), async () => json({}, status), signal)).rejects.toMatchObject({ reason });
});

it('does not decide when the network fails', async () => {
  const request: WebRequest = async () => { throw new WebFailure('network'); };
  await expect(detectServer(origin(), request, signal)).rejects.toMatchObject({ reason: 'network' });
});

it('does not trust an announcement for another address', async () => {
  for (const url of ['https://other.test/mcp', 'http://example.test/mcp', 'https://example.test/mcp/', 'https://example.test.other.test/mcp']) {
    await expect(detectServer(origin(), async () => announce(url), signal)).rejects.toMatchObject({ reason: 'protocol' });
  }
});

it('asks again every time, so a server that changes is noticed', async () => {
  const request = vi.fn<WebRequest>().mockResolvedValueOnce(json({}, 404)).mockResolvedValueOnce(announce('https://example.test/mcp')).mockResolvedValueOnce(json({}, 404));
  await expect(detectServer(origin(), request, signal)).resolves.toBe('classic');
  await expect(detectServer(origin(), request, signal)).resolves.toBe('next');
  await expect(detectServer(origin(), request, signal)).resolves.toBe('classic');
});
