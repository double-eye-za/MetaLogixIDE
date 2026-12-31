/** What people read about tickets in the IDE. */
import type { MetaprojectDetail, MetaprojectFailure } from '@shared/metaproject-contract';
import { failureText } from './failure-text';

/** The general texts speak of projects and of signing in, which would be wrong for a ticket. */
const ticketFailures: Partial<Record<MetaprojectFailure, string>> = {
  'not-found': 'This ticket is gone, or you may no longer see it.',
  throttled: 'Metaproject is busy. Wait a moment and try again.',
};

export function ticketFailure(failure: { readonly reason: MetaprojectFailure; readonly detail?: MetaprojectDetail }): string {
  return (failure.detail ? undefined : ticketFailures[failure.reason]) ?? failureText(failure);
}
