/** Signs in to the new server by email address, with a second step for people who set one up. */
import { z } from 'zod';
import type { MetaprojectOrigin } from '@shared/metaproject-contract';
import { readOverview } from './next-overview';
import { webJson, WebFailure, type AuthenticationResult, type CodeRequest, type Credentials, type FinalAuthentication, type WebReply, type WebRequest } from './web-session';

interface Attempt { readonly origin: MetaprojectOrigin; readonly request: WebRequest; readonly credentials: Credentials }
type Step = 'signed-in' | 'code';
type Verdict = 'accepted' | 'wrong' | 'lapsed';

const needsCode = z.object({ twoFactorRedirect: z.literal(true) });
const refusal = z.object({ code: z.string().max(128) });
/** The server forgets a sign-in that waits for its code after a few minutes or a few wrong codes. */
const lapsed = ['INVALID_TWO_FACTOR_COOKIE', 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE'];

export async function authenticateNext(origin: MetaprojectOrigin, request: WebRequest, credentials: Credentials, signal: AbortSignal): Promise<AuthenticationResult> {
  const attempt = { origin, request, credentials };
  try {
    return await sendPassword(attempt, signal) === 'code' ? askForCode(attempt) : await readActor(attempt, signal);
  } catch (error) { return refused(error); }
}

/** Every write names its origin. The server checks that instead of a token. */
function write(request: WebRequest, path: string, json: object, signal: AbortSignal): Promise<WebReply> {
  return request({ path, method: 'POST', json, sameOrigin: true, signal });
}

async function sendPassword({ origin, request, credentials }: Attempt, signal: AbortSignal): Promise<Step> {
  const { username, password } = credentials;
  if (!/^[^\s@]+@[^\s@]+$/.test(username)) throw new WebFailure('rejected', undefined, 'use-email');
  const reply = await write(request, '/api/auth/sign-in/email', { email: username, password }, signal);
  const code = refusalCode(reply);
  if (reply.status === 401) throw new WebFailure('rejected', undefined, 'password-only');
  if (reply.status === 400 && code === 'INVALID_EMAIL') throw new WebFailure('rejected', undefined, 'use-email');
  if (reply.status === 403) throw new WebFailure('denied', undefined, code === 'EMAIL_NOT_VERIFIED' ? 'unconfirmed-email' : undefined);
  return needsCode.safeParse(webJson(reply, origin, z.unknown(), false)).success ? 'code' : 'signed-in';
}

function askForCode(attempt: Attempt, problem?: CodeRequest['problem']): CodeRequest {
  return { ok: false, reason: 'code-required', ...(problem ? { problem } : {}), confirm: (code, signal) => confirm(attempt, code.replace(/\s/g, ''), signal) };
}

async function confirm(attempt: Attempt, code: string, signal: AbortSignal): Promise<AuthenticationResult> {
  try {
    let verdict = await sendCode(attempt, code, signal);
    if (verdict === 'lapsed') verdict = await sendPassword(attempt, signal) === 'code' ? await sendCode(attempt, code, signal) : 'accepted';
    if (verdict !== 'accepted') return askForCode(attempt, { ok: false, reason: 'rejected', detail: 'wrong-code' });
  } catch (error) {
    const result = refused(error);
    // Neither a lost connection nor a pause the server asks for makes the password wrong.
    return result.reason === 'network' || result.reason === 'throttled' ? askForCode(attempt, { ok: false, reason: result.reason }) : result;
  }
  try { return await readActor(attempt, signal); }
  catch (error) { return refused(error); }
}

/** Six digits come from an app, everything else is one of the recovery codes. */
async function sendCode({ origin, request }: Attempt, code: string, signal: AbortSignal): Promise<Verdict> {
  const step = /^\d{6}$/.test(code) ? 'verify-totp' : 'verify-backup-code';
  const reply = await write(request, `/api/auth/two-factor/${step}`, { code }, signal);
  if ([400, 401, 409].includes(reply.status)) return lapsed.includes(refusalCode(reply) ?? '') ? 'lapsed' : 'wrong';
  webJson(reply, origin, z.unknown(), false);
  return 'accepted';
}

/** Prove that the same jar reaches a protected route, and learn who that is. */
async function readActor({ origin, request }: Attempt, signal: AbortSignal): Promise<FinalAuthentication> {
  const { person } = await readOverview(origin, request, signal);
  return { ok: true, value: { id: null, uid: person.id, username: person.mail, ...(person.name ? { display_name: person.name } : {}) } };
}

function refusalCode(reply: WebReply): string | undefined {
  if (!('body' in reply)) return undefined;
  try { return refusal.parse(JSON.parse(reply.body.toString('utf8'))).code; }
  catch { return undefined; }
}

function refused(error: unknown): Extract<FinalAuthentication, { ok: false }> {
  if (!(error instanceof WebFailure)) return { ok: false, reason: 'network' };
  const { reason, retryAfterMs, detail } = error;
  if (reason === 'throttled' && retryAfterMs !== undefined) return { ok: false, reason, retryAfterMs };
  // A session that is refused right after a good sign-in is the server's fault. Only a wrong password forgets an account.
  return { ok: false, reason: reason === 'expired' ? 'protocol' : reason, ...(detail ? { detail } : {}) };
}
