import { expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssignmentService } from '@main/metaproject/assignment-service';
import { BoardController } from '@main/metaproject/board-controller';
import { MetaprojectClient } from '@main/metaproject/client';
import type { SessionTransport } from '@main/metaproject/session-service';
import type { Project } from '@shared/types';
import { EARLIER_METAPROJECT_ADDRESSES, METAPROJECT_ADDRESS } from '@shared/metaproject-address';
import { metaprojectRequests, parseMetaprojectOrigin, remoteProjectId, remoteProjectUid, type MetaprojectOrigin } from '@shared/metaproject-contract';

vi.mock('electron', () => ({ net: {}, session: {} }));

const uid = remoteProjectUid.parse('0192f0c1-7a10-7000-8000-00000000002a');
const at = (address: string): MetaprojectOrigin => {
  const parsed = parseMetaprojectOrigin(address, false);
  if (!parsed) throw new Error('invalid fixture');
  return parsed;
};
const selected = at('https://example.test');
const origin = selected;

function setup(text: string, stored: unknown = undefined, origin = selected) {
  const dir = mkdtempSync(join(tmpdir(), 'text-ids-'));
  const path = join(dir, '.metaproject.yaml');
  writeFileSync(path, text);
  const project: Project = { id: 1, rootId: 2, path: dir, name: 'local', metaprojectProjectId: null, linkedChatChannelId: null, lastOpenedAt: null, firstLaunchedAt: null, hidden: false, pinned: false, config: {} };
  const request = vi.fn();
  const client = new MetaprojectClient({ origin, userId: 4, signal: new AbortController().signal, request, jar: { cookies: { get: vi.fn() }, getUserAgent: vi.fn() }, changed: vi.fn(), rejected: vi.fn(), forward: vi.fn() });
  const transport: SessionTransport = { authenticate: vi.fn(), client: () => client, retire: vi.fn() };
  const live = { client, origin, transport, controller: new AbortController(), epoch: 9 };
  const session = { snapshot: () => ({ epoch: 9, phase: 'signed-out', configuredOrigin: origin, origin }) as const, client: () => live, expire: vi.fn(), logout: vi.fn() };
  const assignments = new AssignmentService({
    projects: { get: () => project, listByRoot: () => [project], clearLegacyMetaprojectLink: vi.fn() },
    roots: { list: () => [{ id: 2, path: dir, addedAt: '', sortOrder: 0 }] },
    settings: { readMetaprojectPrivate: key => key === 'metaproject_moved_origins_v1' ? stored : undefined, writeMetaprojectPrivate: vi.fn() }, session, allowLoopback: false, changed: vi.fn(),
  });
  const openExternal = vi.fn(async () => undefined);
  const guest = vi.fn();
  const board = new BoardController({ assignments, session, guest, openExternal, state: vi.fn(), candidate: vi.fn(), returnFocus: vi.fn() });
  const current = assignments.get(1);
  if (!current.ok || !('revision' in current.value)) throw new Error('invalid assignment fixture');
  return { assignments, assignment: current.value, board, client, guest, openExternal, request, text: () => readFileSync(path, 'utf8'), remove: () => rmSync(dir, { force: true, recursive: true }) };
}

const linked = `# kept\nproject_id: ${uid}\nmetaproject_origin: ${origin}\n`;

it('reads a link by text id and saves one without touching the rest of the file', async () => {
  const { assignments, assignment, client, text, remove } = setup('# kept\n');
  try {
    Object.assign(client, { listProjects: async () => [{ uid, name: 'remote' }], checkProject: async () => undefined });
    const input = metaprojectRequests['metaproject:assignment-save'].parse({ projectId: 1, epoch: 9, revision: assignment.revision, operationId: 'f075563b-d4ff-42f4-88f2-5feec34487e9', remoteId: uid });
    const saved = await assignments.save(input, () => true);
    expect(saved).toMatchObject({ ok: true, value: { kind: 'assigned', assignment: { kind: 'linked', remoteUid: uid, origin } } });
    expect(saved.ok && saved.value.kind === 'assigned' && saved.value.assignment).not.toHaveProperty('remoteId');
    expect(text()).toBe(linked);
  } finally { remove(); }
});

