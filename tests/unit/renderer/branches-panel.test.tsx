// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import type { MetaprojectAssignment } from '@shared/metaproject-contract';
import type { Load } from '@renderer/metaproject/useAssignment';

/**
 * Lock in the Branches panel's two surfaces: the local-branch list it reads from `git:worktrees-branches` + `git:status`,
 * and the channels list it reads from `metaproject:list-all-channels`. Both share one view, so a single component test
 * is the right scope — the hook plumbing that feeds them has its own unit coverage elsewhere.
 */

type Branch = { name: string; checkedOutAt: string | null };
const branchesByProject: Record<number, Branch[]> = {};
const statusByProject: Record<number, { isRepo: boolean; branch: string | null; ahead: number; behind: number; dirty: boolean }> = {};
const channelsResponse: { channels: Array<{ id: number; project_id: number | null; name: string; is_private: boolean }> } = { channels: [] };
const dmsResponse: { dms: Array<{ id: number; project_id: number; is_group: boolean; title: string | null; created_at: string | null; participants: Array<{ id: number; username: string; avatar_url?: string | null }>; unread_count?: number }> } = { dms: [] };
type ChatListener = (payload: { epoch: number; event: string; payload: unknown }) => void;
const chatListeners = new Set<ChatListener>();

const intentByProject: Record<number, Array<{ agent: string; shell: number; text: string; ts: string }>> = {};
vi.mock('@renderer/api', () => ({
  api: {
    invoke: vi.fn().mockImplementation(async (ch: string, req: unknown) => {
      if (ch === 'git:worktrees-branches') {
        const pid = (req as { projectId: number }).projectId;
        return { branches: branchesByProject[pid] ?? [] };
      }
      if (ch === 'git:status') {
        const pid = (req as { projectId: number }).projectId;
        return statusByProject[pid] ?? { isRepo: false, branch: null, ahead: 0, behind: 0, dirty: false };
      }
      if (ch === 'metaproject:list-all-channels') return channelsResponse;
      if (ch === 'metaproject:list-dms') return dmsResponse;
      if (ch === 'intent:list') {
        const pid = (req as { projectId: number }).projectId;
        return { updates: intentByProject[pid] ?? [] };
      }
      return {};
    }),
    on: vi.fn().mockImplementation((channel: string, cb: ChatListener) => {
      if (channel === 'metaproject:chat-event') chatListeners.add(cb);
      return () => { chatListeners.delete(cb); };
    }),
  },
}));

function emitChatEvent(event: string, payload: unknown) {
  for (const l of chatListeners) l({ epoch: 1, event, payload });
}

let sessionPhase: 'signed-out' | 'signed-in' = 'signed-in';
/** Only the new server says this. */
let withoutChat: { chat?: false } = {};
let sessionActor: { id: number; username: string; display_name?: string | null } = { id: 1, username: 'willie', display_name: 'Willie P.' };
vi.mock('@renderer/metaproject/session', () => {
  const session = () => ({
    snapshot: sessionPhase === 'signed-in'
      ? { phase: 'signed-in', epoch: 1, origin: 'https://projects.metalogix.solutions', configuredOrigin: 'https://projects.metalogix.solutions', actor: sessionActor, ...withoutChat }
      : { phase: 'signed-out' },
    chatGeneration: 0,
    current: () => ({ epoch: 1 }),
  });
  return {
    useMetaprojectSession: () => session(),
    useOptionalMetaprojectSession: () => session(),
    useSignInIntent: () => () => {},
    AccountStatus: () => null,
  };
});

const { api } = await import('@renderer/api');
const { BranchesPanel } = await import('@renderer/components/BranchesPanel');
const { ChatUnreadProvider } = await import('@renderer/metaproject/chat-unread');

function linked(remoteId: number): Load<MetaprojectAssignment> {
  return {
    kind: 'loaded',
    value: {
      kind: 'linked',
      projectId: 1,
      localName: 'metaIDE',
      localPath: '/tmp/metaIDE',
      remoteId,
      origin: 'https://projects.metalogix.solutions',
      revision: '1',
    } as unknown as MetaprojectAssignment,
  };
}

/** A folder whose project has a text id, which only the new server gives out. */
function linkedByText(): Load<MetaprojectAssignment> {
  return { kind: 'loaded', value: { kind: 'linked', projectId: 1, localName: 'metaIDE', localPath: '/tmp/metaIDE', remoteUid: '0192f0c1-7a10-7000-8000-00000000002a', origin: 'https://projects.metalogix.solutions', revision: '1' } as unknown as MetaprojectAssignment };
}

