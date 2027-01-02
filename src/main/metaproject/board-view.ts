/** Hosts one top-level sandboxed Electron guest; navigation policy is bound separately. */
import { WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron';
import type { MetaprojectFailure, MetaprojectOrigin, MetaprojectResult } from '@shared/metaproject-contract';
import { clampBoardBounds, type Bounds } from './board-controller';
import { bindGuestEscape } from './board-escape';
import { bindGuestNavigation, type GuestNavigation } from './board-navigation';
import { classicBoard, type BoardRules } from './board-rules';
import { failure, ok } from './session-service';

export interface GuestEvents {
  expire(): void;
  logout(): void;
  fail(reason: MetaprojectFailure): void;
  candidate(raw: string): void;
  returnFocus(): void;
}

export interface BoardGuest {
  load(canonical: string): Promise<MetaprojectResult<undefined>>;
  layout(bounds: Bounds | null, beforeAttach?: () => boolean): boolean;
  focus(): boolean;
  close(): void;
}

/** Tells the page that the IDE around it has a navigation of its own. The new server then folds its sidebar away and follows our light or dark. */
const INSIDE = 'MetaProjectInside/1';

/** Set up native hosting before constructing or exposing any guest content. */
export function createBoardGuest(owner: BrowserWindow, jar: Session, origin: MetaprojectOrigin, events: GuestEvents, rules = classicBoard): BoardGuest {
  const view = new WebContentsView({ webPreferences: {
    session: jar, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false, webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
    navigateOnDragDrop: false, devTools: false, spellcheck: false,
  } });
  const contents = view.webContents;
  contents.setUserAgent(`${contents.getUserAgent()} ${INSIDE}`);
  const state: GuestNavigation = { closed: false, initial: true, outcome: null };
  const detachPolicy = bindGuestNavigation(jar, contents, origin, state, events, rules);
  const host = nativeHost(owner, view, state);
  bindGuestEscape(contents, () => {
    if (state.closed) return;
    if (!owner.isDestroyed()) owner.webContents.focus();
    events.returnFocus();
  });
  return {
    load: canonical => loadBoard(contents, canonical, { origin, rules }, state),
    ...host,
    close() {
      if (state.closed) return;
      host.layout(null);
      state.closed = true;
      detachPolicy();
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    },
  };
}

function nativeHost(owner: BrowserWindow, view: WebContentsView, state: GuestNavigation): Pick<BoardGuest, 'layout' | 'focus'> {
  let attached = false;

  function detach(): void {
    if (attached) owner.contentView.removeChildView(view);
    attached = false;
  }

  return {
    layout(bounds, beforeAttach) {
      if (state.closed || owner.isDestroyed()) return false;
      const clipped = bounds ? clampBoardBounds(bounds, owner.getContentBounds()) : null;
      if (!clipped) {
        detach();
        return false;
      }
      if (!attached && beforeAttach && !beforeAttach()) return false;
      view.setBounds(clipped);
      if (!attached) owner.contentView.addChildView(view);
      attached = true;
      return true;
    },
    focus() {
      if (!attached || state.closed || view.webContents.isDestroyed()) return false;
      view.webContents.focus();
      return true;
    },
  };
}

type Place = { readonly origin: MetaprojectOrigin; readonly rules: BoardRules };

function canonicalProject(canonical: string, { origin, rules }: Place): URL | null {
  const url = URL.parse(canonical);
  if (!url || url.origin !== origin || !rules.isBoard(url.pathname)) return null;
  return url.username || url.password || url.search || url.hash ? null : url;
}

function acceptedBoard(final: URL | null, target: URL, { isLanding }: BoardRules): boolean {
  return final?.origin === target.origin && isLanding(final.pathname, target.pathname);
}

async function loadBoard(contents: WebContents, canonical: string, place: Place, state: GuestNavigation): Promise<MetaprojectResult<undefined>> {
  const target = canonicalProject(canonical, place);
  if (!target) return failure('invalid-input');
  const timer = setTimeout(() => { state.outcome = 'network'; if (!state.closed && !contents.isDestroyed()) contents.stop(); }, 12_000);
  try {
    await contents.loadURL(target.href);
    if (state.closed) return failure('stale');
    if (state.outcome) return failure(state.outcome);
    if (!acceptedBoard(URL.parse(contents.getURL()), target, place.rules)) {
      const landed = URL.parse(contents.getURL());
      console.warn('[metaproject:board] failed', { reason: 'not-found', via: 'landing', landed: landed ? `${landed.origin}${landed.pathname}` : null });
      return failure('not-found');
    }
    state.initial = false;
    return ok(undefined);
  } catch { return failure(state.outcome ?? (state.closed ? 'stale' : 'network')); }
  finally { clearTimeout(timer); }
}
