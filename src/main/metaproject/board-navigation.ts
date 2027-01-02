/** Exact-origin guest request, response, navigation and interaction policy. */
import type { OnBeforeRequestListenerDetails, OnHeadersReceivedListenerDetails, Session, WebContents } from 'electron';
import type { MetaprojectFailure, MetaprojectOrigin } from '@shared/metaproject-contract';
import { classicBoard, type BoardRules } from './board-rules';
import type { GuestEvents } from './board-view';
import { bindPartitionGuard, isLoginLocation } from './web-session';

export interface GuestNavigation {
  initial: boolean;
  closed: boolean;
  outcome: MetaprojectFailure | null;
}

type Reply = Pick<OnHeadersReceivedListenerDetails, 'url' | 'resourceType' | 'statusCode' | 'responseHeaders'>;

/** Origin + path only (no query, hash or credentials), safe for logs. */
function logUrl(raw: string): string {
  const url = URL.parse(raw);
  return url ? `${url.origin}${url.pathname}` : '(unparseable)';
}

/** Why the board failed, for diagnosing METAI-19. Never logs cookies, tokens or query strings. */
function logBoardFailure(reason: MetaprojectFailure, detail: Record<string, unknown>): void {
  console.warn('[metaproject:board] failed', { reason, ...detail });
}

function isExpiry(reply: Reply, origin: MetaprojectOrigin): boolean {
  if (reply.statusCode === 401) return true;
  if (reply.statusCode < 300 || reply.statusCode >= 400) return false;
  const location = Object.entries(reply.responseHeaders ?? {}).find(([key]) => key.toLowerCase() === 'location')?.[1][0];
  return !!location && isLoginLocation(location, origin);
}

/** Report only authoritative rejection of an explicitly protected route on the guest's origin. */
export function guestReplyDecision(reply: Reply, origin: MetaprojectOrigin, rules = classicBoard): MetaprojectFailure | null {
  const url = URL.parse(reply.url);
  if (url?.origin !== origin) {
    // The board's live updates (Socket.IO) upgrade to a WebSocket on the same host; the request
    // guard already allows that ws(s) origin, so its 101 reply is expected, not a protocol error.
    const sameHostSocket = url?.origin === origin.replace(/^http/, 'ws') && reply.resourceType === 'webSocket';
    return sameHostSocket ? null : 'protocol';
  }
  const topLevel = reply.resourceType === 'mainFrame';
  if (rules.isProtected(url.pathname, topLevel) && isExpiry(reply, origin)) return 'expired';
  if (!topLevel) return null;
  return mainFrameFailure(reply.statusCode);
}

function mainFrameFailure(status: number): MetaprojectFailure | null {
  if (status === 403) return 'denied';
  if (status === 404) return 'not-found';
  if (status === 429) return 'throttled';
  return status >= 500 ? 'network' : null;
}

/** Bind policy before load and return the teardown that restores the partition's default guard. */
export function bindGuestNavigation(jar: Session, contents: WebContents, origin: MetaprojectOrigin, state: GuestNavigation, events: GuestEvents, rules: BoardRules): () => void {
  let navigable: string | null = null;
  function fail(reason: MetaprojectFailure): void {
    state.outcome = reason;
    if (!state.initial && !state.closed) events.fail(reason);
  }
  function onRequest(request: OnBeforeRequestListenerDetails, url: URL): boolean {
    if (request.webContentsId !== contents.id) return false;
    const mainGet = request.resourceType === 'mainFrame' && request.method === 'GET';
    if (url.origin !== origin) {
      if (mainGet && !state.initial && navigable === url.href) events.candidate(url.href);
      return request.resourceType !== 'webSocket';
    }
    const intent = { url, method: request.method, topLevel: request.resourceType === 'mainFrame' };
    if (rules.isSignOut(intent)) queueMicrotask(() => { if (!state.closed) events.logout(); });
    return rules.isBlocked(intent);
  }
  bindPartitionGuard(jar, origin, onRequest);
  jar.webRequest.onHeadersReceived((reply, callback) => {
    const reason = reply.webContentsId === contents.id ? guestReplyDecision(reply, origin, rules) : null;
    if (reason) logBoardFailure(reason, { via: 'response', url: logUrl(reply.url), status: reply.statusCode, resourceType: reply.resourceType });
    if (reason === 'expired') state.outcome = reason;
    callback({ cancel: !!reason });
    if (reason === 'expired') {
      queueMicrotask(() => { if (!state.closed) events.expire(); });
    } else if (reason) fail(reason);
  });
  contents.on('will-frame-navigate', event => {
    const url = URL.parse(event.url);
    if (!event.isMainFrame || !url || !safeWebUrl(url)) { event.preventDefault(); return; }
    navigable = !state.initial && event.initiator === contents.mainFrame && url.origin !== origin ? url.href : null;
  });
  contents.on('will-redirect', event => {
    navigable = null;
    const url = URL.parse(event.url);
    if (url?.origin === origin && safeWebUrl(url) && !rules.isBlocked({ url, method: 'GET', topLevel: event.isMainFrame })) return;
    event.preventDefault();
    if (event.isMainFrame && !state.outcome) {
      logBoardFailure('protocol', { via: 'redirect', to: event.url ? logUrl(event.url) : null });
      fail('protocol');
    }
  });
  bindGuestInteraction({ contents, origin, state, events, fail, isExternal: () => navigable !== null });
  return () => { bindPartitionGuard(jar, origin); jar.webRequest.onHeadersReceived(null); };
}

function safeWebUrl(url: URL): boolean {
  return !url.username && !url.password && ['http:', 'https:'].includes(url.protocol);
}

type GuestInteraction = {
  readonly contents: WebContents;
  readonly origin: MetaprojectOrigin;
  readonly state: GuestNavigation;
  readonly events: GuestEvents;
  readonly fail: (reason: MetaprojectFailure) => void;
  readonly isExternal: () => boolean;
};

function bindGuestInteraction({ contents, origin, state, events, fail, isExternal }: GuestInteraction): void {
  contents.setWindowOpenHandler(({ url, postBody, disposition }) => {
    if (!state.initial && !postBody && disposition !== 'default' && URL.parse(url)?.origin !== origin) events.candidate(url);
    return { action: 'deny' };
  });
  contents.on('context-menu', (_event, info) => {
    if (!state.initial && info.linkURL && URL.parse(info.linkURL)?.origin !== origin) events.candidate(info.linkURL);
  });
  contents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback(); });
  contents.on('render-process-gone', () => fail('network'));
  contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (!state.initial && !state.closed && isMainFrame && code !== -3 && !isExternal()) fail('network');
  });
}
