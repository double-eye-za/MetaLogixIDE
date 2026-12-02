// @vitest-environment jsdom
/**
 * The old-block removal prompt: shows each `agent-bus:legacy-offer` naming the project and file,
 * Remove and Keep call their IPC, an edited block turns into a "remove it by hand" message, and
 * closing the prompt without a choice calls nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

type Offer = { projectId: number; file: 'CLAUDE.md' | 'AGENTS.md'; removable: boolean };

const ipc = vi.hoisted(() => ({
  listeners: new Map<string, (payload: unknown) => void>(),
  invoke: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@renderer/api', () => ({
  api: {
    invoke: ipc.invoke,
    on: (channel: string, cb: (payload: unknown) => void) => {
      ipc.listeners.set(channel, cb);
      return () => { ipc.listeners.delete(channel); };
    },
  },
}));
vi.mock('@renderer/hooks/useToasts', () => ({ toast: ipc.toast }));

import { LegacyBlockPrompt } from '@renderer/components/LegacyBlockPrompt';

let removeResult: unknown;

function offer(o: Offer): void {
  act(() => { ipc.listeners.get('agent-bus:legacy-offer')!(o); });
}

beforeEach(() => {
  removeResult = { removed: true };
  ipc.invoke.mockReset().mockImplementation((channel: string) => {
    if (channel === 'projects:list') return Promise.resolve({ projects: [{ id: 1, name: 'alpha' }, { id: 2, name: 'beta' }] });
    if (channel === 'agent-bus:legacy-remove') return Promise.resolve(removeResult);
    if (channel === 'agent-bus:legacy-decline') return Promise.resolve({ ok: true });
    return Promise.reject(new Error(`unexpected ${channel}`));
  });
  ipc.toast.mockReset();
});
afterEach(() => { cleanup(); ipc.listeners.clear(); });

const calls = (channel: string): unknown[] => ipc.invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1]);

describe('LegacyBlockPrompt', () => {
  it('renders nothing until an offer arrives', () => {
    const { container } = render(<LegacyBlockPrompt />);
    expect(container.firstChild).toBeNull();
    expect(ipc.listeners.has('agent-bus:legacy-offer')).toBe(true);
  });

  it('names the file and the project', async () => {
    render(<LegacyBlockPrompt />);
    offer({ projectId: 2, file: 'AGENTS.md', removable: true });
    const region = await screen.findByRole('region', { name: /old metaIDE chat block/i });
    expect(region.textContent).toContain('AGENTS.md');
    await waitFor(() => expect(region.textContent).toContain('beta'));
  });

  it('Remove calls agent-bus:legacy-remove for that project and file, then closes', async () => {
    render(<LegacyBlockPrompt />);
    offer({ projectId: 2, file: 'AGENTS.md', removable: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
    expect(calls('agent-bus:legacy-remove')).toEqual([{ projectId: 2, file: 'AGENTS.md' }]);
    expect(calls('agent-bus:legacy-decline')).toEqual([]);
    expect(ipc.toast).toHaveBeenCalledWith(expect.stringContaining('AGENTS.md'), expect.anything());
  });

  it('shows the "remove it by hand" message when the block was edited by click time', async () => {
    removeResult = { removed: false, reason: 'edited' };
    render(<LegacyBlockPrompt />);
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/remove it by hand/i)).toBeTruthy();
    expect(screen.getByRole('region').textContent).toContain('CLAUDE.md');
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('offers no Remove button for a block that was already edited, only the by-hand message', async () => {
    render(<LegacyBlockPrompt />);
    offer({ projectId: 1, file: 'AGENTS.md', removable: false });
    expect(await screen.findByText(/remove it by hand/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Keep' })).toBeTruthy();
  });

  it('closes quietly when the block is already gone', async () => {
    removeResult = { removed: false, reason: 'missing' };
    render(<LegacyBlockPrompt />);
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  });

  it('Keep calls agent-bus:legacy-decline and drops every offer for that project', async () => {
    render(<LegacyBlockPrompt />);
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    offer({ projectId: 1, file: 'AGENTS.md', removable: true });
    offer({ projectId: 2, file: 'CLAUDE.md', removable: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(screen.getByRole('region').textContent).toContain('beta'));
    expect(calls('agent-bus:legacy-decline')).toEqual([{ projectId: 1 }]);
    expect(calls('agent-bus:legacy-remove')).toEqual([]);
  });

  it('dismissing without a choice calls nothing and does not bring the same offer back this session', async () => {
    render(<LegacyBlockPrompt />);
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    fireEvent.click(await screen.findByRole('button', { name: /not now/i }));
    expect(screen.queryByRole('region')).toBeNull();
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    expect(screen.queryByRole('region')).toBeNull();
    expect(calls('agent-bus:legacy-remove')).toEqual([]);
    expect(calls('agent-bus:legacy-decline')).toEqual([]);
  });

  it('the icon-only "Not now" button carries a hover hint', async () => {
    render(<LegacyBlockPrompt />);
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    expect((await screen.findByRole('button', { name: /not now/i })).getAttribute('title')).toBe('Not now');
  });

  it('shows one offer at a time and ignores a repeat of the one on screen', async () => {
    render(<LegacyBlockPrompt />);
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    offer({ projectId: 2, file: 'AGENTS.md', removable: true });
    expect(await screen.findAllByRole('region')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /not now/i }));
    expect(screen.getByRole('region').textContent).toContain('AGENTS.md');
    fireEvent.click(screen.getByRole('button', { name: /not now/i }));
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('keeps the prompt open with an error when the IPC fails', async () => {
    render(<LegacyBlockPrompt />);
    ipc.invoke.mockImplementation((channel: string) => (channel === 'projects:list'
      ? Promise.resolve({ projects: [] })
      : Promise.reject(new Error('Error: boom'))));
    offer({ projectId: 1, file: 'CLAUDE.md', removable: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Keep' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not/i);
    expect(screen.getByRole('region').textContent).toContain('CLAUDE.md');
  });

  it('unsubscribes on unmount', () => {
    const { unmount } = render(<LegacyBlockPrompt />);
    unmount();
    expect(ipc.listeners.has('agent-bus:legacy-offer')).toBe(false);
  });
});
