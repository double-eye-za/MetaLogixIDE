import { expect, it } from 'vitest';
import { editMetaprojectAssignment, parseAssignmentDocument } from '@shared/parse-metaproject';
import { metaprojectRequests, parseMetaprojectOrigin, remoteProjectId, remoteProjectUid } from '@shared/metaproject-contract';
import { assignmentLink, projectNumber, projectRef, remoteBoardUrl, remoteRef, ticketUrl } from '@shared/metaproject-ref';

const uid = remoteProjectUid.parse('0192f0c1-7a10-7000-8000-00000000002a');
const number = remoteProjectId.parse(27);

it('keeps the form of the link file when it holds a text id', () => {
  const original = 'name: Folder\r\nproject_id: "PROJ-27"  # stable\r\nmetaproject_origin: https://example.test\r\n';
  const doc = parseAssignmentDocument(original);
  if (!doc) throw new Error('unsupported fixture');
  const text = editMetaprojectAssignment(doc, { id: uid, origin: 'https://example.test' });
  expect(text).toBe(`name: Folder\r\nproject_id: "${uid}"  # stable\r\nmetaproject_origin: https://example.test\r\n`);
  expect(parseAssignmentDocument(text)).toMatchObject({ projectId: uid, origin: 'https://example.test' });
  expect(parseAssignmentDocument(`project_id: ${uid}\n`)).toMatchObject({ projectId: uid, origin: null });
});

it.each(['board', 'mpe', uid.toUpperCase(), uid.slice(1), `${uid}0`, `X-${uid}`])('still refuses a link that is neither a number nor a text id: %s', value => {
  expect(parseAssignmentDocument(`project_id: ${value}\n`)).toBeNull();
});

it('accepts a number or a text id for a new link, but no number written as text', () => {
  const save = metaprojectRequests['metaproject:assignment-save'];
  const request = { projectId: 1, epoch: 1, revision: '0'.repeat(64), operationId: 'd69f61c5-3efe-43dc-bd49-0f9b553497cd' };
  expect(save.safeParse({ ...request, remoteId: uid }).success).toBe(true);
  expect(save.safeParse({ ...request, remoteId: 27 }).success).toBe(true);
  for (const remoteId of ['27', '', '../27', `${uid}/board`]) expect(save.safeParse({ ...request, remoteId }).success).toBe(false);
});

it('names a project by its number and links to its page on either server', () => {
  const origin = parseMetaprojectOrigin('https://example.test', false);
  if (!origin) throw new Error('invalid fixture');
  expect(assignmentLink(number)).toEqual({ remoteId: 27 });
  expect(assignmentLink(uid)).toEqual({ remoteUid: uid });
  expect([number, uid].map(ref => remoteRef(assignmentLink(ref)))).toEqual([27, uid]);
  expect([projectRef({ id: number, name: 'Old' }), projectRef({ uid, name: 'New' })]).toEqual([27, uid]);
  expect([number, uid].map(projectNumber)).toEqual(['#27', null]);
  expect(remoteBoardUrl({ remoteId: number, origin })).toBe('https://example.test/projects/27/kanban');
  expect(remoteBoardUrl({ remoteUid: uid, origin })).toBe(`https://example.test/${uid}/board`);
  expect(ticketUrl(origin, 'MPE-633')).toBe('https://example.test/ticket/MPE-633');
});
