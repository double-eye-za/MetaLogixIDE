/** Observes main's account state and owns the single, cancellable IDE sign-in prompt. */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '@renderer/api';
import { ModalFrame } from '@renderer/components/ModalFrame';
import type { MetaprojectIpc, MetaprojectSessionSnapshot } from '@shared/metaproject-contract';
import { METAPROJECT_ADDRESS } from '@shared/metaproject-address';
import { signInFailureText } from './failure-text';
import { failureCopy, mpButton, mpInput, persistenceCopy } from './messages';
import { useRecovery, waitsForServer } from './useRecovery';

type SignedIn = Extract<MetaprojectSessionSnapshot, { phase: 'signed-in' }>;
type SignedOut = Extract<MetaprojectSessionSnapshot, { phase: 'signed-out' }>;
type Resume = (snapshot: SignedIn) => void;
type PromptKind = 'user' | 'startup';
type Prompt = { label: string; resume?: Resume; onCancel?: () => void; opener: HTMLElement | null; attemptId?: string; origin: string; kind: PromptKind };
type PromptState = Pick<ReturnType<typeof useSnapshot>, 'current' | 'accept' | 'version'>;
type AccountCommand = 'metaproject:session-origin' | 'metaproject:session-logout' | 'metaproject:session-retry';
type SessionContext = {
  snapshot: MetaprojectSessionSnapshot | null;
  statusError: boolean;
  chatGeneration: number;
  refresh: () => void;
  promptOpen: boolean;
  request: (label: string, resume?: Resume, onCancel?: () => void) => (() => void) | undefined;
  current: () => MetaprojectSessionSnapshot | null;
  command: <C extends AccountCommand>(channel: C, request: MetaprojectIpc[C]['request']) => Promise<string | null>;
};
const Session = createContext<SessionContext | null>(null);

function useSnapshot() {
  const [snapshot, setSnapshot] = useState<MetaprojectSessionSnapshot | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [chatGeneration, bumpChatGeneration] = useState(0);
  const state = useRef<MetaprojectSessionSnapshot | null>(null);
  const version = useRef(0);
  const accept = useCallback((next: MetaprojectSessionSnapshot) => {
    if (!next || typeof next.epoch !== 'number' || (state.current && next.epoch < state.current.epoch)) return;
    const prior = state.current;
    if (prior?.phase === 'signed-in' && !prior.connected && next.phase === 'signed-in' && next.connected && prior.epoch === next.epoch) bumpChatGeneration((n) => n + 1);
    version.current += 1;
    state.current = next;
    setStatusError(false);
    setSnapshot(next);
  }, []);
  const refresh = useCallback(() => {
    const before = version.current;
    void api.invoke('metaproject:session-status', undefined).then((next) => {
      if (version.current === before) accept(next);
    }).catch(() => { if (version.current === before) setStatusError(true); });
  }, [accept]);
  useEffect(() => {
    const off = api.on('metaproject:session-changed', accept);
    refresh();
    return () => { version.current += 1; off(); };
  }, [accept, refresh]);
  const current = useCallback(() => state.current, []);
  return { snapshot, statusError, chatGeneration, current, refresh, accept, version };
}

function useSignInPrompt(account: ReturnType<typeof useSnapshot>) {
  const { current, accept, version, refresh } = account;
  const active = useRef<Prompt | null>(null);
  const cancelled = useRef<string | undefined>(undefined);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dismiss = useCallback((entry: Prompt, cancel: boolean) => {
    if (active.current !== entry) return;
    active.current = null;
    setPrompt(null);
    setBusy(false);
    const now = current();
    const attemptId = entry.attemptId ?? (now?.phase === 'needs-code' ? now.attemptId : undefined);
    if (cancel && attemptId) {
      cancelled.current = attemptId;
      const before = version.current;
      void api.invoke('metaproject:session-cancel', { attemptId }).then((next) => {
        if (version.current === before) accept(next);
      }).catch(refresh);
    }
    queueMicrotask(() => { if (!active.current && entry.opener?.isConnected) entry.opener.focus(); });
  }, [accept, current, refresh, version]);

  const open = useCallback((kind: PromptKind) => (label: string, resume?: Resume, onCancel?: () => void) => {
    const now = current();
    if (now?.phase === 'signed-in') { resume?.(now); return; }
    if (!now?.origin || (now.phase !== 'signed-out' && now.phase !== 'needs-code')) return;
    // A user-initiated request always wins over a passive startup prompt: the user clicked something expecting a resume,
    // so dismiss the startup prompt first and install this one.
    if (active.current && !(kind === 'user' && active.current.kind === 'startup')) return;
    if (active.current) dismiss(active.current, now.phase === 'signed-out');
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const entry: Prompt = { label, resume, onCancel, opener, origin: now.origin, kind };
    active.current = entry;
    setError('detail' in now && now.detail ? signInFailureText({ reason: 'rejected', detail: now.detail }) : null);
    setPrompt(entry);
    return () => dismiss(entry, true);
  }, [current, dismiss]);
  const request = useCallback((label: string, resume?: Resume, onCancel?: () => void) => open('user')(label, resume, onCancel), [open]);
  const requestStartup = useCallback((onCancel?: () => void) => open('startup')('Metaproject sign-in', undefined, onCancel), [open]);

  /** The account state still names an attempt that was just put off until main has confirmed it. */
  const requestCode = useCallback((onCancel?: () => void) => {
    const now = current();
    if (now?.phase === 'needs-code' && now.attemptId !== cancelled.current) requestStartup(onCancel);
  }, [current, requestStartup]);

  const submit = (form: HTMLFormElement) => (current()?.phase === 'needs-code' ? submitCode : submitSignIn)(form, { current, accept, version }, {
    active, dismiss, setBusy, setError,
  });
  return { prompt, request, requestStartup, requestCode, dismiss, submit, busy, error };
}

