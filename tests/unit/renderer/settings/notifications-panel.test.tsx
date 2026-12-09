// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationsPanel } from '@renderer/components/settings/NotificationsPanel';

vi.mock('@renderer/api', () => ({ api: { invoke: vi.fn(async () => ({ value: null })) } }));

afterEach(cleanup);

describe('NotificationsPanel (AC2)', () => {
  it('renders the two switches in order with their names and test ids, then the away group', () => {
    const { container } = render(<NotificationsPanel />);
    expect(container.querySelectorAll('section')).toHaveLength(2);
    const ids = [...container.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));
    expect(ids).toEqual(['notify-needs-input-toggle', 'notify-finished-toggle', 'away-show-missed-toggle', 'away-taskbar-toggle', 'away-sticky-toggle']);
    expect(screen.getByRole('switch', { name: 'Notify when Claude needs input' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Notify when Claude finishes' })).toBeTruthy();
    expect(container.textContent).toContain('When Claude needs input');
    expect(container.textContent).toContain('When Claude finishes');
  });

  it('saves an away toggle through settings:set', async () => {
    const { api } = await import('@renderer/api');
    render(<NotificationsPanel />);
    screen.getByTestId('away-sticky-toggle').click();
    expect(api.invoke).toHaveBeenCalledWith('settings:set', { key: 'sticky_needs_input_toasts', value: false });
  });

  it('saves a toggle through settings:set', async () => {
    const { api } = await import('@renderer/api');
    render(<NotificationsPanel />);
    screen.getByTestId('notify-finished-toggle').click();
    expect(api.invoke).toHaveBeenCalledWith('settings:set', { key: 'notify_claude_finished', value: false });
  });
});
