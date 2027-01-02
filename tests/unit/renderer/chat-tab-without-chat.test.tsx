// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MetaprojectAssignment } from '@shared/metaproject-contract';
import type { Load } from '@renderer/metaproject/useAssignment';

/** The Chat view on a server that runs without Chat: a calm sentence, no request and nothing to retry. */

vi.mock('@renderer/api', () => ({
  api: { invoke: vi.fn().mockRejectedValue(new Error('not-found')), on: vi.fn().mockReturnValue(() => {}) },
}));

const signedIn = { phase: 'signed-in', epoch: 1, connected: true, remembered: true, origin: 'https://example.test', configuredOrigin: 'https://example.test', actor: { id: 1, username: 'willie' } };
let snapshot: typeof signedIn & { chat?: false } = signedIn;
// The view loads again when this changes, so it has to stay the same from one render to the next.
const current = () => snapshot;
vi.mock('@renderer/metaproject/session', () => ({
  AccountStatus: () => null,
  useSignInIntent: () => () => {},
  useOptionalMetaprojectSession: () => null,
  useMetaprojectSession: () => ({ snapshot, chatGeneration: 0, current }),
}));

const { api } = await import('@renderer/api');
const { ChatTab } = await import('@renderer/components/ChatTab');
const folder: Load<MetaprojectAssignment> = { kind: 'loaded', value: { kind: 'unlinked', projectId: 0, localName: 'metaIDE', localPath: '/tmp/metaIDE', revision: '1' } as unknown as MetaprojectAssignment };

beforeEach(() => { snapshot = signedIn; vi.mocked(api.invoke).mockClear(); });
afterEach(() => { cleanup(); });

it('says that there is no team chat, asks for nothing and can be closed', () => {
  snapshot = { ...signedIn, chat: false };
  const close = vi.fn();
  render(<ChatTab projectId={0} assignment={folder} onDismiss={close} />);
  expect(screen.getByRole('status').textContent).toContain('no team chat');
  expect(screen.queryByText(/could not/i)).toBeNull();
  expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  expect(api.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close Chat' }));
  expect(close).toHaveBeenCalledOnce();
});

it('still reports channels that fail to load on a server with chat', async () => {
  render(<ChatTab projectId={0} assignment={folder} />);
  await waitFor(() => expect(screen.getByText(/could not load chat channels/i)).toBeTruthy());
});
