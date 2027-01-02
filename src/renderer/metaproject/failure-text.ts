/** What to tell a person about a failure: the specific next step where there is one. */
import type { MetaprojectDetail, MetaprojectFailure } from '@shared/metaproject-contract';
import { failureCopy } from './messages';

const detailCopy: Record<MetaprojectDetail, string> = {
  'use-email': 'Sign in with your email address instead of your user name.',
  'password-only': 'That email address and password do not match. Company sign-in and passkeys do not work in metaIDE yet, only a password does.',
  'unconfirmed-email': 'Confirm your email address first. The link is in the message Metaproject sent you.',
  moved: 'Metaproject has a new address, and metaIDE now uses it. Sign in once more.',
  'wrong-code': 'That code did not work. Try the next one, or use a recovery code.',
  paused: 'Nothing can be changed in this company at the moment.',
  'not-created': 'Metaproject did not create the project. Review its name and try again.',
  'no-right': 'You can see this ticket, but you may not work on it.',
  'not-started': 'Metaproject cannot move this ticket right now.',
};

/** The general texts speak of projects, which would be wrong while somebody signs in. */
const signInCopy: Partial<Record<MetaprojectFailure, string>> = {
  throttled: 'Too many sign-in attempts. Wait a moment and try again.',
  conflict: 'Another sign-in is still running. Wait a moment and try again.',
};

type Failure = { readonly reason: MetaprojectFailure; readonly detail?: MetaprojectDetail };

export function failureText({ reason, detail }: Failure): string {
  return detail ? detailCopy[detail] : failureCopy[reason];
}

export function signInFailureText(failure: Failure): string {
  return (failure.detail ? undefined : signInCopy[failure.reason]) ?? failureText(failure);
}
