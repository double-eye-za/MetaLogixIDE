/** What to tell a person about a failure: the specific next step where there is one. */
import type { MetaprojectDetail, MetaprojectFailure } from '@shared/metaproject-contract';
import { failureCopy } from './messages';

const detailCopy: Record<MetaprojectDetail, string> = {
  'use-email': 'Sign in with your email address instead of your user name.',
  'password-only': 'That email address and password do not match. Company sign-in and passkeys do not work in metaIDE yet, only a password does.',
  'unconfirmed-email': 'Confirm your email address first. The link is in the message Metaproject sent you.',
  moved: 'Metaproject has a new address, and metaIDE now uses it. Sign in once more.',
  'wrong-code': 'That code did not work. Try the next one, or use a recovery code.',
  paused: 'This company’s plan has ended, so it cannot start new projects.',
  'not-created': 'Metaproject did not create the project. Review its name and try again.',
  'no-right': 'You can see this ticket, but you may not work on it.',
  'work-paused': 'This company’s plan has ended, so its tickets cannot be moved.',
  'not-started': 'Metaproject cannot move this ticket right now.',
};

export function failureText({ reason, detail }: { readonly reason: MetaprojectFailure; readonly detail?: MetaprojectDetail }): string {
  return detail ? detailCopy[detail] : failureCopy[reason];
}
