/** Owns shared session publication, durable transitions and epoch fences. */
import { randomUUID } from 'node:crypto';
import { parseMetaprojectOrigin, type MetaprojectActor, type MetaprojectDetail, type MetaprojectFailure, type MetaprojectOrigin, type MetaprojectResult, type MetaprojectSessionSnapshot, type PersistenceWarning, type ValidMetaprojectRequest } from '@shared/metaproject-contract';
import type { RememberedAccount, RememberedGrant } from './remembered-account';
import type { ProjectClient } from './server';
import { WebFailure, type AuthenticationResult, type CodeRequest, type Credentials, type FinalAuthentication } from './web-session';

export interface SessionTransport {
  authenticate(credentials: Credentials, signal: AbortSignal): Promise<AuthenticationResult>;
  client(input: { actor: MetaprojectActor; signal: AbortSignal; changed(connected: boolean): void; rejected(): void; forward(event: string, payload: unknown): void }): ProjectClient;
  retire(logout: boolean): Promise<void>;
}

interface SessionOptions {
  configuredOrigin: string;
  allowLoopback: boolean;
  account: Pick<RememberedAccount, 'current' | 'credentials' | 'forget' | 'save' | 'clearLegacy'>;
  transport(origin: MetaprojectOrigin): SessionTransport;
  publish(snapshot: MetaprojectSessionSnapshot): void;
  chat(epoch: number, event: string, payload: unknown): void;
  /** Remembers that one address stands for another, before the new one is used. */
  moved?(from: MetaprojectOrigin, to: MetaprojectOrigin): void;
}

interface Attempt {
  epoch: number;
  origin: MetaprojectOrigin;
  controller: AbortController;
  transport: SessionTransport;
  code?: CodeStep;
}
/** What is left to do once the person has typed a code. */
interface CodeStep {
  confirm: CodeRequest['confirm'];
  finish(result: FinalAuthentication): Settled;
  readonly remembered: boolean;
  checking: boolean;
}
interface LiveSession extends Attempt { client: ProjectClient }
type Login = ValidMetaprojectRequest<'metaproject:session-login'>;
type SnapshotResult = MetaprojectResult<MetaprojectSessionSnapshot>;
type Settled = SnapshotResult | Promise<SnapshotResult>;
type ForgetResult = Awaited<ReturnType<RememberedAccount['forget']>>;
/** How long to wait before the next quiet restore. The last one repeats until the network is back. */
const RETRY_AFTER_MS = [20_000, 60_000, 180_000, 600_000] as const;

/** Wrap a successful value in the shared result envelope. */
export function ok<T>(value: T): MetaprojectResult<T> { return { ok: true, value }; }
/** Wrap a safe failure reason in the shared result envelope. */
export function failure<T = never>(reason: MetaprojectFailure, detail?: MetaprojectDetail): MetaprojectResult<T> { return { ok: false, reason, ...(detail ? { detail } : {}) }; }
function detailOf(result: FinalAuthentication): MetaprojectDetail | undefined { return 'detail' in result ? result.detail : undefined; }
/** Keep adapter details out of IPC results. */
export function failureReason(error: unknown): MetaprojectFailure { return error instanceof WebFailure ? error.reason : 'unavailable'; }

/** The one name a server gives this person: a number on the earlier server, a text on the new one. */
function actorRef(actor: MetaprojectActor): RememberedGrant['actorId'] { return actor.id ?? actor.uid; }

/** A failure with what the person can do about it, where the server said so. */
export function failureFrom<T = never>(error: unknown): MetaprojectResult<T> { return failure(failureReason(error), error instanceof WebFailure ? error.detail : undefined); }

/** Makes one verified jar and one Chat client available at a time. */
export class SessionService {
  private state: MetaprojectSessionSnapshot;
  private attempt: Attempt | null = null;
  private live: LiveSession | null = null;
  private started = false;
  private disposed = false;
  private retiring = false;
  private loginAfter = 0;
  /** Set while a quiet sign-in replaces an expired session; marks the next live session as renewed. */
  private renewing = false;
  /** When the current live session came from a quiet renewal, to stop renew loops. */
  private renewedAt = 0;
  private autoRetry: ReturnType<typeof setTimeout> | null = null;
  private autoRetries = 0;

