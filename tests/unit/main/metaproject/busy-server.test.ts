import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextClient } from '@main/metaproject/next-client';
import type { WebReply, WebRequest } from '@main/metaproject/web-session';
import { parseMetaprojectOrigin, remoteProjectUid } from '@shared/metaproject-contract';

vi.mock('electron', () => ({ net: {}, session: {} }));

const selected = parseMetaprojectOrigin('https://example.test', false);
if (!selected) throw new Error('invalid fixture origin');
const origin = selected;
const uid = remoteProjectUid.parse('0192f0c1-7a10-7000-8000-00000000002a');
const json = (status: number, value: unknown, more: object = {}): WebReply => ({ status, contentType: 'application/json', body: Buffer.from(JSON.stringify(value)), ...more });
/** What the new server says while a company has too much to do at once. Nothing was saved then. */
const busy = json(503, { error: 'Busy' }, { retryAfter: '2' });
const ticket = { id: 'id-7', key: 'BIL-7', title: 'Show the due date', project: 'Billing', column: { name: 'In progress', kind: 'progress' }, who: null, mine: true, address: '/ticket/BIL-7' };
const overview = {
  person: { id: 'p-1', name: 'Nora', mail: 'nora@example.test' }, companies: [{ id: 'c-1', name: 'North', create: true }],
  projects: [{ id: uid, key: 'BIL', name: 'Billing', company: 'c-1', address: '/bil/board', former: [27] }],
};

function setup(...replies: WebReply[]) {
  const request = vi.fn<WebRequest>();
  for (const reply of replies) request.mockResolvedValueOnce(reply);
  const controller = new AbortController();
  return { request, controller, client: new NextClient({ origin, request, rejected: vi.fn(), signal: controller.signal }) };
}
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('asks once more when the server is busy for a moment', async () => {
  const { client, request } = setup(busy, json(200, { found: [{ asked: 'BIL-7', ticket }] }));
  const pending = client.tickets.find(['BIL-7'], uid);
  await vi.advanceTimersByTimeAsync(1999);
  expect(request).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  await expect(pending).resolves.toEqual([{ asked: 'BIL-7', ticket }]);
});

it('moves a ticket after the pause, and loads the projects after one', async () => {
  const first = setup(busy, json(200, { ticket }));
  const started = first.client.tickets.start('id-7');
  await vi.advanceTimersByTimeAsync(2000);
  await expect(started).resolves.toEqual(ticket);
  const second = setup(busy, json(200, overview));
  const projects = second.client.listProjects();
  await vi.advanceTimersByTimeAsync(2000);
  await expect(projects).resolves.toHaveLength(1);
});

it.each([
  ['stays busy', [busy, busy], 2],
  ['names no pause', [json(503, {})], 1],
  ['wants a long pause', [json(503, {}, { retryAfter: '60' })], 1],
  ['is broken', [json(500, {}, { retryAfter: '2' })], 1],
])('gives up when the server %s', async (_name, replies, asked) => {
  const { client, request } = setup(...replies);
  const pending = expect(client.tickets.start('id-7')).rejects.toMatchObject({ reason: 'network' });
  await vi.advanceTimersByTimeAsync(60_000);
  await pending;
  expect(request).toHaveBeenCalledTimes(asked);
});

it('never creates a project twice', async () => {
  const { client, request } = setup(json(200, overview), busy);
  const pending = expect(client.createProject({ name: 'Website', company: 'c-1' })).rejects.toMatchObject({ reason: 'network' });
  await vi.advanceTimersByTimeAsync(60_000);
  await pending;
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not wait any longer once the session is over', async () => {
  const { client, controller, request } = setup(busy);
  request.mockImplementation(async ({ signal }) => { if (signal.aborted) throw new Error('stale'); return busy; });
  const pending = expect(client.tickets.find(['BIL-7'], uid)).rejects.toThrow('stale');
  await vi.advanceTimersByTimeAsync(10);
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  await pending;
});
