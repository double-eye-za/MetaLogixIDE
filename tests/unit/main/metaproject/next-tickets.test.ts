import { expect, it, vi } from 'vitest';
import { NextClient } from '@main/metaproject/next-client';
import type { WebReply, WebRequest } from '@main/metaproject/web-session';
import { parseMetaprojectOrigin, remoteProjectId, remoteProjectUid } from '@shared/metaproject-contract';

vi.mock('electron', () => ({ net: {}, session: {} }));

const selected = parseMetaprojectOrigin('https://example.test', false);
if (!selected) throw new Error('invalid fixture origin');
const origin = selected;
const uid = remoteProjectUid.parse('0192f0c1-7a10-7000-8000-00000000002a');
const overview = {
  person: { id: 'p-1', name: 'Nora', mail: 'nora@example.test' }, companies: [{ id: 'c-1', name: 'North', create: true }],
  projects: [{ id: uid, key: 'BIL', name: 'Billing', company: 'c-1', address: '/bil/board', former: [27] }],
};

/** As the server sends it, with fields the IDE does not know. */
function ticket(key: string, more: object = {}) {
  return {
    id: `id-${key}`, key, title: `Title of ${key}`, project: 'Billing', column: { name: 'To do', kind: 'todo', limit: 3 }, who: null, mine: true,
    epic: null, due: '2027-01-15', priority: 'high', steps: { passed: 1, all: 3 }, address: `/ticket/${key}`, colour: 'red', ...more,
  };
}
const seen = (key: string, more: object = {}) => ({ id: `id-${key}`, key, title: `Title of ${key}`, project: 'Billing', column: { name: 'To do', kind: 'todo' }, who: null, mine: true, address: `/ticket/${key}`, ...more });
/** Where a ticket stands whose number another company uses too. */
const byId = '/ticket/0192f0c1-7a10-7000-8000-000000000301';

const json = (status: number, value: unknown): WebReply => ({ status, contentType: 'application/json', body: Buffer.from(JSON.stringify(value)) });
const missing = json(404, { error: 'missing' });
const mine = 'GET /api/tickets?mine=1';
const byKey = (key: string) => `GET /api/tickets?key=${key}&project=${uid}`;
const byKeys = (...keys: string[]) => `GET /api/tickets?keys=${keys.join('%2C')}&project=${uid}`;
const found = (...entries: [asked: string, ticket: unknown][]) => json(200, { found: entries.map(([asked, ticket]) => ({ asked, ticket })) });

function setup(answers: Record<string, WebReply>) {
  const all: Record<string, WebReply> = { 'GET /api/projects': json(200, overview), [mine]: json(200, { tickets: [] }), ...answers };
  const request = vi.fn<WebRequest>(async ({ method = 'GET', path }) => all[`${method} ${path}`] ?? missing);
  const rejected = vi.fn();
  const client = new NextClient({ origin, request, rejected, signal: new AbortController().signal });
  const asked = () => request.mock.calls.map(([{ method = 'GET', path }]) => `${method} ${path}`);
  return { tickets: client.tickets, request, rejected, asked, answers: all };
}

it('finds all tickets of a folder with one question about the linked project', async () => {
  const { tickets, asked } = setup({ [byKeys('BIL-7', 'SEC-1', 'OLD-4')]: found(['BIL-7', ticket('BIL-7')], ['OLD-4', ticket('BIL-9')]) });
  await expect(tickets.find(['BIL-7', 'SEC-1', 'OLD-4'], uid)).resolves.toEqual([{ asked: 'BIL-7', ticket: seen('BIL-7') }, { asked: 'OLD-4', ticket: seen('BIL-9') }]);
  expect(asked()).toEqual([byKeys('BIL-7', 'SEC-1', 'OLD-4')]);
});

it('takes an answer without tickets as one, and leaves out what it cannot read or did not ask for', async () => {
  const { tickets, answers } = setup({ [byKeys('BIL-7')]: found() });
  await expect(tickets.find(['BIL-7'], uid)).resolves.toEqual([]);
  answers[byKeys('BIL-7')] = found(['BIL-8', ticket('BIL-8')], ['BIL-7', ticket('BIL-7', { address: '/bil/board' })], ['BIL-7', ticket('BIL-7')]);
  await expect(tickets.find(['BIL-7'], uid)).resolves.toEqual([{ asked: 'BIL-7', ticket: seen('BIL-7') }]);
  answers[byKeys('BIL-7')] = json(200, { ticket: ticket('BIL-7') });
  await expect(tickets.find(['BIL-7'], uid)).rejects.toMatchObject({ reason: 'protocol' });
});

