import { describe, it, expect } from 'vitest';
import { parseBranchTicketKey, type TicketKey } from '@shared/ticket-key';

describe('parseBranchTicketKey', () => {
  it.each<[string, TicketKey]>([
    ['feat/MPBL-123-user-login', { projectKey: 'MPBL', number: 123, identifier: 'MPBL-123' }],
    ['MPBL-1', { projectKey: 'MPBL', number: 1, identifier: 'MPBL-1' }],
    ['fix/METAI-7-paste', { projectKey: 'METAI', number: 7, identifier: 'METAI-7' }],
    ['bugfix/mpbl-401', { projectKey: 'MPBL', number: 401, identifier: 'MPBL-401' }],
    ['chore/MPBL_365-foo', { projectKey: 'MPBL', number: 365, identifier: 'MPBL-365' }],
    ['feat/AB-9', { projectKey: 'AB', number: 9, identifier: 'AB-9' }],
    ['wip/MPBL-123456', { projectKey: 'MPBL', number: 123456, identifier: 'MPBL-123456' }],
  ])('extracts %j → %j', (branch, expected) => {
    expect(parseBranchTicketKey(branch)).toEqual(expected);
  });

  it.each<string>([
    '',
    'main',
    'feature/no-ticket-here',
    'A-1',
    'TOOLONGKEYNAME-1',
    'MPBL-',
    'MPBL-0',
    'MPBL-1234567',
    'mpbl123',
    'MPBL-123extra',
    '123-foo',
  ])('returns null for %j', (branch) => {
    expect(parseBranchTicketKey(branch)).toBeNull();
  });

  it('finds a key with a dash-run prefix (matches the server\'s word-boundary matcher)', () => {
    // The server uses \b([A-Z]{2,10})[-_](\d{1,6})\b; dashes are non-word chars, so
    // `foo-MPBL-123` matches. Agreeing with the server avoids bogus differences.
    expect(parseBranchTicketKey('foo-MPBL-123')).toEqual({
      projectKey: 'MPBL', number: 123, identifier: 'MPBL-123',
    });
  });

  it('picks the first key when a branch carries more than one', () => {
    expect(parseBranchTicketKey('feat/MPBL-123-touching-METAI-7')).toEqual({
      projectKey: 'MPBL', number: 123, identifier: 'MPBL-123',
    });
  });

  it('uppercases a lowercased key so the identifier is canonical', () => {
    expect(parseBranchTicketKey('feat/metai-14-logo')?.identifier).toBe('METAI-14');
  });
});
