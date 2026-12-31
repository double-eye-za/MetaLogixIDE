/** Which pages and requests of a server belong to a board, end its session or stay with the IDE. */

export interface GuestRequest { readonly url: URL; readonly method: string; readonly topLevel: boolean }

export interface BoardRules {
  /** An address the IDE may load as a board, already known to be on the right origin. */
  isBoard(path: string): boolean;
  /** Where that address may end up once it has loaded. */
  isLanding(path: string, board: string): boolean;
  /** A refusal here means that the session has ended, not only that something is missing. */
  isProtected(path: string, topLevel: boolean): boolean;
  /** The person signs out inside the board. The IDE then signs out itself. */
  isSignOut(request: GuestRequest): boolean;
  /** Signing in happens in the IDE only, so that board and IDE never show two different people. */
  isBlocked(request: GuestRequest): boolean;
}

function isAuthPath(path: string): boolean { return /^\/auth(?:\/|$)/.test(path); }

export const classicBoard: BoardRules = {
  isBoard: path => /^\/projects\/[1-9]\d*$/.test(path),
  isLanding: (path, board) => ['/kanban', '/sprints', '/dcad/workspace'].some(suffix => path === board + suffix),
  isProtected(path, topLevel) {
    if (/^\/api\/(?:projects|stories|chat|users|user\/preferences)(?:\/|$)/.test(path)) return true;
    return topLevel && (path === '/digest' || /^\/(?:projects|dashboard|old-dashboard|help|settings|uploads)(?:\/|$)/.test(path));
  },
  isSignOut: ({ url, method, topLevel }) => topLevel && method === 'GET' && url.pathname === '/auth/logout' && !url.search && !url.hash,
  isBlocked: ({ url }) => isAuthPath(url.pathname),
};

const ticketPage = /^\/ticket\/[A-Z][A-Z0-9]{1,9}-[1-9]\d{0,5}$/;
const projectBoard = /^\/(?!(?:api|auth|mcp|projects|sync|ticket)\/)[\w-]+\/[\w-]+$/;

/** The page of exactly one ticket, and nothing below it. */
export function isTicketPage(path: string): boolean { return ticketPage.test(path); }

const signingIn = /^\/api\/auth\/(?:sign-(?:in|up|out)|sso|passkey\/(?:generate-authenticate-options|verify-authentication))(?:\/|$)/;

export const nextBoard: BoardRules = {
  isBoard: path => projectBoard.test(path) || isTicketPage(path),
  // The page changes its own address, for example to the list of the same project. A ticket may also
  // show on the board it belongs to, or under the number it got when it moved.
  isLanding: (path, board) => isTicketPage(board) ? nextBoard.isBoard(path) : path.startsWith(board.slice(0, board.lastIndexOf('/') + 1)),
  isProtected: path => /^\/api\/(?:read|projects|actions)(?:\/|$)/.test(path),
  isSignOut: ({ url, method }) => method === 'POST' && url.pathname === '/api/auth/sign-out',
  isBlocked: ({ url, topLevel }) => isAuthPath(url.pathname) || signingIn.test(url.pathname) || (topLevel && url.pathname.startsWith('/api/auth/')),
};
