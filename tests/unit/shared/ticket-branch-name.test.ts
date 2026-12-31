import { expect, it } from 'vitest';
import { validateBranchName } from '@shared/branch-name';
import { BRANCH_TYPES, branchType, suggestBranchName, withBranchType } from '@shared/ticket-branch-name';
import { parseBranchTicketKey } from '@shared/ticket-key';

const named = (title: string, key = 'MPE-633') => suggestBranchName('feat', { key, title });

it.each([
  ['Short title', 'feat/mpe-633-short-title'],
  ['  Fix: the "Save" button (again) ', 'feat/mpe-633-fix-the-save-button-again'],
  ['Größe & café für Zoë', 'feat/mpe-633-grosse-cafe-fur-zoe'],
  ['../../etc/passwd ~^:?*[\\ @{x} .lock', 'feat/mpe-633-etc-passwd-x-lock'],
  ['日本語', 'feat/mpe-633'],
  ['', 'feat/mpe-633'],
])('turns %j into %s', (title, expected) => {
  expect(named(title)).toBe(expected);
});

it('cuts a long title between two words', () => {
  const name = named('Show the ticket somebody works on in the status bar of the window');
  expect(name).toBe('feat/mpe-633-show-the-ticket-somebody-works-on-in-the');
  expect(named('x'.repeat(200))).toBe(`feat/mpe-633-${'x'.repeat(40)}`);
});

it('suggests names git accepts and the ticket is found in again', () => {
  for (const title of ['Top 10 list', '2-factor sign-in', 'BIL-9 moved here', '...', 'a'.repeat(300)]) {
    const name = named(title);
    expect(validateBranchName(name)).toEqual({ ok: true });
    expect(parseBranchTicketKey(name)?.identifier).toBe('MPE-633');
  }
});

it('reads and changes the type and leaves the rest of the name alone', () => {
  expect(branchType('fix/mpe-633-title')).toBe('fix');
  for (const name of ['mpe-633-title', 'team/mpe-633-title', 'fix', 'fixes/mpe-633']) expect(branchType(name)).toBe('');
  expect(withBranchType('feat/mpe-633-my-words', 'fix')).toBe('fix/mpe-633-my-words');
  expect(withBranchType('feat/mpe-633-my-words', '')).toBe('mpe-633-my-words');
  expect(withBranchType('mpe-633-my-words', 'docs')).toBe('docs/mpe-633-my-words');
  expect(withBranchType('team/mpe-633', 'docs')).toBe('docs/team/mpe-633');
  for (const type of BRANCH_TYPES) expect(branchType(withBranchType('mpe-633', type))).toBe(type);
});