const chatRequests = () => vi.mocked(api.invoke).mock.calls.map(([channel]) => channel).filter((channel) => /list-(all-channels|dms)$/.test(channel));

function unlinked(): Load<MetaprojectAssignment> {
  return { kind: 'loaded', value: { kind: 'unlinked', projectId: 1, localName: 'metaIDE', localPath: '/tmp/metaIDE', revision: '1' } as unknown as MetaprojectAssignment };
}

beforeEach(() => {
  vi.mocked(api.invoke).mockClear();
  sessionPhase = 'signed-in';
  withoutChat = {};
  sessionActor = { id: 1, username: 'willie', display_name: 'Willie P.' };
  for (const k of Object.keys(branchesByProject)) delete branchesByProject[Number(k)];
  for (const k of Object.keys(statusByProject)) delete statusByProject[Number(k)];
  for (const k of Object.keys(intentByProject)) delete intentByProject[Number(k)];
  channelsResponse.channels = [];
  dmsResponse.dms = [];
  chatListeners.clear();
});
afterEach(() => { cleanup(); });

describe('BranchesPanel', () => {
  it('prompts the user to open a project when none is selected', () => {
    render(<BranchesPanel projectId={null} assignment={unlinked()} onOpenChannel={() => {}} />);
    expect(screen.getByText(/Open a project/i)).toBeTruthy();
  });

  it('renders the local branches with current + elsewhere markers', async () => {
    branchesByProject[1] = [
      { name: 'main', checkedOutAt: null },
      { name: 'feature/x', checkedOutAt: '/tmp/metaIDE-feature-x' },
      { name: 'old-topic', checkedOutAt: null },
    ];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 2, behind: 0, dirty: true };

    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} />);

    await waitFor(() => expect(screen.getAllByText('main').length).toBeGreaterThan(0));
    expect(screen.getByText('feature/x')).toBeTruthy();
    expect(screen.getByText('old-topic')).toBeTruthy();
    // The current-branch marker is the "You" avatar — no separate "current" label.
    expect(screen.getByLabelText(/^you$/i)).toBeTruthy();
    expect(screen.getByText(/in worktree/i)).toBeTruthy();
    // Footer carries the status summary.
    expect(screen.getByText(/uncommitted changes/i)).toBeTruthy();
    expect(screen.getByText(/2 ahead/i)).toBeTruthy();
  });

  it('groups channels by This project / Global / Other projects and fires onOpenChannel on click', async () => {
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    channelsResponse.channels = [
      { id: 10, project_id: 42, name: 'project-chat', is_private: false },
      { id: 11, project_id: null, name: 'general', is_private: false },
      { id: 12, project_id: 99, name: 'other-chat', is_private: false },
    ];

    const opened: number[] = [];
    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={(id) => opened.push(id)} />);

    await waitFor(() => expect(screen.getByText('project-chat')).toBeTruthy());
    expect(screen.getByText('general')).toBeTruthy();
    expect(screen.getByText('other-chat')).toBeTruthy();
    expect(screen.getByText(/This project/i)).toBeTruthy();
    expect(screen.getByText(/^Global$/i)).toBeTruthy();
    expect(screen.getByText(/Other projects/i)).toBeTruthy();

    fireEvent.click(screen.getByText('project-chat'));
    expect(opened).toEqual([10]);
  });

  it('marks the current branch row with a "you" avatar carrying the signed-in user initials', async () => {
    branchesByProject[1] = [
      { name: 'main', checkedOutAt: null },
      { name: 'feature/x', checkedOutAt: null },
    ];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };

    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} />);

    await waitFor(() => expect(screen.getAllByText('main').length).toBeGreaterThan(0));
    const you = screen.getByLabelText(/^you$/i);
    expect(you).toBeTruthy();
    expect(you.textContent).toMatch(/W/);
  });

  it('falls back to a bullet-style "you" marker when the user is signed out', async () => {
    sessionPhase = 'signed-out';
    branchesByProject[1] = [
      { name: 'main', checkedOutAt: null },
      { name: 'feature/x', checkedOutAt: null },
    ];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };

    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} />);

    await waitFor(() => expect(screen.getAllByText('main').length).toBeGreaterThan(0));
    // Still shown, but without initials.
    const you = screen.getByLabelText(/^you$/i);
    expect(you).toBeTruthy();
    expect(you.textContent ?? '').not.toMatch(/[A-Za-z]/);
  });

  it('shows an unread badge on a channel row after a chat-event arrives for it', async () => {
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    channelsResponse.channels = [
      { id: 10, project_id: 42, name: 'project-chat', is_private: false },
      { id: 11, project_id: null, name: 'general', is_private: false },
    ];

    render(<ChatUnreadProvider><BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} /></ChatUnreadProvider>);

    await waitFor(() => expect(screen.getByText('project-chat')).toBeTruthy());

    act(() => {
      emitChatEvent('channel_message', { channel_id: 10, message: { id: 100, channel_id: 10, user_id: 999 } });
      emitChatEvent('channel_message', { channel_id: 10, message: { id: 101, channel_id: 10, user_id: 999 } });
    });

    const badge = await screen.findByLabelText(/^2 unread$/i);
    expect(badge).toBeTruthy();
    // Channels with no activity have no badge.
    expect(screen.queryByLabelText(/unread in general$/i)).toBeNull();
  });

  it('ignores chat events from the signed-in user themselves', async () => {
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    channelsResponse.channels = [{ id: 10, project_id: 42, name: 'project-chat', is_private: false }];

    render(<ChatUnreadProvider><BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} /></ChatUnreadProvider>);

    await waitFor(() => expect(screen.getByText('project-chat')).toBeTruthy());

    act(() => {
      emitChatEvent('channel_message', { channel_id: 10, message: { id: 200, channel_id: 10, user_id: sessionActor.id } });
    });

    // No badge should appear for a message you sent yourself.
    expect(screen.queryByLabelText(/unread$/i)).toBeNull();
  });

  it('clears a channel badge when the user clicks it (markRead on open)', async () => {
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    channelsResponse.channels = [{ id: 10, project_id: 42, name: 'project-chat', is_private: false }];

    const opened: number[] = [];
    render(<ChatUnreadProvider><BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={(id) => opened.push(id)} /></ChatUnreadProvider>);

    await waitFor(() => expect(screen.getByText('project-chat')).toBeTruthy());

    act(() => {
      emitChatEvent('channel_message', { channel_id: 10, message: { id: 300, channel_id: 10, user_id: 999 } });
    });
    await screen.findByLabelText(/^1 unread$/i);

    fireEvent.click(screen.getByText('project-chat'));
    expect(opened).toEqual([10]);
    await waitFor(() => expect(screen.queryByLabelText(/unread$/i)).toBeNull());
  });

  it('renders the DM list with each thread\'s other participants and unread badge', async () => {
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    channelsResponse.channels = [];
    dmsResponse.dms = [
      { id: 7, project_id: 42, is_group: false, title: null, created_at: null, participants: [{ id: sessionActor.id, username: 'willie' }, { id: 2, username: 'ash' }], unread_count: 3 },
      { id: 8, project_id: 42, is_group: true, title: 'Release triage', created_at: null, participants: [{ id: sessionActor.id, username: 'willie' }, { id: 2, username: 'ash' }, { id: 3, username: 'ben' }] },
    ];

    render(<ChatUnreadProvider><BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} /></ChatUnreadProvider>);

    // 1:1 DM shows the other participant's username (not yours), with the unread count
    await waitFor(() => expect(screen.getByText('ash')).toBeTruthy());
    expect(screen.getByLabelText(/^3 unread$/i)).toBeTruthy();
    // Group DM shows its title, no badge (unread_count omitted = 0)
    expect(screen.getByText('Release triage')).toBeTruthy();
  });

  it('hides the DM list when the project folder is not linked to a remote project', async () => {
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    channelsResponse.channels = [];
    dmsResponse.dms = [{ id: 7, project_id: 42, is_group: false, title: null, created_at: null, participants: [{ id: 2, username: 'ash' }] }];

    const unlinked = { kind: 'loaded', value: { kind: 'unlinked', projectId: 1, localName: 'metaIDE', localPath: '/tmp/metaIDE' } as unknown as MetaprojectAssignment } as const satisfies Load<MetaprojectAssignment>;
    render(<ChatUnreadProvider><BranchesPanel projectId={1} assignment={unlinked} onOpenChannel={() => {}} /></ChatUnreadProvider>);

    await waitFor(() => expect(screen.getAllByText('main').length).toBeGreaterThan(0));
    expect(screen.queryByText(/direct messages/i)).toBeNull();
    expect(screen.queryByText('ash')).toBeNull();
  });

  it('sorts channel rows: pinned first, then unread, then server order', async () => {
    window.localStorage.clear();
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    channelsResponse.channels = [
      { id: 10, project_id: 42, name: 'alpha', is_private: false },
      { id: 11, project_id: 42, name: 'bravo', is_private: false },
      { id: 12, project_id: 42, name: 'charlie', is_private: false },
    ];

    render(<ChatUnreadProvider><BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} /></ChatUnreadProvider>);

    // Baseline: server order.
    await waitFor(() => expect(screen.getByText('alpha')).toBeTruthy());
    const initial = screen.getAllByTitle(/^(alpha|bravo|charlie)$/).map((n) => n.textContent);
    expect(initial).toEqual(['alpha', 'bravo', 'charlie']);

    // Unread on charlie promotes it ahead of alpha and bravo.
    act(() => {
      emitChatEvent('channel_message', { channel_id: 12, message: { id: 1, channel_id: 12, user_id: 999 } });
    });
    await screen.findByLabelText(/^1 unread$/i);
    const withUnread = screen.getAllByTitle(/^(alpha|bravo|charlie)$/).map((n) => n.textContent);
    expect(withUnread).toEqual(['charlie', 'alpha', 'bravo']);

    // Pinning bravo puts it at the top regardless of unread.
    fireEvent.click(screen.getByLabelText(/^Pin bravo to top$/i));
    await waitFor(() => {
      const order = screen.getAllByTitle(/^(alpha|bravo|charlie)$/).map((n) => n.textContent);
      expect(order).toEqual(['bravo', 'charlie', 'alpha']);
    });
    expect(window.localStorage.getItem('metaide.chat.pinned-channels.1')).toBe('[11]');

    // Toggle off restores unread-first order.
    fireEvent.click(screen.getByLabelText(/^Unpin bravo$/i));
    await waitFor(() => {
      const order = screen.getAllByTitle(/^(alpha|bravo|charlie)$/).map((n) => n.textContent);
      expect(order).toEqual(['charlie', 'alpha', 'bravo']);
    });
    expect(window.localStorage.getItem('metaide.chat.pinned-channels.1')).toBe('[]');
  });

  it('reads existing pins from localStorage for the signed-in actor on mount', async () => {
    window.localStorage.setItem('metaide.chat.pinned-channels.1', '[11,10]');
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    channelsResponse.channels = [
      { id: 10, project_id: 42, name: 'alpha', is_private: false },
      { id: 11, project_id: 42, name: 'bravo', is_private: false },
      { id: 12, project_id: 42, name: 'charlie', is_private: false },
    ];

    render(<ChatUnreadProvider><BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} /></ChatUnreadProvider>);

    await waitFor(() => expect(screen.getByText('alpha')).toBeTruthy());
    // Pin order [11, 10] = bravo, alpha; then remaining: charlie.
    const order = screen.getAllByTitle(/^(alpha|bravo|charlie)$/).map((n) => n.textContent);
    expect(order).toEqual(['bravo', 'alpha', 'charlie']);
    window.localStorage.clear();
  });

  it('shows a sign-in hint for the channels section when the user is signed out', async () => {
    sessionPhase = 'signed-out';
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };

    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} />);

    await waitFor(() => expect(screen.getAllByText('main').length).toBeGreaterThan(0));
    expect(screen.getByText(/Sign in to Metaproject/i)).toBeTruthy();
  });

  it('fires onHandOverBranch when the per-row Hand over button is clicked', async () => {
    branchesByProject[1] = [
      { name: 'main', checkedOutAt: null },
      { name: 'feature/x', checkedOutAt: null },
    ];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };

    const handOvers: string[] = [];
    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} onHandOverBranch={(b) => handOvers.push(b)} />);

    await waitFor(() => expect(screen.getByText('feature/x')).toBeTruthy());
    const button = screen.getByRole('button', { name: /Hand over branch feature\/x/i });
    fireEvent.click(button);
    expect(handOvers).toEqual(['feature/x']);
  });

  it('does not render the Hand over button when no onHandOverBranch handler is supplied', async () => {
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };

    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} />);

    await waitFor(() => expect(screen.getAllByText('main').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /Hand over branch/i })).toBeNull();
  });

  it('shows an observer badge on a branch row remembered in the handed-over store', async () => {
    branchesByProject[1] = [
      { name: 'main', checkedOutAt: null },
      { name: 'feature/x', checkedOutAt: null },
    ];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    window.localStorage.setItem(
      'metaide.handed-over-branches.1',
      JSON.stringify([{ branch: 'feature/x', handedTo: 'Thabo', handedAt: new Date('2026-12-28T10:00:00Z').toISOString() }]),
    );

    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} onHandOverBranch={() => {}} />);

    await waitFor(() => expect(screen.getByText('feature/x')).toBeTruthy());
    const badge = screen.getByLabelText(/Observer.*Thabo/i);
    expect(badge).toBeTruthy();
    expect(badge.textContent).toMatch(/Thabo/);
    // The handed-over row hides the Hand over button so the user can't double-hand it.
    expect(screen.queryByRole('button', { name: /Hand over branch feature\/x/i })).toBeNull();
    window.localStorage.removeItem('metaide.handed-over-branches.1');
  });

  it('shows one dot per local running agent on the current branch row', async () => {
    branchesByProject[1] = [
      { name: 'main', checkedOutAt: null },
      { name: 'feature/x', checkedOutAt: null },
    ];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    intentByProject[1] = [
      { agent: 'claude', shell: 0, text: 'writing tests for auth', ts: new Date().toISOString() },
      { agent: 'codex', shell: 1, text: 'refactoring the router', ts: new Date().toISOString() },
    ];

    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} />);

    await waitFor(() => expect(screen.getByLabelText(/claude shell 0: writing tests for auth/i)).toBeTruthy());
    expect(screen.getByLabelText(/codex shell 1: refactoring the router/i)).toBeTruthy();
    // Non-current branches do not get agent dots (presence is per-branch; local agents live on the current one).
    expect(screen.queryByLabelText(/claude shell 0/i)).toBeTruthy();
    // The feature/x row only has the hover-visible Hand over button, no agent dots.
    const featureRowAgentDot = screen.queryByLabelText(/feature\/x.*claude/i);
    expect(featureRowAgentDot).toBeNull();
  });

  it.each([
    ['a former link', () => linked(42)],
    ['a link by text id', linkedByText],
    ['no link', unlinked],
  ])('shows no channels and asks for none on a server without chat, with %s', async (_, assignment) => {
    withoutChat = { chat: false };
    branchesByProject[1] = [{ name: 'main', checkedOutAt: null }];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    render(<BranchesPanel projectId={1} assignment={assignment()} onOpenChannel={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('main').length).toBeGreaterThan(0));
    expect(screen.queryByText('Channels')).toBeNull();
    expect(screen.queryByText('Direct messages')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(chatRequests()).toEqual([]);
  });

  it('does not invite to channels that a signed-out folder of the new server never had', async () => {
    sessionPhase = 'signed-out';
    const { rerender } = render(<BranchesPanel projectId={1} assignment={linkedByText()} onOpenChannel={() => {}} />);
    await waitFor(() => expect(screen.getByText('No local branches yet.')).toBeTruthy());
    expect(screen.queryByText('Channels')).toBeNull();
    rerender(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} />);
    expect(screen.getByText('Sign in to Metaproject to see channels.')).toBeTruthy();
    expect(chatRequests()).toEqual([]);
  });

  it('keeps the channels of today’s server for every folder', async () => {
    const { rerender } = render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} />);
    await waitFor(() => expect(screen.getByText('No DMs yet.')).toBeTruthy());
    expect(screen.getByText('Channels')).toBeTruthy();
    expect(chatRequests()).toEqual(['metaproject:list-all-channels', 'metaproject:list-dms']);
    rerender(<BranchesPanel projectId={1} assignment={linkedByText()} onOpenChannel={() => {}} />);
    expect(screen.getByText('Channels')).toBeTruthy();
  });

  it('clears observer mode when the Resume button on an observer row is clicked', async () => {
    branchesByProject[1] = [
      { name: 'main', checkedOutAt: null },
      { name: 'feature/x', checkedOutAt: null },
    ];
    statusByProject[1] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, dirty: false };
    window.localStorage.setItem(
      'metaide.handed-over-branches.1',
      JSON.stringify([{ branch: 'feature/x', handedTo: 'Thabo', handedAt: new Date('2026-12-28T10:00:00Z').toISOString() }]),
    );

    render(<BranchesPanel projectId={1} assignment={linked(42)} onOpenChannel={() => {}} onHandOverBranch={() => {}} />);

    await waitFor(() => expect(screen.getByLabelText(/Observer.*Thabo/i)).toBeTruthy());
    const resume = screen.getByRole('button', { name: /Resume ownership of branch feature\/x/i });
    act(() => { fireEvent.click(resume); });

    await waitFor(() => expect(screen.queryByLabelText(/Observer.*Thabo/i)).toBeNull());
    // Hand over button comes back once the row is no longer in observer mode.
    expect(screen.getByRole('button', { name: /Hand over branch feature\/x/i })).toBeTruthy();
    // Store is cleared on disk too.
    expect(JSON.parse(window.localStorage.getItem('metaide.handed-over-branches.1') ?? '[]')).toEqual([]);
    window.localStorage.removeItem('metaide.handed-over-branches.1');
  });
});