it('asks for the project behind a number from before the move, once', async () => {
  const { tickets, asked } = setup({ [byKeys('BIL-7')]: found(['BIL-7', ticket('BIL-7')]) });
  const former = remoteProjectId.parse(27);
  await expect(tickets.find(['BIL-7'], former)).resolves.toHaveLength(1);
  await expect(tickets.find(['BIL-7'], former)).resolves.toHaveLength(1);
  expect(asked().filter(entry => entry === 'GET /api/projects')).toHaveLength(1);
  await expect(tickets.find(['BIL-7'], remoteProjectId.parse(28))).rejects.toMatchObject({ reason: 'not-found' });
});

it('leaves a server without tickets alone once it has shown that', async () => {
  const { tickets, asked, rejected } = setup({ [mine]: missing });
  await expect(tickets.find(['BIL-7'], uid)).rejects.toMatchObject({ reason: 'unavailable' });
  for (const again of [() => tickets.find(['BIL-8'], uid), () => tickets.find([], uid), () => tickets.list(uid), () => tickets.page('BIL-7', uid)]) {
    await expect(again()).rejects.toMatchObject({ reason: 'unavailable' });
  }
  expect(asked()).toEqual([byKeys('BIL-7')]);
  expect(rejected).not.toHaveBeenCalled();
});

it('does not give up a server that has shown tickets because of one missing list', async () => {
  const { tickets, answers } = setup({ [byKeys('BIL-7')]: found(['BIL-7', ticket('BIL-7')]), [mine]: json(200, { tickets: [] }), [`${mine}&project=${uid}`]: missing });
  await tickets.find(['BIL-7'], uid);
  await expect(tickets.list(uid)).rejects.toMatchObject({ reason: 'not-found' });
  await expect(tickets.find(['BIL-7'], uid)).resolves.toHaveLength(1);
  answers[`${mine}&project=${uid}`] = json(200, { tickets: [ticket('BIL-7')] });
  await expect(tickets.list(uid)).resolves.toMatchObject({ here: [{ key: 'BIL-7' }] });
});

it('tells from the own list whether there are tickets when no branch names one, and asks for that once', async () => {
  const { tickets, asked } = setup({ [byKeys('BIL-7')]: found() });
  await expect(tickets.find([], uid)).resolves.toEqual([]);
  await expect(tickets.find([], uid)).resolves.toEqual([]);
  expect(asked()).toEqual([mine]);
  const other = setup({ [byKeys('BIL-7')]: found() });
  await other.tickets.find(['BIL-7'], uid);
  await expect(other.tickets.find([], uid)).resolves.toEqual([]);
  expect(other.asked()).toEqual([byKeys('BIL-7')]);
  const without = setup({ [mine]: missing });
  await expect(without.tickets.find([], uid)).rejects.toMatchObject({ reason: 'unavailable' });
  await expect(without.tickets.find(['BIL-7'], uid)).rejects.toMatchObject({ reason: 'unavailable' });
  expect(without.asked()).toEqual([mine]);
});

it('knows a missing ticket from a server without tickets when it opens one', async () => {
  const { tickets } = setup({ [byKey('OLD-4')]: json(200, { ticket: ticket('BIL-9') }) });
  await expect(tickets.page('OLD-4', uid)).resolves.toBe('/ticket/BIL-9');
  await expect(tickets.page('BIL-8', uid)).rejects.toMatchObject({ reason: 'not-found' });
  await expect(tickets.list(uid)).rejects.toMatchObject({ reason: 'unavailable' });
});

it('does not take a server that is out of reach for one without tickets', async () => {
  const { tickets, answers } = setup({ [mine]: json(503, {}), [byKeys('BIL-7')]: json(503, {}) });
  for (const keys of [[], ['BIL-7']]) await expect(tickets.find(keys, uid)).rejects.toMatchObject({ reason: 'network' });
  answers[byKeys('BIL-7')] = found(['BIL-7', ticket('BIL-7')]);
  await expect(tickets.find(['BIL-7'], uid)).resolves.toHaveLength(1);
});

it('lists my tickets of this project first and every other one once', async () => {
  const { tickets } = setup({
    [mine]: json(200, { tickets: [ticket('OPS-1', { project: 'Operations' }), ticket('BIL-7'), ticket('BIL-8')] }),
    [`${mine}&project=${uid}`]: json(200, { tickets: [ticket('BIL-7'), ticket('BIL-8')] }),
  });
  await expect(tickets.list(uid)).resolves.toEqual({ here: [seen('BIL-7'), seen('BIL-8')], elsewhere: [seen('OPS-1', { project: 'Operations' })] });
});

it('takes the address the server gives where two companies use the same letters', async () => {
  const twin = { id: 'id-twin', project: 'Bicycles', address: '/ticket/0192f0c1-7a10-7000-8000-000000000302' };
  const { tickets } = setup({
    [mine]: json(200, { tickets: [ticket('BIL-30', { address: byId }), ticket('BIL-30', twin)] }),
    [`${mine}&project=${uid}`]: json(200, { tickets: [ticket('BIL-30', { address: byId })] }),
    [byKey('BIL-30')]: json(200, { ticket: ticket('BIL-30', { address: byId }) }),
  });
  await expect(tickets.list(uid)).resolves.toEqual({ here: [seen('BIL-30', { address: byId })], elsewhere: [seen('BIL-30', twin)] });
  await expect(tickets.page('BIL-30', uid)).resolves.toBe(byId);
});

