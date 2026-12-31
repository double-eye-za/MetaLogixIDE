/** What people read about tickets in the IDE, and the names tests find the controls by. */
import type { MetaprojectDetail, MetaprojectFailure, MetaprojectTicket } from '@shared/metaproject-contract';
import { failureText } from './failure-text';

export const TICKET_COPY = {
  chipLabel: ({ key, title, column }: MetaprojectTicket) => `Open ticket ${key}: ${title}, ${column.name}`,
  chipTip: ({ key, title }: MetaprojectTicket, asked: string) =>
    `${key} · ${title}${key === asked ? '' : ` · called ${asked} in the branch name`} — click to open, right-click for more`,
  openHere: 'Open in the IDE',
  openInBrowser: 'Open in the browser',
  copyNumber: 'Copy number',
  copyLink: 'Copy link',
  numberCopied: 'Number copied',
  linkCopied: 'Link copied',
  copyFailed: 'Could not copy',
  browserFailed: (key: string) => `Could not open ${key} in the browser`,
} as const;

export const TICKET_TESTIDS = {
  chip: 'ticket-chip',
} as const;

/** The general texts speak of projects and of signing in, which would be wrong for a ticket. */
const ticketFailures: Partial<Record<MetaprojectFailure, string>> = {
  'not-found': 'This ticket is gone, or you may no longer see it.',
  throttled: 'Metaproject is busy. Wait a moment and try again.',
};

export function ticketFailure(failure: { readonly reason: MetaprojectFailure; readonly detail?: MetaprojectDetail }): string {
  return (failure.detail ? undefined : ticketFailures[failure.reason]) ?? failureText(failure);
}
