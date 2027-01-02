/** What people read about tickets in the IDE, and the names tests find the controls by. */
import type { MetaprojectDetail, MetaprojectFailure, MetaprojectTicket } from '@shared/metaproject-contract';
import { failureText } from './failure-text';

const MAX_TIP = 80;

export const TICKET_COPY = {
  chipLabel: ({ key, title, column }: MetaprojectTicket) => `Open ticket ${key}: ${title}, ${column.name}`,
  chipTip: ({ key, title, column }: MetaprojectTicket, asked: string) =>
    `${shortened(title)} · ${column.name}${key === asked ? '' : ` · called ${asked} in the branch name`} — click to open, right-click for more`,
  openHere: 'Open in the IDE',
  openInBrowser: 'Open in the browser',
  start: 'Move to In progress',
  notStarted: (key: string) => `${key} was not moved`,
  copyNumber: 'Copy number',
  copyLink: 'Copy link',
  numberCopied: 'Number copied',
  linkCopied: 'Link copied',
  copyFailed: 'Could not copy',
  browserFailed: (key: string) => `Could not open ${key} in the browser`,

  // Starting a branch
  fromTicket: 'From a ticket',
  fromTicketTip: 'Start a branch from a ticket',
  dialogTitle: 'New branch from a ticket',
  search: 'Find a ticket by number or title',
  thisProject: 'This project',
  otherProjects: 'Other projects',
  loading: 'Loading…',
  retry: 'Try again',
  nothingOpen: 'You have no open tickets. Search to find any other one.',
  nothingFound: (words: string) => `No ticket found for “${words}”.`,
  chooseAnother: 'Choose another',
  hasBranch: 'Has a branch',
  existing: 'This ticket already has a branch. You can also make another one below.',
  branchHere: 'Open here',
  open: 'Open',
  openBranch: (name: string) => `Open ${name}`,
  takenBy: (name: string) => `${name} has this ticket.`,
  typeLabel: 'Type',
  noType: 'None',
  nameLabel: 'Branch name',
  changesStay: 'Changes you have not committed stay in the folder you have open.',
  folderLabel: 'Folder of the branch',
  openAfter: 'Open the folder as a project',
  move: 'Move the ticket to In progress',
  cancel: 'Cancel',
  create: 'Create branch',
  creating: 'Creating…',
  moved: (key: string, column: string) => `${key} moved to ${column}`,
  notMoved: (key: string) => `The branch is ready, but ${key} was not moved`,
} as const;

export const TICKET_TESTIDS = {
  chip: 'ticket-chip',
  fromTicket: 'ticket-branch-start',
  dialog: 'ticket-branch-dialog',
  search: 'ticket-search',
  list: 'ticket-list',
  branchType: 'ticket-branch-type',
  branchName: 'ticket-branch-name',
  branchFolder: 'ticket-branch-folder',
  openAfter: 'ticket-branch-open',
  move: 'ticket-branch-move',
  branchSubmit: 'ticket-branch-submit',
} as const;

/** A tooltip stands on one line, which a long title would push out of the window. */
function shortened(title: string): string { return title.length > MAX_TIP ? `${title.slice(0, MAX_TIP).trimEnd()}…` : title; }

/** The general text speaks of a project, which would be wrong for a ticket. */
const ticketFailures: Partial<Record<MetaprojectFailure, string>> = {
  'not-found': 'This ticket is gone, or you may no longer see it.',
};

export function ticketFailure(failure: { readonly reason: MetaprojectFailure; readonly detail?: MetaprojectDetail }): string {
  return (failure.detail ? undefined : ticketFailures[failure.reason]) ?? failureText(failure);
}