type PromptActions = {
  active: { current: Prompt | null }; dismiss: (prompt: Prompt, cancel: boolean) => void;
  setBusy: (busy: boolean) => void; setError: (error: string | null) => void;
};

async function submitSignIn(form: HTMLFormElement, account: PromptState, actions: PromptActions) {
  const { active, setBusy, setError } = actions;
  const entry = active.current;
  const now = account.current();
  // Main lets a typed password overtake a quiet restore.
  if (!entry || entry.attemptId || (now?.phase !== 'signed-out' && now?.phase !== 'restoring') || now.origin !== entry.origin) return;
  const attemptId = crypto.randomUUID();
  const before = account.version.current;
  try {
    const pending = loginFromForm(form, attemptId, now.epoch);
    if (!pending) { setError(failureCopy['invalid-input']); return; }
    entry.attemptId = attemptId;
    setBusy(true);
    setError(null);
    const result = await pending;
    settleSignInResult(result, entry, before, account, actions);
  } catch { if (active.current === entry) setError(failureCopy.unavailable); }
  finally {
    if (active.current === entry) { entry.attemptId = undefined; setBusy(false); }
  }
}

/** The second step belongs to the attempt in the account state, also when a remembered account asked for it. */
async function submitCode(form: HTMLFormElement, account: PromptState, actions: PromptActions) {
  const { active, setBusy, setError } = actions;
  const entry = active.current;
  const now = account.current();
  if (!entry || now?.phase !== 'needs-code' || now.origin !== entry.origin) return;
  const input = form.querySelector<HTMLInputElement>('input[name="code"]');
  const code = input?.value.trim();
  if (input) input.value = '';
  if (!code) { setError(failureCopy['invalid-input']); return; }
  const before = account.version.current;
  setBusy(true);
  setError(null);
  try {
    settleSignInResult(await api.invoke('metaproject:session-code', { attemptId: now.attemptId, epoch: now.epoch, code }), entry, before, account, actions);
  } catch { if (active.current === entry) setError(failureCopy.unavailable); }
  finally { if (active.current === entry) setBusy(false); }
}

function settleSignInResult(
  result: MetaprojectIpc['metaproject:session-login']['response'], entry: Prompt, before: number,
  { current, accept, version }: PromptState, { active, dismiss, setError }: PromptActions,
) {
  if (active.current !== entry) return;
  if (!result.ok) { setError(signInFailureText(result)); return; }
  if (version.current === before) accept(result.value);
  const latest = current();
  if (result.value.phase === 'signed-in' && latest?.phase === 'signed-in' && latest.epoch === result.value.epoch && latest.origin === entry.origin) {
    dismiss(entry, false);
    entry.resume?.(latest);
  } else if (latest?.phase !== 'needs-code') setError(failureCopy.stale);
}

function loginFromForm(form: HTMLFormElement, attemptId: string, epoch: number) {
  const username = form.querySelector<HTMLInputElement>('input[name="username"]')?.value.trim();
  const input = form.querySelector<HTMLInputElement>('input[name="password"]');
  const password = input?.value;
  if (input) input.value = '';
  if (!username || !password) return null;
  const remember = form.querySelector<HTMLInputElement>('input[name="remember"]')?.checked === true;
  return api.invoke('metaproject:session-login', { attemptId, epoch, username, password, remember });
}