  constructor(private readonly options: SessionOptions) {
    const { configuredOrigin, allowLoopback } = options;
    const origin = parseMetaprojectOrigin(configuredOrigin, allowLoopback);
    this.state = { epoch: 0, phase: 'signed-out', configuredOrigin: origin ?? '', origin, ...(origin ? {} : { reason: 'invalid-origin' }) };
  }

  /** Return the latest public state, without starting authentication. */
  snapshot(): MetaprojectSessionSnapshot { return this.state; }

  /** Restore only once per lifetime; simultaneous callers observe the same state. */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    if (this.state.phase === 'signed-out' && this.state.reason === undefined) void this.restoreQuietly();
  }

  /** Try again on its own, with longer and longer pauses, when only the network or the keychain was not ready. */
  private async restoreQuietly(): Promise<SnapshotResult> {
    const result = await this.restore();
    if (!result.ok && (result.reason === 'network' || result.reason === 'unavailable')) this.scheduleAutoRetry();
    return result;
  }

  private scheduleAutoRetry(): void {
    if (this.disposed) return;
    if (this.autoRetry) clearTimeout(this.autoRetry);
    const wait = RETRY_AFTER_MS[Math.min(this.autoRetries++, RETRY_AFTER_MS.length - 1)];
    const { epoch } = this.state;
    this.autoRetry = setTimeout(() => {
      this.autoRetry = null;
      if (this.state.epoch === epoch && this.state.phase === 'signed-out' && this.state.retryRestore) void this.retry(epoch);
    }, wait);
    this.autoRetry.unref?.();
  }

  /** Accept a single explicit login under the current origin and epoch. */
  async login(input: Login): Promise<SnapshotResult> {
    if (this.disposed || input.epoch !== this.state.epoch) return failure('stale');
    if (!this.state.origin) return failure('invalid-origin');
    // Whoever types a password does not have to wait for a quiet restore that may hang for a while.
    const quiet = this.state.phase === 'restoring' ? this.attempt : null;
    if ((this.attempt && !quiet) || this.retiring || this.live) return failure('conflict');
    if (Date.now() < this.loginAfter) return failure('throttled');
    this.started = true;
    this.renewing = false;
    quiet?.controller.abort();
    void quiet?.transport.retire(false).catch(() => undefined);
    const attempt = this.begin('signing-in', input.attemptId, this.state.origin);
    const credentials = { username: input.username, password: input.password };
    const result = await this.authenticate(attempt, credentials);
    return this.settle(attempt, result, final => this.finishExplicitAuthentication(attempt, final, input));
  }

  /** Accept the second step of the attempt that asked for it. A wrong code keeps the attempt open. */
  async confirmCode(input: ValidMetaprojectRequest<'metaproject:session-code'>): Promise<SnapshotResult> {
    const { attempt, state } = this;
    const step = attempt?.code;
    if (!attempt || !step || attempt.epoch !== input.epoch || state.phase !== 'needs-code' || state.attemptId !== input.attemptId) return failure('stale');
    if (step.checking) return failure('conflict');
    step.checking = true;
    const result = await this.withDeadline(attempt, signal => step.confirm(input.code, signal));
    step.checking = false;
    if (!this.owns(attempt)) return failure('stale');
    if (result === 'timeout') return failure('network');
    if (!result.ok && result.reason === 'moved') return this.follow(attempt, result.origin);
    if (result.ok || result.reason !== 'code-required') return step.finish(result);
    step.confirm = result.confirm;
    return result.problem ?? failure('rejected');
  }

  /** Use the new address like one typed in Settings: the remembered account stays behind, so no password follows a redirect. */
  private async follow(attempt: Attempt, to: MetaprojectOrigin): Promise<SnapshotResult> {
    if (!this.owns(attempt)) return failure('stale');
    try { this.options.moved?.(attempt.origin, to); }
    catch { return this.abortAttempt('unavailable', true); }
    const result = await this.forgetSession('expired', to, 'moved');
    return result.ok ? failure('expired', 'moved') : result;
  }

  private settle(attempt: Attempt, result: AuthenticationResult, finish: CodeStep['finish'], remembered = false): Settled {
    if (!result.ok && result.reason === 'moved') return this.follow(attempt, result.origin);
    if (result.ok || result.reason !== 'code-required') return finish(result);
    if (!this.owns(attempt) || !('attemptId' in this.state)) return failure('stale');
    attempt.code = { confirm: result.confirm, finish, remembered, checking: false };
    this.set({ ...this.scope(), phase: 'needs-code', attemptId: this.state.attemptId });
    return ok(this.state);
  }

  private finishExplicitAuthentication(attempt: Attempt, result: FinalAuthentication, input: Login): Settled {
    if (!this.owns(attempt)) return failure('stale');
    if (!result.ok) {
      this.applyLoginDelay(result);
      const stillRemembered = result.reason === 'network' && this.grantFor(attempt.origin) !== null;
      return this.abortAttempt(result.reason, stillRemembered, undefined, detailOf(result));
    }
    return this.finishLogin(attempt, result.value, input);
  }

  private async finishLogin(attempt: Attempt, actor: MetaprojectActor, input: Pick<Login, 'username' | 'password' | 'remember'>): Promise<SnapshotResult> {
    const { account } = this.options;
    const forgotten = await account.forget();
    if (!this.owns(attempt)) return failure('stale');
    if (forgotten.warning === 'forget-incomplete') return this.abortAttempt('unavailable', false, forgotten.warning);
    const saved = input.remember ? await account.save(attempt.origin, actorRef(actor), { username: input.username, password: input.password }, () => this.owns(attempt)) : null;
    if (!this.owns(attempt)) return failure('stale');
    const warning = saved && !saved.remembered ? saved.warning ?? forgotten.warning : forgotten.warning;
    const response = this.activate(attempt, actor, saved?.remembered ?? false, warning);
    this.clearLegacyAfterLogin(attempt.epoch, input.username);
    return response;
  }

  private clearLegacyAfterLogin(epoch: number, username: string): void {
    const { account } = this.options;
    void account.clearLegacy(username).then(cleared => {
      if (!cleared && this.live?.epoch === epoch && this.state.phase === 'signed-in' && !this.state.warning) {
        this.set({ ...this.state, warning: 'keychain-not-cleared' });
      }
    });
  }

  /** Cancel only the request whose token is still current. */
  cancel(attemptId: string): MetaprojectSessionSnapshot {
    // Whoever puts off the code for a remembered account can still come back to it.
    if ('attemptId' in this.state && this.state.attemptId === attemptId) this.retire(undefined, this.attempt?.code?.remembered);
    return this.state;
  }

  /** Explicit retry only for transient restore failure at the same epoch. */
  async retry(epoch: number): Promise<SnapshotResult> {
    if (epoch !== this.state.epoch || this.disposed) return failure('stale');
    if (this.state.phase !== 'signed-out' || !this.state.retryRestore || this.retiring) return failure('conflict');
    if (Date.now() < this.loginAfter) return failure('throttled');
    return this.restoreQuietly();
  }

  /** Hide live protected state immediately whether or not durable forget succeeds. */
  async logout(epoch: number): Promise<SnapshotResult> {
    if (this.disposed || epoch !== this.state.epoch) return failure('stale');
    if (this.retiring) return failure('conflict');
    return this.forgetSession();
  }

  /** Validate and atomically revoke grant permission when changing normalized service. */
  async changeOrigin(epoch: number, input: string): Promise<SnapshotResult> {
    if (this.disposed || epoch !== this.state.epoch) return failure('stale');
    if (this.retiring) return failure('conflict');
    const origin = parseMetaprojectOrigin(input, this.options.allowLoopback);
    if (!origin) return failure('invalid-origin');
    return origin === this.state.origin ? ok(this.state) : this.forgetSession(undefined, origin);
  }

  /** Return the owned API instance only for the calling epoch. */
  client(epoch: number): LiveSession | null { return this.live?.epoch === epoch ? this.live : null; }

  /** Reject an authoritative expiry or identity mismatch only from the current lease. */
  expire(epoch: number): void {
    const live = this.live;
    if (live?.epoch !== epoch || this.retiring) return;
    const grant = this.grantFor(live.origin);
    const recentlyRenewed = this.renewedAt > 0 && Date.now() - this.renewedAt < 60_000;
    if (!grant) { void this.forgetSession('expired'); return; }
    if (recentlyRenewed) { this.retire('expired', true); return; }
    // The server session timed out but the user asked to be remembered: keep the grant and sign in again quietly.
    this.live = null;
    live.controller.abort();
    void live.transport.retire(false).catch(() => undefined);
    this.renewing = true;
    void this.restoreQuietly().finally(() => { this.renewing = false; });
  }

  /** Retire ephemeral resources without revoking a valid remembered grant on exit. */
  dispose(): void {
    this.disposed = true;
    if (this.autoRetry) clearTimeout(this.autoRetry);
    this.retire();
  }

  private set(snapshot: MetaprojectSessionSnapshot): void {
    this.state = snapshot;
    if (!this.disposed) this.options.publish(snapshot);
  }

  private begin(phase: 'restoring' | 'signing-in', attemptId: string, origin: MetaprojectOrigin): Attempt {
    const attempt = { epoch: this.state.epoch + 1, origin, controller: new AbortController(), transport: this.options.transport(origin) };
    this.attempt = attempt;
    this.set({ ...this.scope(attempt.epoch), phase, attemptId });
    return attempt;
  }

  private scope(epoch = this.state.epoch): Pick<MetaprojectSessionSnapshot, 'epoch' | 'origin' | 'configuredOrigin'> {
    const { origin, configuredOrigin } = this.state;
    return { epoch, origin, configuredOrigin };
  }

  private owns(attempt: Attempt): boolean { return this.attempt === attempt && !this.disposed; }

  private async authenticate(attempt: Attempt, credentials: Credentials): Promise<AuthenticationResult> {
    const result = await this.withDeadline(attempt, signal => attempt.transport.authenticate(credentials, signal));
    return result === 'timeout' ? failure('network') : result;
  }

  private async withDeadline(attempt: Attempt, ask: (signal: AbortSignal) => Promise<AuthenticationResult>): Promise<AuthenticationResult | 'timeout'> {
    const deadline = AbortSignal.timeout(15_000);
    const result = await ask(AbortSignal.any([deadline, attempt.controller.signal]));
    return deadline.aborted ? 'timeout' : result;
  }

  private activate(attempt: Attempt, actor: MetaprojectActor, remembered: boolean, warning?: PersistenceWarning): SnapshotResult {
    const epoch = attempt.epoch;
    const client = attempt.transport.client({
      actor, signal: attempt.controller.signal,
      changed: connected => {
        if (this.live?.epoch === epoch && this.state.phase === 'signed-in') this.set({ ...this.state, connected });
        // A server restarts when it is updated, and may come back with Chat or without it.
        if (connected) void this.askForChat(epoch);
      },
      rejected: () => this.expire(epoch),
      forward: (event, payload) => { if (this.live?.epoch === epoch) this.options.chat(epoch, event, payload); },
    });
    this.live = { ...attempt, client };
    this.attempt = null;
    this.autoRetries = 0;
    this.renewedAt = this.renewing ? Date.now() : 0;
    this.renewing = false;
    this.set({ ...this.scope(), phase: 'signed-in', actor, remembered, connected: false, ...(client.chat === false ? { chat: false } : {}), ...(warning ? { warning } : {}) });
    client.start();
    void this.askForChat(epoch);
    return ok(this.state);
  }

  /** Without Chat nothing in the IDE should ask for channels, and nothing should look broken. */
  private async askForChat(epoch: number): Promise<void> {
    if (this.live?.epoch !== epoch) return;
    const chat = await this.live.client.hasChat?.();
    if (chat === undefined || this.live?.epoch !== epoch || this.state.phase !== 'signed-in') return;
    const { chat: known, ...state } = this.state;
    if (chat !== (known !== false)) this.set(chat ? state : { ...state, chat: false });
  }

  private grantFor(origin: MetaprojectOrigin): RememberedGrant | null {
    try { return this.options.account.current(origin); }
    catch { return null; }
  }

  private async restore(): Promise<SnapshotResult> {
    const { origin } = this.state;
    if (!origin) return failure('invalid-origin');
    const grant = this.grantFor(origin);
    if (!grant) return ok(this.state);
    const attempt = this.begin('restoring', randomUUID(), origin);
    let credentials: Credentials | null;
    try { credentials = await this.options.account.credentials(grant); }
    catch { return this.owns(attempt) ? this.abortAttempt('unavailable', true) : failure('stale'); }
    if (!this.owns(attempt)) return failure('stale');
    if (!credentials) return this.finishRestore(attempt, grant, failure('rejected'));
    const remembered = credentials;
    const result = await this.authenticate(attempt, remembered);
    return this.settle(attempt, result, final => this.finishRestore(attempt, grant, final, remembered), true);
  }

  private async finishRestore(attempt: Attempt, grant: RememberedGrant, result: FinalAuthentication, credentials?: Credentials): Promise<SnapshotResult> {
    if (!this.owns(attempt)) return failure('stale');
    const current = this.grantFor(grant.origin)?.grantId === grant.grantId;
    // A number and a text come from two servers at one address, not from two people. The same account
    // was just accepted there, so remember it under its new name.
    if (result.ok && current && credentials && typeof actorRef(result.value) !== typeof grant.actorId) {
      return this.finishLogin(attempt, result.value, { ...credentials, remember: true });
    }
    if (result.ok && actorRef(result.value) === grant.actorId && current) {
      return this.activate(attempt, result.value, true);
    }
    if (result.ok && actorRef(result.value) === grant.actorId) return this.abortAttempt('stale');
    const detail = detailOf(result);
    // The user name still belongs to this person. Only the new server wants the email address instead.
    if (!result.ok && detail === 'use-email') return this.abortAttempt(result.reason, false, undefined, detail);
    if (result.ok || result.reason === 'rejected') {
      await this.forgetSession('rejected', undefined, detail);
      return failure('rejected', detail);
    }
    if (result.reason === 'throttled') this.applyLoginDelay(result);
    return this.abortAttempt(result.reason, true, undefined, detail);
  }

  private applyLoginDelay(result: Extract<FinalAuthentication, { ok: false }>): void {
    const throttledDelay = 'retryAfterMs' in result ? result.retryAfterMs : 30_000;
    this.loginAfter = Date.now() + (result.reason === 'throttled' ? throttledDelay : 750);
  }

  private abortAttempt(reason: MetaprojectFailure, retryRestore = false, warning?: PersistenceWarning, detail?: MetaprojectDetail): SnapshotResult {
    this.retire(reason, retryRestore, warning, false, detail);
    return failure(reason, detail);
  }

  private retire(reason?: MetaprojectFailure, retryRestore = false, warning?: PersistenceWarning, logout = false, detail?: MetaprojectDetail): void {
    const live = this.live;
    const retiring = live ?? this.attempt;
    this.live = null;
    this.attempt = null;
    retiring?.controller.abort();
    this.set({ ...this.scope(this.state.epoch + 1), phase: 'signed-out', ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), ...(retryRestore ? { retryRestore } : {}), ...(warning ? { warning } : {}) });
    void retiring?.transport.retire(logout && live !== null).catch(() => undefined);
  }

  private async forgetSession(reason?: MetaprojectFailure, switchTo?: MetaprojectOrigin, detail?: MetaprojectDetail): Promise<SnapshotResult> {
    this.retiring = true;
    this.started = true;
    this.retire(reason, false, undefined, true, detail);
    const epoch = this.state.epoch;
    const [forgotten, legacy] = await Promise.all([this.options.account.forget(switchTo), this.options.account.clearLegacy()]);
    this.retiring = false;
    if (this.disposed || this.state.epoch !== epoch) return failure('stale');
    this.publishForgottenSession(epoch, forgotten, legacy, reason, switchTo, detail);
    return switchTo && !forgotten.committed ? failure('unavailable') : ok(this.state);
  }

  private publishForgottenSession(epoch: number, forgotten: ForgetResult, legacy: boolean, reason?: MetaprojectFailure, switchTo?: MetaprojectOrigin, detail?: MetaprojectDetail): void {
    const warning = forgotten.warning ?? (legacy ? undefined : 'keychain-not-cleared');
    const scope = switchTo && forgotten.committed ? { epoch, origin: switchTo, configuredOrigin: switchTo } : this.scope();
    if (switchTo && forgotten.committed) this.loginAfter = 0;
    this.set({ ...scope, phase: 'signed-out', ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), ...(warning ? { warning } : {}) });
  }
}
