import { expect, it, vi } from 'vitest';
import { MetaprojectClient } from '@main/metaproject/client';
import type { RememberedAccount, RememberedGrant } from '@main/metaproject/remembered-account';
import { SessionService, type SessionTransport } from '@main/metaproject/session-service';
import type { AuthenticationResult, CodeRequest } from '@main/metaproject/web-session';
import { accountId, accountUid, parseMetaprojectOrigin, type MetaprojectActor } from '@shared/metaproject-contract';

vi.mock('electron', () => ({ net: {}, session: {} }));

const selected = parseMetaprojectOrigin('https://example.test', false);
if (!selected) throw new Error('invalid fixture origin');
const origin = selected;
const uid = accountUid.parse('p-1');
const actor: MetaprojectActor = { id: null, uid, username: 'nora@example.test' };
const signedIn: AuthenticationResult = { ok: true, value: actor };
const attemptId = 'c6a1f0a4-6a3e-4f0e-9d6b-2f0c7f0d5a11';
const credentials = { username: 'nora@example.test', password: 'fixture-only' };
const number = accountId.parse(3);

function setup(actorId: RememberedGrant['actorId'] = uid) {
  const grant = { grantId: 'a7e66190-1d27-4e5c-80c0-c13080a3a9be', origin, actorId };
  const confirm = vi.fn<CodeRequest['confirm']>(async () => signedIn);
  const codeRequired: CodeRequest = { ok: false, reason: 'code-required', confirm };
  const account = {
    current: vi.fn<RememberedAccount['current']>(() => grant), credentials: vi.fn<RememberedAccount['credentials']>(async () => credentials),
    forget: vi.fn<RememberedAccount['forget']>(async () => ({ committed: true })), save: vi.fn<RememberedAccount['save']>(async () => ({ remembered: true })),
    clearLegacy: vi.fn<RememberedAccount['clearLegacy']>(async () => true),
  };
  const client = Object.create(MetaprojectClient.prototype) as MetaprojectClient;
  client.start = vi.fn();
  const transport = {
    authenticate: vi.fn<SessionTransport['authenticate']>(async () => codeRequired),
    client: vi.fn<SessionTransport['client']>(() => client), retire: vi.fn<SessionTransport['retire']>(async () => undefined),
  };
  const service = new SessionService({ configuredOrigin: origin, allowLoopback: false, account, transport: () => transport, publish: vi.fn(), chat: vi.fn() });
  const login = () => service.login({ ...credentials, epoch: service.snapshot().epoch, attemptId, remember: true });
  const code = (text = '123456') => service.confirmCode({ attemptId: idOf(service), epoch: service.snapshot().epoch, code: text });
  return { service, account, transport, confirm, codeRequired, login, code };
}

function idOf(service: SessionService): string {
  const snapshot = service.snapshot();
  return 'attemptId' in snapshot ? snapshot.attemptId : attemptId;
}

const wrong = (confirm: CodeRequest['confirm']): CodeRequest => ({ ok: false, reason: 'code-required', confirm, problem: { ok: false, reason: 'rejected', detail: 'wrong-code' } });
const settled = () => new Promise(resolve => setTimeout(resolve, 5));

it('publishes nobody until the code is right, then remembers the account', async () => {
  const { service, account, transport, confirm, login, code } = setup();
  await expect(login()).resolves.toMatchObject({ ok: true, value: { phase: 'needs-code', attemptId, epoch: 1 } });
  expect(service.client(1)).toBeNull();
  expect(account.save).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce(wrong(confirm));
  await expect(code('000000')).resolves.toEqual({ ok: false, reason: 'rejected', detail: 'wrong-code' });
  expect(service.snapshot()).toMatchObject({ phase: 'needs-code', attemptId, epoch: 1 });
  await expect(code()).resolves.toMatchObject({ ok: true, value: { phase: 'signed-in', actor, remembered: true, epoch: 1 } });
  expect(confirm.mock.calls.map(([typed]) => typed)).toEqual(['000000', '123456']);
  expect(account.save).toHaveBeenCalledWith(origin, uid, credentials, expect.any(Function));
  expect(transport.authenticate).toHaveBeenCalledOnce();
  service.dispose();
});