/** Provides one session observer and prompt to the main IDE window, not pop-outs. */
export function MetaprojectSessionProvider({ children }: { children: ReactNode }) {
  const account = useSnapshot();
  const { accept, current, version, snapshot, refresh, statusError, chatGeneration } = account;
  const { prompt, request, requestStartup, requestCode, dismiss, submit, busy, error } = useSignInPrompt(account);
  // Dismissed once in this launch: the auto-prompt on startup should not come back on its own after the user says "Not now".
  // Reset on next app launch — the user explicitly chose a per-launch dismiss scope.
  const startupPromptDismissed = useRef(false);
  useLayoutEffect(() => {
    if (prompt && snapshot?.origin !== prompt.origin) dismiss(prompt, true);
  }, [prompt, snapshot?.origin, dismiss]);
  // A remembered account can come back while the window is open. What the person wanted goes on then.
  useEffect(() => {
    if (!prompt || busy || snapshot?.phase !== 'signed-in') return;
    dismiss(prompt, false);
    prompt.resume?.(snapshot);
  }, [prompt, busy, snapshot, dismiss]);
  useRecovery(snapshot);
  // Auto-open the sign-in dialog once at startup when the user is signed-out with a configured origin, so chat is live on launch
  // instead of surfacing "Could not load chat channels" later. Skipped once the user dismisses it this launch, or while a
  // prompt is already open, or while the session is restoring/signing-in.
  useEffect(() => {
    if (startupPromptDismissed.current) return;
    if (prompt !== null) return;
    if (!snapshot || snapshot.phase !== 'signed-out' || !snapshot.origin || waitsForServer(snapshot)) return;
    requestStartup(() => { startupPromptDismissed.current = true; });
  }, [snapshot, prompt, requestStartup]);
  // A remembered account can need a code at any time. Only main starts such an attempt, and "Not now" ends it.
  useEffect(() => {
    if (prompt === null && snapshot?.phase === 'needs-code') requestCode(() => { startupPromptDismissed.current = true; });
  }, [snapshot, prompt, requestCode]);
  const command: SessionContext['command'] = async (channel, input) => {
    const before = version.current;
    try {
      const result = await api.invoke(channel, input);
      if (!result.ok) return signInFailureText(result);
      if (version.current === before) accept(result.value);
      return null;
    } catch { return failureCopy.unavailable; }
  };
  return <Session.Provider value={{ snapshot, statusError, chatGeneration, refresh, current, command, request, promptOpen: prompt !== null }}>
    <div className="contents" {...(prompt ? { inert: '' } : {})}>{children}</div>
    {prompt && <SignInDialog key={String(snapshot?.phase === 'needs-code')} code={snapshot?.phase === 'needs-code'} label={prompt.label} origin={prompt.origin} busy={busy} error={error}
      onCancel={() => { prompt.onCancel?.(); dismiss(prompt, true); }} onSubmit={submit} />}
  </Session.Provider>;
}

/** Reads the current shared account, including a synchronous fence for late IPC replies. */
export function useMetaprojectSession(): SessionContext {
  const session = useContext(Session);
  if (!session) throw new Error('Metaproject session provider missing');
  return session;
}

/** Non-throwing variant for components that might render outside the provider
 *  — the status-bar chip is rendered in isolated unit tests that don't set up
 *  a session. Returns `null` so the caller can render nothing instead of
 *  crashing the whole tree. Prefer `useMetaprojectSession()` everywhere a
 *  provider is guaranteed; callers of this function MUST be happy to draw
 *  nothing when the result is null. */
export function useOptionalMetaprojectSession(): SessionContext | null {
  return useContext(Session);
}

/** Cancels only this consumer's intent when its target changes or unmounts. */
export function useSignInIntent(scope: string | number | null) {
  const { request } = useMetaprojectSession();
  const cancel = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => { cancel.current?.(); cancel.current = undefined; }, [scope]);
  return useCallback((label: string, resume?: Resume, onCancel?: () => void) => {
    const dispose = request(label, resume, onCancel);
    if (dispose) cancel.current = dispose;
  }, [request]);
}

/** Preserves a session-only fallback warning after the shared prompt has closed. */
export function SignedInPersistenceWarning() {
  const { snapshot } = useMetaprojectSession();
  return snapshot?.phase === 'signed-in' && snapshot.warning ? <p role="alert">{persistenceCopy[snapshot.warning]}</p> : null;
}

