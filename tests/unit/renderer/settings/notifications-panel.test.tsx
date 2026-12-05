// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationsPanel } from '@renderer/components/settings/NotificationsPanel';

vi.mock('@renderer/api', () => ({ api: { invoke: vi.fn(async () => ({ value: null })) } }));

afterEach(cleanup);

describe('NotificationsPanel (AC2)', () => {
  it('renders the two switches in order with their names and test ids', () => {
    const { container } = render(<NotificationsPanel />);
    expect(container.querySelectorAll('section')).toHaveLength(1);
    const ids = [...container.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));
    expect(ids).toEqual(['notify-needs-input-toggle', 'notify-finished-toggle']);
    expect(screen.getByRole('switch', { name: 'Notify when Claude needs input' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Notify when Claude finishes' })).toBeTruthy();
    expect(container.textContent).toContain('When Claude needs input');
    expect(container.textContent).toContain('When Claude finishes');
  });

  it('saves a toggle through settings:set', async () => {
    const { api } = await import('@renderer/api');
    render(<NotificationsPanel />);
    screen.getByTestId('notify-finished-toggle').click();
    expect(api.invoke).toHaveBeenCalledWith('settings:set', { key: 'notify_claude_finished', value: false });
  });
});