it('reports a project of the new server as not found on the earlier one, without asking for it', async () => {
  const { assignment, board, guest, request, text, remove } = setup(linked);
  try {
    const context = metaprojectRequests['metaproject:board-open'].parse({ projectId: 1, revision: assignment.revision, epoch: 9, viewId: '274b7644-ec5c-40e0-bd95-7164b1502bfb' });
    await expect(board.open(context, 1)).resolves.toMatchObject({ ok: true, value: { phase: 'error', reason: 'not-found' } });
    expect(request).not.toHaveBeenCalled();
    expect(guest).not.toHaveBeenCalled();
    expect(text()).toBe(linked);
  } finally { remove(); }
});

it('opens the page of a text id in the browser', async () => {
  const { assignment, board, openExternal, remove } = setup(linked);
  try {
    const target = metaprojectRequests['metaproject:board-browser'].parse({ projectId: 1, revision: assignment.revision });
    await expect(board.browser(target)).resolves.toEqual({ ok: true, value: undefined });
    expect(openExternal).toHaveBeenCalledWith(`${origin}/${uid}/board`);
  } finally { remove(); }
});

it.each([[{ 'https://before.test': origin }, 'linked'], [{ 'https://before.test': 'https://other.test' }, 'origin-mismatch'], [null, 'origin-mismatch']])('reads a link to an earlier address with the known moves %j', (moves, kind) => {
  const old = 'project_id: 27\nmetaproject_origin: https://before.test\n';
  const { assignment, text, remove } = setup(old, moves);
  try {
    expect(assignment).toMatchObject({ kind, remoteId: 27, origin: kind === 'linked' ? origin : 'https://before.test' });
    expect(text()).toBe(old);
  } finally { remove(); }
});

const [earlier = '', another = ''] = EARLIER_METAPROJECT_ADDRESSES;
it.each<[string, string | number, string, string, string]>([
  ...EARLIER_METAPROJECT_ADDRESSES.map((address): [string, number, string, string, string] => ['a folder linked before the move', 27, address, METAPROJECT_ADDRESS, 'linked']),
  ['a text id under an earlier address', uid, earlier, METAPROJECT_ADDRESS, 'linked'],
  ['a folder linked since, while the earlier server is back', 27, METAPROJECT_ADDRESS, earlier, 'linked'],
  ['a folder linked under another earlier address', 27, another, earlier, 'linked'],
  ['a text id, which the earlier server does not know', uid, METAPROJECT_ADDRESS, earlier, 'origin-mismatch'],
  ['another server', 27, 'https://before.test', METAPROJECT_ADDRESS, 'origin-mismatch'],
  ['the company server, while another one is in use', 27, earlier, 'https://example.test', 'origin-mismatch'],
])('knows the addresses of the company without having seen it move: %s', async (_name, id, link, current, kind) => {
  const old = `project_id: ${id}\nmetaproject_origin: ${link}\n`;
  const { assignment, board, openExternal, text, remove } = setup(old, undefined, at(current));
  try {
    expect(assignment).toMatchObject({ kind, origin: kind === 'linked' ? current : link });
    await board.browser(metaprojectRequests['metaproject:board-browser'].parse({ projectId: 1, revision: assignment.revision }));
    expect(openExternal.mock.calls).toEqual(kind === 'linked' ? [[typeof id === 'number' ? `${current}/projects/${id}` : `${current}/${id}/board`]] : []);
    expect(text()).toBe(old);
  } finally { remove(); }
});

it('keeps numbers apart from text ids on the earlier server', async () => {
  const { client, request, remove } = setup('');
  try {
    request.mockResolvedValue({ status: 200, contentType: 'application/json', body: Buffer.from('{"success":true,"project":{"id":27,"name":"remote"}}') });
    await expect(client.checkProject(remoteProjectId.parse(27))).resolves.toBeUndefined();
    await expect(client.checkProject(uid)).rejects.toMatchObject({ reason: 'not-found' });
    expect(request).toHaveBeenCalledOnce();
  } finally { remove(); }
});