/** Common status, safe errors and warning/retry controls for protected entry points. */
export function AccountStatus({ onSignIn }: { onSignIn: () => void }) {
  const { snapshot, statusError, refresh, command } = useMetaprojectSession();
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  if (!snapshot) return statusError ? <div role="alert">Unable to load Metaproject status. <button className={mpButton} onClick={refresh}>Retry</button></div> : <p role="status">Loading Metaproject account…</p>;
  if (snapshot.phase !== 'signed-out') return renderActiveAccountStatus(snapshot);
  return renderSignedOutAccountStatus(snapshot, {
    onSignIn, retrying, error,
    onRetry: async () => {
      setRetrying(true); setError(await command('metaproject:session-retry', { epoch: snapshot.epoch })); setRetrying(false);
    },
  });
}

function renderActiveAccountStatus(snapshot: Exclude<MetaprojectSessionSnapshot, SignedOut>) {
  if (snapshot.phase === 'restoring' || snapshot.phase === 'signing-in') return <p role="status">{snapshot.phase === 'restoring' ? 'Restoring Metaproject sign-in…' : 'Signing in…'}</p>;
  if (snapshot.phase === 'needs-code') return <p role="status">Waiting for your sign-in code…</p>;
  if (snapshot.phase === 'signed-in') return <div>
    <p role="status">Signed in as {snapshot.actor.display_name || snapshot.actor.username}{snapshot.remembered ? ' · Remembered on this device' : ''}</p>
    {snapshot.warning && <p role="alert">{persistenceCopy[snapshot.warning]}</p>}
  </div>;
  return null;
}

type SignedOutControls = { onSignIn: () => void; onRetry: () => Promise<void>; retrying: boolean; error: string | null };

function renderSignedOutAccountStatus(snapshot: SignedOut, { onSignIn, onRetry, retrying, error }: SignedOutControls) {
  return <div className="space-y-2">
    <p role="status">Signed out of Metaproject.</p>
    {!snapshot.origin ? <p>{failureCopy['invalid-origin']}</p> : <>
      {snapshot.reason && snapshot.reason !== 'signed-out' && <p role="alert">{signInFailureText({ reason: snapshot.reason, detail: snapshot.detail })}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={mpButton} onClick={onSignIn}>Sign in to Metaproject</button>
        {snapshot.retryRestore && <button className={mpButton} disabled={retrying} onClick={onRetry}>Retry remembered sign-in</button>}
      </div>
    </>}
    {snapshot.warning && <p role="alert">{persistenceCopy[snapshot.warning]}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

interface SignInDialogProps {
  code: boolean; label: string; origin: string; busy: boolean; error: string | null;
  onCancel: () => void; onSubmit: (form: HTMLFormElement) => Promise<void>;
}

function SignInDialog({ code, label, origin, busy, error, onCancel, onSubmit }: SignInDialogProps) {
  const form = useRef<HTMLFormElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { form.current?.querySelector('input')?.focus(); }, []);
  useLayoutEffect(() => { if (busy) cancel.current?.focus(); else if (code) form.current?.querySelector('input')?.focus(); }, [busy, code]);
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void onSubmit(event.currentTarget); };
  return <ModalFrame testId="metaproject-sign-in" tier="blocking" motion="none" layerClassName="flex items-center justify-center p-4" onDismiss={onCancel}>
    <form ref={form} role="dialog" aria-modal="true" aria-label="Sign in to Metaproject" onSubmit={submit}
      className="modal-sheet w-[400px] max-w-full max-h-full overflow-auto space-y-3 p-5 text-[--text]"
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); }
        if (event.key !== 'Tab') return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('input:enabled,button:enabled')];
        const first = controls[0]; const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <h2 className="font-semibold">Sign in to Metaproject</h2>
      <p className="break-words text-sm text-[--text-muted]">{label} · {origin}</p>
      <fieldset disabled={busy} className="space-y-3">
        {code ? <CodeField /> : <><label className="block text-sm">{origin === METAPROJECT_ADDRESS ? 'Email address' : 'Username or email'}<input className={mpInput} name="username" autoComplete="username" required maxLength={254} /></label>
        <label className="block text-sm">Password<input className={mpInput} name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="remember" defaultChecked /> Remember me on this device</label></>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Signing in…</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={mpButton} onClick={onCancel} ref={cancel}>Not now</button>
        <button type="submit" className={mpButton} disabled={busy}>Sign in</button>
      </div>
    </form>
  </ModalFrame>;
}

function CodeField() {
  return <>
    <p className="text-sm">Enter the 6 digits from your authenticator app, or one of your recovery codes.</p>
    <label className="block text-sm">Code<input className={mpInput} name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required maxLength={64} /></label>
  </>;
}