it('leaves out a ticket it cannot read and keeps the others', async () => {
  const odd = [ticket('BIL-1', { address: '/bil/board' }), ticket('BIL-2', { column: { name: 'Later', kind: 'later' } }), null, 'BIL-3', {}];
  const { tickets, answers } = setup({ [mine]: json(200, { tickets: [...odd, ticket('BIL-7')] }), [`${mine}&project=${uid}`]: json(200, { tickets: odd }) });
  await expect(tickets.list(uid)).resolves.toEqual({ here: [], elsewhere: [seen('BIL-7')] });
  for (const body of [{}, { tickets: 'none' }, { tickets: { 0: ticket('BIL-7') } }, []]) {
    answers[mine] = json(200, body);
    await expect(tickets.list(uid)).rejects.toMatchObject({ reason: 'protocol' });
  }
});

it('searches everything the person may work on, whatever they type', async () => {
  const { tickets, asked } = setup({
    [`GET /api/tickets?q=pay+%26+go%3F&project=${uid}`]: json(200, { tickets: [] }),
    'GET /api/tickets?q=pay+%26+go%3F': json(200, { tickets: [ticket('OPS-1', { mine: false, who: 'Jonas' })] }),
  });
  await expect(tickets.list(uid, 'pay & go?')).resolves.toEqual({ here: [], elsewhere: [seen('OPS-1', { mine: false, who: 'Jonas' })] });
  expect(asked().filter(entry => entry.includes('mine'))).toEqual([]);
});

it('starts a ticket with one write from its own origin', async () => {
  const started = ticket('BIL-7', { column: { name: 'In progress', kind: 'progress' }, who: 'Nora' });
  const { tickets, request } = setup({ 'POST /api/tickets/start': json(200, { ticket: started }) });
  await expect(tickets.start('id-BIL-7')).resolves.toEqual(seen('BIL-7', { column: { name: 'In progress', kind: 'progress' }, who: 'Nora' }));
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/tickets/start', method: 'POST', json: { ticket: 'id-BIL-7' }, sameOrigin: true }));
});

it.each<[number, object, object]>([
  [403, { refusal: 'rights' }, { reason: 'denied', detail: 'no-right' }],
  [403, { refusal: 'origin' }, { reason: 'denied', detail: undefined }],
  [409, { refusal: 'paused' }, { reason: 'denied', detail: 'paused' }],
  [409, { refusal: 'busy' }, { reason: 'denied', detail: 'not-started' }],
  [409, {}, { reason: 'denied', detail: 'not-started' }],
  [400, {}, { reason: 'protocol' }],
  [403, { code: 'REFUSED' }, { reason: 'denied', detail: undefined }],
  [404, {}, { reason: 'not-found' }],
  [500, {}, { reason: 'network' }],
])('explains why a ticket was not started (%i %j)', async (status, body, expected) => {
  const { tickets, request, rejected } = setup({ 'POST /api/tickets/start': json(status, body) });
  await expect(tickets.start('id-BIL-7')).rejects.toMatchObject(expected);
  expect(request).toHaveBeenCalledOnce();
  expect(rejected).not.toHaveBeenCalled();
});

it.each<[string, object]>([
  ['another origin', { address: 'https://other.test/ticket/BIL-7' }], ['an address that leaves the server', { address: '@other.test/' }],
  ['a page that is no ticket', { address: '/bil/board' }], ['a page below a ticket', { address: `${byId}/edit` }], ['an unknown state', { column: { name: 'Later', kind: 'later' } }],
  ['a number of another form', { key: 'BIL-7/../../api' }], ['no title', { title: undefined }],
])('does not believe a ticket with %s', async (_name, more) => {
  const { tickets } = setup({ [byKey('BIL-7')]: json(200, { ticket: ticket('BIL-7', more) }) });
  await expect(tickets.page('BIL-7', uid)).rejects.toMatchObject({ reason: 'protocol' });
});

it('reports an ended session, also when a ticket is started', async () => {
  const start = setup({ 'POST /api/tickets/start': json(401, { code: 'REFUSED' }) });
  await expect(start.tickets.start('id-BIL-7')).rejects.toMatchObject({ reason: 'expired' });
  expect(start.rejected).toHaveBeenCalledOnce();
  const { tickets, rejected } = setup({ [byKeys('BIL-7')]: json(401, { code: 'REFUSED' }) });
  await expect(tickets.find(['BIL-7'], uid)).rejects.toMatchObject({ reason: 'expired' });
  expect(rejected).toHaveBeenCalledOnce();
});
