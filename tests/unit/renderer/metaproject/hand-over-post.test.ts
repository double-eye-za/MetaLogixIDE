import { describe, expect, it, vi } from 'vitest';
import { announceHandOver, formatHandOverBody, pickHandOverChannel } from '@renderer/metaproject/hand-over-post';

const channels = [
  { id: 10, project_id: 42, name: 'general' },
  { id: 11, project_id: 42, name: 'auth' },
  { id: 12, project_id: 42, name: 'proj/metaide/auth' },
  { id: 20, project_id: 99, name: 'other-project-channel' },
  { id: 30, project_id: null, name: 'global' },
];

describe('pickHandOverChannel', () => {
  it('returns null when the project is not linked', () => {
    expect(pickHandOverChannel({ branch: 'auth', remoteProjectId: null, channels })).toBeNull();
  });

  it('returns null when there are no channels in the project', () => {
    expect(pickHandOverChannel({ branch: 'auth', remoteProjectId: 999, channels })).toBeNull();
  });

  it('prefers an exact-name match within the project', () => {
    const pick = pickHandOverChannel({ branch: 'auth', remoteProjectId: 42, channels });
    expect(pick?.id).toBe(11);
  });

  it('matches case-insensitively', () => {
    const pick = pickHandOverChannel({ branch: 'AUTH', remoteProjectId: 42, channels });
    expect(pick?.id).toBe(11);
  });

  it('falls back to a convention-named branch channel (<prefix>/<branch>)', () => {
    const limited = channels.filter(c => c.name !== 'auth');
    const pick = pickHandOverChannel({ branch: 'auth', remoteProjectId: 42, channels: limited });
    expect(pick?.id).toBe(12);
  });

  it('falls back to the first channel in the project when nothing matches', () => {
    const minimal = [{ id: 10, project_id: 42, name: 'general' }];
    const pick = pickHandOverChannel({ branch: 'auth', remoteProjectId: 42, channels: minimal });
    expect(pick?.id).toBe(10);
  });
});

describe('formatHandOverBody', () => {
  it('formats with backticked branch name', () => {
    expect(formatHandOverBody({ self: 'Willie', branch: 'auth', peer: 'Thabo' }))
      .toBe('Willie handed `auth` to Thabo');
  });
});

describe('announceHandOver', () => {
  it('skips the IPC call when no channel can be picked', async () => {
    const invoke = vi.fn();
    const out = await announceHandOver(
      { invoke: invoke as never },
      { epoch: 1, remoteProjectId: null, channels: [], branch: 'auth', self: 'Willie', peer: 'Thabo' },
    );
    expect(out).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('invokes metaproject:send-message with the picked channel + formatted body', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const out = await announceHandOver(
      { invoke: invoke as never },
      { epoch: 7, remoteProjectId: 42, channels, branch: 'auth', self: 'Willie', peer: 'Thabo' },
    );
    expect(out?.channel.id).toBe(11);
    expect(out?.body).toBe('Willie handed `auth` to Thabo');
    expect(invoke).toHaveBeenCalledWith('metaproject:send-message', {
      epoch: 7,
      projectId: 42,
      channelId: 11,
      message: 'Willie handed `auth` to Thabo',
    });
  });
});
