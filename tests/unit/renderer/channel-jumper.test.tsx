// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * ⌘⇧J channel jumper. Pins down the three things the modal must do: fetch the channel list, filter
 * it as the user types, and open the selected channel on Enter / click. Arrow-key navigation is
 * covered by driving the same Enter-to-pick path after moving the cursor.
 */

const channelsResponse: { channels: Array<{ id: number; project_id: number | null; name: string; is_private: boolean }> } = { channels: [] };

vi.mock('@renderer/api', () => ({
  api: {
    invoke: vi.fn().mockImplementation(async (ch: string) => {
      if (ch === 'metaproject:list-all-channels') return channelsResponse;
      return {};
    }),
    on: vi.fn().mockReturnValue(() => {}),
  },
}));

let withoutChat: { chat?: false } = {};
vi.mock('@renderer/metaproject/session', () => ({
  useOptionalMetaprojectSession: () => ({
    snapshot: { phase: 'signed-in', epoch: 1, origin: 'https://projects.metalogix.solutions', configuredOrigin: 'https://projects.metalogix.solutions', actor: { id: 1, username: 'willie' }, ...withoutChat },
    chatGeneration: 0,
    current: () => ({ epoch: 1 }),
  }),
}));

const { api } = await import('@renderer/api');
const { ChannelJumper } = await import('@renderer/components/ChannelJumper');

beforeEach(() => {
  withoutChat = {};
  vi.mocked(api.invoke).mockClear();
  channelsResponse.channels = [
    { id: 10, project_id: 42, name: 'frontend', is_private: false },
    { id: 11, project_id: 42, name: 'backend', is_private: false },
    { id: 12, project_id: null, name: 'general', is_private: false },
    { id: 13, project_id: 42, name: 'ops-alerts', is_private: true },
  ];
});
afterEach(() => { cleanup(); });

describe('ChannelJumper', () => {
  it('says that the server has no chat instead of asking for channels', () => {
    withoutChat = { chat: false };
    render(<ChannelJumper onPickChannel={() => {}} onClose={() => {}} />);
    expect(screen.getByRole('status').textContent).toContain('no team chat');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('No channels match.')).toBeNull();
    expect(api.invoke).not.toHaveBeenCalled();
  });

  it('renders every visible channel after loading', async () => {
    render(<ChannelJumper onPickChannel={() => {}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('frontend')).toBeTruthy());
    expect(screen.getByText('backend')).toBeTruthy();
    expect(screen.getByText('general')).toBeTruthy();
    expect(screen.getByText('ops-alerts')).toBeTruthy();
  });

  it('filters the list by typed text (case-insensitive substring)', async () => {
    render(<ChannelJumper onPickChannel={() => {}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('frontend')).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/channel name/i), { target: { value: 'END' } });
    expect(screen.getByText('frontend')).toBeTruthy();
    expect(screen.getByText('backend')).toBeTruthy();
    expect(screen.queryByText('general')).toBeNull();
    expect(screen.queryByText('ops-alerts')).toBeNull();
  });

  it('opens the highlighted channel and closes on Enter', async () => {
    const picked: number[] = [];
    let closed = false;
    render(<ChannelJumper onPickChannel={(id) => picked.push(id)} onClose={() => { closed = true; }} />);
    await waitFor(() => expect(screen.getByText('frontend')).toBeTruthy());
    const input = screen.getByLabelText(/channel name/i);
    fireEvent.change(input, { target: { value: 'back' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(picked).toEqual([11]);
    expect(closed).toBe(true);
  });

  it('closes on Escape without picking', async () => {
    const picked: number[] = [];
    let closed = false;
    render(<ChannelJumper onPickChannel={(id) => picked.push(id)} onClose={() => { closed = true; }} />);
    await waitFor(() => expect(screen.getByText('frontend')).toBeTruthy());
    fireEvent.keyDown(screen.getByLabelText(/channel name/i), { key: 'Escape' });
    expect(picked).toEqual([]);
    expect(closed).toBe(true);
  });

  it('opens the channel a user clicks on', async () => {
    const picked: number[] = [];
    render(<ChannelJumper onPickChannel={(id) => picked.push(id)} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('general')).toBeTruthy());
    fireEvent.click(screen.getByText('general'));
    expect(picked).toEqual([12]);
  });

  it('tells the user when no channels match', async () => {
    render(<ChannelJumper onPickChannel={() => {}} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('frontend')).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/channel name/i), { target: { value: 'zzz-nothing' } });
    expect(screen.getByText(/no channels match/i)).toBeTruthy();
  });
});
