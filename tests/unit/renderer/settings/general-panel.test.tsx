// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeneralPanel } from '@renderer/components/settings/GeneralPanel';

vi.mock('@renderer/api', () => ({ api: { invoke: vi.fn(async () => ({ value: null })) } }));

afterEach(cleanup);

describe('GeneralPanel (AC2)', () => {
  it('renders one section with exactly the six General controls in order', () => {
    const { container } = render(<GeneralPanel />);
    expect(container.querySelectorAll('section')).toHaveLength(1);
    const ids = [...container.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));
    expect(ids).toEqual(['show-status-bar-toggle', 'show-status-bar-ports-toggle', 'restore-shells-on-launch-toggle']);
    const text = container.textContent ?? '';
    const order = ['Show the status bar', 'Show ports in the status bar', 'Keep-alive cap', 'Root scan depth', 'Max watched paths', 'Bring my shells back when the IDE starts'].map((t) => text.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('keeps accessible names on the switches and number inputs', () => {
    render(<GeneralPanel />);
    expect(screen.getByRole('switch', { name: 'Show the status bar' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Show ports in the status bar' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Bring my shells back when the IDE starts' })).toBeTruthy();
    for (const name of ['Keep-alive cap', 'Root scan depth', 'Max watched paths']) expect(screen.getByLabelText(name)).toBeTruthy();
  });

  it.each(['Agent chat', 'Record agent activity', 'Notify when Claude needs input', 'Window opacity', 'Terminal'])('does not render %s', (name) => {
    const { container } = render(<GeneralPanel />);
    expect(container.textContent).not.toContain(name);
    expect(screen.queryByLabelText(name)).toBeNull();
  });

  it('saves a status bar change through settings:set', async () => {
    const { api } = await import('@renderer/api');
    render(<GeneralPanel />);
    screen.getByTestId('show-status-bar-toggle').click();
    expect(api.invoke).toHaveBeenCalledWith('settings:set', { key: 'show_status_bar', value: false });
  });

  it('saves a ports change under its own key', async () => {
    const { api } = await import('@renderer/api');
    render(<GeneralPanel />);
    screen.getByTestId('show-status-bar-ports-toggle').click();
    expect(api.invoke).toHaveBeenCalledWith('settings:set', { key: 'show_status_bar_ports', value: false });
  });
});
