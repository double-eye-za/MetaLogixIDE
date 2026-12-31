import { expect, it, vi } from 'vitest';
import type { TicketClient } from '@main/metaproject/next-tickets';
import { TicketService } from '@main/metaproject/ticket-service';
import { WebFailure } from '@main/metaproject/web-session';
import { metaprojectRequests, parseMetaprojectOrigin, remoteProjectUid } from '@shared/metaproject-contract';

vi.mock('electron', () => ({ net: {}, session: {} }));

const selected = parseMetaprojectOrigin('https://example.test', false);
if (!selected) throw new Error('invalid fixture origin');
const origin = selected;
const remoteUid = remoteProjectUid.parse('0192f0c1-7a10-7000-8000-00000000002a');
const linked = { kind: 'linked' as const, projectId: 7, localName: 'seven', localPath: '/seven', revision: 'a'.repeat(64), origin, remoteUid };
const ask = metaprojectRequests['metaproject:tickets-find'].parse({ projectId: 7, epoch: 1, keys: ['BIL-7'] });

function setup({ tickets = true, assignment = linked as object } = {}) {
  const client = { find: vi.fn<TicketClient['find']>(async () => []), list: vi.fn<TicketClient['list']>(async () => ({ here: [], elsewhere: [] })), start: vi.fn<TicketClient['start']>(), page: vi.fn<TicketClient['page']>() };
  let live: object | null = { client: tickets ? { tickets: client } : {} };
  const service = new TicketService({
    assignments: { get: () => ({ ok: true, value: assignment as typeof linked }) },
    session: { snapshot: () => ({ epoch: 1, phase: 'signed-out', origin, configuredOrigin: origin }), client: epoch => epoch === 1 ? live as never : null },
  });
  return { service, client, end: () => { live = null; } };
}

it('asks for the project the folder is linked to', async () => {
  const { service, client } = setup();
  await expect(service.find(ask)).resolves.toEqual({ ok: true, value: [] });
  expect(client.find).toHaveBeenCalledWith(['BIL-7'], remoteUid);
  for (const words of [undefined, '', '   ']) await service.list(metaprojectRequests['metaproject:tickets-list'].parse({ projectId: 7, epoch: 1, words }));
  expect(client.list.mock.calls).toEqual([[remoteUid, undefined], [remoteUid, undefined], [remoteUid, undefined]]);
});

it('has no tickets on a server without them', async () => {
  await expect(setup({ tickets: false }).service.find(ask)).resolves.toEqual({ ok: false, reason: 'unavailable' });
});

it.each(['unlinked', 'origin-mismatch', 'unconfirmed', 'invalid'])('asks nothing for a folder that is %s', async kind => {
  const { service, client } = setup({ assignment: { ...linked, kind } });
  await expect(service.find(ask)).resolves.toEqual({ ok: false, reason: 'unavailable' });
  expect(client.find).not.toHaveBeenCalled();
});

it('says who has to act when the session is over', async () => {
  const { service, client, end } = setup();
  await expect(service.find({ ...ask, epoch: 0 })).resolves.toEqual({ ok: false, reason: 'stale' });
  client.find.mockImplementation(async () => { end(); return []; });
  await expect(service.find(ask)).resolves.toEqual({ ok: false, reason: 'stale' });
  await expect(service.find(ask)).resolves.toEqual({ ok: false, reason: 'signed-out' });
});

it('passes on why a ticket was not started', async () => {
  const { service, client } = setup();
  client.start.mockRejectedValue(new WebFailure('denied', undefined, 'not-started'));
  await expect(service.start({ projectId: ask.projectId, epoch: 1, ticket: 'id-1' })).resolves.toEqual({ ok: false, reason: 'denied', detail: 'not-started' });
});

it('takes numbers in the form of a ticket only', () => {
  const find = metaprojectRequests['metaproject:tickets-find'];
  const keys = (...values: string[]) => find.safeParse({ projectId: 7, epoch: 1, keys: values }).success;
  expect(keys()).toBe(true);
  expect(keys('BIL-7', 'MPE-633')).toBe(true);
  for (const key of ['bil-7', 'BIL-0', 'BIL-07', 'BIL', 'BIL-7/x', 'BIL-7&mine=1', '']) expect(keys(key)).toBe(false);
  expect(keys(...Array.from({ length: 101 }, () => 'BIL-7'))).toBe(false);
});
