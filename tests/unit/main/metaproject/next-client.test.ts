import { expect, it, vi } from 'vitest';
import { NextClient } from '@main/metaproject/next-client';
import type { WebReply, WebRequest } from '@main/metaproject/web-session';
import { parseMetaprojectOrigin, remoteProjectId, remoteProjectUid } from '@shared/metaproject-contract';

vi.mock('electron', () => ({ net: {}, session: {} }));

const selected = parseMetaprojectOrigin('https://example.test', false);
if (!selected) throw new Error('invalid fixture origin');
const origin = selected;
const uid = remoteProjectUid.parse('0192f0c1-7a10-7000-8000-00000000002a');
const person = { id: 'p-1', name: 'Nora', mail: 'nora@example.test' };
const north = { id: 'c-1', name: 'North', create: true };
const south = { id: 'c-2', name: 'South', create: true };
const partner = { id: 'c-3', name: 'Partner', create: false };
const billing = { id: uid, key: 'BIL', name: 'Billing', company: 'c-1', address: '/bil/board', former: [27, 31] };

function json(status: number, value: unknown): WebReply {
  return { status, contentType: 'application/json', body: Buffer.from(JSON.stringify(value)) };
}

function setup(companies: object[] = [north], projects: object[] = [billing], reply: WebReply = json(201, { project: { ...billing, former: [] } })) {
  const request = vi.fn<WebRequest>(async ({ method }) => method === 'POST' ? reply : json(200, { person, companies, projects }));
  const rejected = vi.fn();
  const client = new NextClient({ origin, request, rejected, signal: new AbortController().signal });
  const writes = () => request.mock.calls.map(([input]) => input).filter(input => input.method === 'POST');
  return { client, request, rejected, writes };
}

it('lists projects by text id and names the company only where there are several', async () => {
  await expect(setup().client.listProjects()).resolves.toEqual([{ uid, name: 'Billing', identifier: 'BIL' }]);
  await expect(setup([north, partner]).client.listProjects()).resolves.toEqual([{ uid, name: 'Billing', identifier: 'BIL', company: 'North' }]);
});

it('finds the board of a text id and of a number from before the move', async () => {
  const { client } = setup();
  for (const remote of [uid, 27, 31].map(value => typeof value === 'number' ? remoteProjectId.parse(value) : value)) {
    await expect(client.checkProject(remote)).resolves.toBe('/bil/board');
  }
});

it('does not guess a project for an unknown or ambiguous number', async () => {
  await expect(setup().client.checkProject(remoteProjectId.parse(28))).rejects.toMatchObject({ reason: 'not-found' });
  await expect(setup([north], []).client.checkProject(uid)).rejects.toMatchObject({ reason: 'not-found' });
  const twin = { ...billing, id: uid.replace(/a$/, 'b'), address: '/two/board' };
  await expect(setup([north], [billing, twin]).client.checkProject(remoteProjectId.parse(27))).rejects.toMatchObject({ reason: 'not-found' });
});

it.each(['https://other.test/bil/board', '//other.test/board', '/bil/board?next=1', '/bil/../api/board', '/api/projects', '/auth/login', 'bil/board', ''])('does not open an address that is no board: %s', async address => {
  const { client } = setup([north], [{ ...billing, address }]);
  await expect(client.checkProject(uid)).rejects.toMatchObject({ reason: 'protocol' });
});

it('creates in the only possible company without asking', async () => {
  const { client, writes } = setup([north, partner]);
  await expect(client.companies()).resolves.toEqual([{ id: 'c-1', name: 'North' }]);
  await expect(client.createProject({ name: 'Billing' })).resolves.toMatchObject({ uid, name: 'Billing' });
  expect(writes()).toEqual([expect.objectContaining({ path: '/api/projects', json: { company: 'c-1', name: 'Billing' }, sameOrigin: true })]);
});

it('creates in the chosen company and never in a guessed one', async () => {
  const { client, writes } = setup([north, south]);
  await expect(client.companies()).resolves.toHaveLength(2);
  await expect(client.createProject({ name: 'Billing' })).rejects.toMatchObject({ reason: 'invalid-input' });
  expect(writes()).toEqual([]);
  await client.createProject({ name: 'Billing', company: 'c-2' });
  expect(writes()[0]?.json).toEqual({ company: 'c-2', name: 'Billing' });
  await expect(setup([partner]).client.createProject({ name: 'Billing' })).rejects.toMatchObject({ reason: 'denied' });
});

it.each([{ description: 'What it is for' }, { projectType: 'sprint' as const }])('refuses what the new server cannot keep instead of dropping it: %j', async extra => {
  const { client, request } = setup();
  await expect(client.createProject({ name: 'Billing', ...extra })).rejects.toMatchObject({ reason: 'invalid-input' });
  expect(request).not.toHaveBeenCalled();
});

it.each<[number, object, object]>([
  [400, { code: 'REFUSED' }, { reason: 'invalid-input' }],
  [403, { code: 'REFUSED' }, { reason: 'denied', detail: undefined }],
  [409, { refusal: 'paused' }, { reason: 'denied', detail: 'paused' }],
  [409, { refusal: 'taken' }, { reason: 'denied', detail: 'not-created' }],
  [500, {}, { reason: 'network' }],
])('explains why nothing was created (%i %j)', async (status, body, expected) => {
  const { client, writes, rejected } = setup([north], [], json(status, body));
  await expect(client.createProject({ name: 'Billing' })).rejects.toMatchObject(expected);
  expect(writes()).toHaveLength(1);
  expect(rejected).not.toHaveBeenCalled();
});

it.each<[string, WebReply]>([['an ended session', json(401, { code: 'REFUSED' })], ['the sign-in page of the earlier server', { status: 302, location: '/auth/login?next=%2Fapi%2Fprojects' }]])('reports %s once', async (_name, reply) => {
  const { client, request, rejected } = setup();
  request.mockResolvedValue(reply);
  await expect(client.listProjects()).rejects.toMatchObject({ reason: 'expired' });
  expect(rejected).toHaveBeenCalledOnce();
});

it('opens no connection and asks for nothing on its own', async () => {
  vi.useFakeTimers();
  try {
    const { client, request } = setup();
    client.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(request).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