it('accepts a code only for the attempt that asked, and one at a time', async () => {
  const { service, confirm, login, code } = setup();
  await expect(code()).resolves.toEqual({ ok: false, reason: 'stale' });
  await login();
  await expect(service.confirmCode({ attemptId: 'other', epoch: 1, code: '123456' })).resolves.toEqual({ ok: false, reason: 'stale' });
  await expect(service.confirmCode({ attemptId, epoch: 0, code: '123456' })).resolves.toEqual({ ok: false, reason: 'stale' });
  let finish: (result: AuthenticationResult) => void = () => { throw new Error('not started'); };
  confirm.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = code();
  await expect(code()).resolves.toEqual({ ok: false, reason: 'conflict' });
  await expect(login()).resolves.toEqual({ ok: false, reason: 'conflict' });
  expect(service.cancel(attemptId)).toMatchObject({ phase: 'signed-out' });
  finish(signedIn);
  await expect(pending).resolves.toEqual({ ok: false, reason: 'stale' });
  expect(service.snapshot().phase).toBe('signed-out');
  service.dispose();
});

it('asks for the code of a remembered account and keeps the account when that is put off', async () => {
  const { service, account, transport, code } = setup();
  service.start();
  await settled();
  expect(service.snapshot()).toMatchObject({ phase: 'needs-code', epoch: 1 });
  expect(account.forget).not.toHaveBeenCalled();
  service.cancel(idOf(service));
  expect(service.snapshot()).toMatchObject({ phase: 'signed-out', retryRestore: true });
  expect(account.forget).not.toHaveBeenCalled();
  expect(transport.retire).toHaveBeenCalledWith(false);
  await expect(service.retry(service.snapshot().epoch)).resolves.toMatchObject({ ok: true, value: { phase: 'needs-code' } });
  await expect(code()).resolves.toMatchObject({ ok: true, value: { phase: 'signed-in', remembered: true } });
  expect(account.save).not.toHaveBeenCalled();
  service.dispose();
});

it('asks again when the session behind a code has ended', async () => {
  const { service, code } = setup();
  service.start();
  await settled();
  await code();
  service.expire(service.snapshot().epoch);
  await settled();
  expect(service.snapshot()).toMatchObject({ phase: 'needs-code' });
  service.dispose();
});

it.each([['new', number, actor], ['current', uid, { id: number, username: 'nora' }]] as const)('remembers the same person under the name of the %s server', async (_name, remembered, found) => {
  const { service, account, transport } = setup(remembered);
  transport.authenticate.mockResolvedValue({ ok: true, value: found });
  service.start();
  await settled();
  expect(service.snapshot()).toMatchObject({ phase: 'signed-in', actor: found, remembered: true });
  expect(account.save).toHaveBeenCalledWith(origin, found.id ?? uid, credentials, expect.any(Function));
  service.dispose();
});

it('still refuses another person on the same server', async () => {
  const { service, account, transport } = setup(accountUid.parse('p-2'));
  transport.authenticate.mockResolvedValue(signedIn);
  service.start();
  await settled();
  expect(service.snapshot()).toMatchObject({ phase: 'signed-out', reason: 'rejected' });
  expect(account.forget).toHaveBeenCalledOnce();
  expect(account.save).not.toHaveBeenCalled();
  service.dispose();
});

it.each([['use-email', 'rejected', 0], ['password-only', 'rejected', 1], ['unconfirmed-email', 'denied', 0]] as const)('says why a remembered account did not get in (%s)', async (detail, reason, forgotten) => {
  const { service, account, transport } = setup(number);
  transport.authenticate.mockResolvedValue({ ok: false, reason, detail });
  service.start();
  await settled();
  expect(service.snapshot()).toMatchObject({ phase: 'signed-out', reason, detail });
  expect(account.forget).toHaveBeenCalledTimes(forgotten);
  service.dispose();
});
