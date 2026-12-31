import { expect, it, vi } from 'vitest';
import { authenticateNext } from '@main/metaproject/next-sign-in';
import { WebFailure, type AuthenticationResult, type WebReply, type WebRequest } from '@main/metaproject/web-session';
import { parseMetaprojectOrigin } from '@shared/metaproject-contract';

vi.mock('electron', () => ({ net: {}, session: {} }));

const selected = parseMetaprojectOrigin('https://example.test', false);
if (!selected) throw new Error('invalid fixture origin');
const origin = selected;
const { signal } = new AbortController();
const credentials = { username: 'nora@example.test', password: 'fixture-only' };
const signIn = '/api/auth/sign-in/email';
const totp = '/api/auth/two-factor/verify-totp';
const backup = '/api/auth/two-factor/verify-backup-code';
const person = { id: 'p-1', name: 'Nora', mail: 'nora@example.test' };
const actor = { ok: true, value: { id: null, uid: 'p-1', username: 'nora@example.test', display_name: 'Nora' } };

function json(status: number, value: unknown, extra = {}): WebReply {
  return { status, contentType: 'application/json', body: Buffer.from(JSON.stringify(value)), ...extra };
}
const overview = json(200, { person, companies: [], projects: [] });
const accepted = json(200, { user: { id: 'p-1' } });
const codeNeeded = json(200, { twoFactorRedirect: true, twoFactorMethods: ['totp'] });

/** Answers in order and fails the test on a request nobody expected. */
function server(...replies: Array<WebReply | Error>) {
  const request = vi.fn<WebRequest>(async () => {
    const reply = replies.shift();
    if (!reply) throw new Error('unexpected request');
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { request, paths: () => request.mock.calls.map(([input]) => input.path) };
}

function codeRequest(result: AuthenticationResult) {
  if (result.ok || result.reason !== 'code-required') throw new Error('expected the code step');
  return result;
}

it('signs in by email address, names the origin and learns who that is', async () => {
  const { request } = server(accepted, overview);
  await expect(authenticateNext(origin, request, credentials, signal)).resolves.toEqual(actor);
  expect(request.mock.calls[0]?.[0]).toEqual({ path: signIn, method: 'POST', json: { email: credentials.username, password: credentials.password }, sameOrigin: true, signal });
  expect(request.mock.calls[1]?.[0]).toMatchObject({ path: '/api/projects' });
  expect(request).toHaveBeenCalledTimes(2);
});

it('asks for the email address without sending a user name anywhere', async () => {
  const { request } = server();
  await expect(authenticateNext(origin, request, { ...credentials, username: 'nora' }, signal)).resolves.toEqual({ ok: false, reason: 'rejected', detail: 'use-email' });
  expect(request).not.toHaveBeenCalled();
});

it.each<[string, WebReply | Error, object]>([
  ['a wrong password', json(401, { code: 'INVALID_EMAIL_OR_PASSWORD' }), { reason: 'rejected', detail: 'password-only' }],
  ['an address the server cannot read', json(400, { code: 'INVALID_EMAIL' }), { reason: 'rejected', detail: 'use-email' }],
  ['an unconfirmed address', json(403, { code: 'EMAIL_NOT_VERIFIED' }), { reason: 'denied', detail: 'unconfirmed-email' }],
  ['any other refusal', json(403, { code: 'REFUSED' }), { reason: 'denied' }],
  ['too many attempts', json(429, { message: 'Too many requests.' }, { retryAfter: '40' }), { reason: 'throttled', retryAfterMs: 40_000 }],
  ['an unavailable server', json(503, {}), { reason: 'network' }],
  ['a lost connection', new WebFailure('network'), { reason: 'network' }],
  ['a redirect', { status: 302, location: 'https://other.test/' }, { reason: 'protocol' }],
  ['something else', json(400, { code: 'VALIDATION_ERROR' }), { reason: 'protocol' }],
])('explains %s', async (_name, reply, expected) => {
  const { request } = server(reply);
  await expect(authenticateNext(origin, request, credentials, signal)).resolves.toEqual({ ok: false, ...expected });
  expect(request).toHaveBeenCalledOnce();
});

it('does not call the password wrong when the fresh session is refused', async () => {
  const { request } = server(accepted, json(401, { code: 'REFUSED' }));
  await expect(authenticateNext(origin, request, credentials, signal)).resolves.toEqual({ ok: false, reason: 'protocol' });
});

it.each([['123 456', totp, '123456'], [' aB3dE-fG7hI ', backup, 'aB3dE-fG7hI']])('finishes with the code %s', async (typed, path, code) => {
  const { request, paths } = server(codeNeeded, accepted, overview);
  const step = codeRequest(await authenticateNext(origin, request, credentials, signal));
  expect(step.problem).toBeUndefined();
  await expect(step.confirm(typed, signal)).resolves.toEqual(actor);
  expect(paths()).toEqual([signIn, path, '/api/projects']);
  expect(request.mock.calls[1]?.[0]).toEqual({ path, method: 'POST', json: { code }, sameOrigin: true, signal });
});

it('keeps asking after a wrong code and after a passing failure', async () => {
  const { request, paths } = server(codeNeeded, json(401, { code: 'INVALID_CODE' }), json(429, { code: 'ACCOUNT_TEMPORARILY_LOCKED' }), new WebFailure('network'), accepted, overview);
  let step = codeRequest(await authenticateNext(origin, request, credentials, signal));
  for (const problem of [{ reason: 'rejected', detail: 'wrong-code' }, { reason: 'throttled' }, { reason: 'network' }]) {
    step = codeRequest(await step.confirm('111111', signal));
    expect(step.problem).toEqual({ ok: false, ...problem });
  }
  await expect(step.confirm('222222', signal)).resolves.toEqual(actor);
  expect(paths().filter(path => path === signIn)).toHaveLength(1);
});

it.each([[401, 'INVALID_TWO_FACTOR_COOKIE'], [400, 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE']])('starts a lapsed sign-in again with the same code (%i %s)', async (status, code) => {
  const { request, paths } = server(codeNeeded, json(status, { code }), codeNeeded, accepted, overview);
  const step = codeRequest(await authenticateNext(origin, request, credentials, signal));
  await expect(step.confirm('123456', signal)).resolves.toEqual(actor);
  expect(paths()).toEqual([signIn, totp, signIn, totp, '/api/projects']);
});

it('restarts a lapsed sign-in only once', async () => {
  const gone = json(401, { code: 'INVALID_TWO_FACTOR_COOKIE' });
  const { request } = server(codeNeeded, gone, codeNeeded, gone);
  const step = codeRequest(await authenticateNext(origin, request, credentials, signal));
  expect(codeRequest(await step.confirm('123456', signal)).problem).toMatchObject({ detail: 'wrong-code' });
  expect(request).toHaveBeenCalledTimes(4);
});

it('gives up when the password stopped working in between', async () => {
  const { request } = server(codeNeeded, json(401, { code: 'INVALID_TWO_FACTOR_COOKIE' }), json(401, { code: 'INVALID_EMAIL_OR_PASSWORD' }));
  const step = codeRequest(await authenticateNext(origin, request, credentials, signal));
  await expect(step.confirm('123456', signal)).resolves.toEqual({ ok: false, reason: 'rejected', detail: 'password-only' });
});
