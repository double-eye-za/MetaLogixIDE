// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalFrostRow } from '@renderer/components/settings/TerminalFrostRow';
import { FROSTED_GLASS_COPY, FROSTED_GLASS_TESTIDS } from '@renderer/frosted-chrome-contract';
import { SETTINGS_TAB_COPY } from '@renderer/components/settings/settings-tabs-contract';
import { TERMINAL_FROST_MODES } from '@shared/frosted-glass';
import type { FrostedGlassSettingsApi } from '@renderer/hooks/useFrostedGlassSettings';

const setTerminalFrostLevel = vi.fn().mockResolvedValue(undefined);
let reduceTransparency = false;
let values: FrostedGlassSettingsApi['values'];

vi.mock('@renderer/hooks/useFrostedGlassSettings', () => ({
  useFrostedGlassSettings: () => ({ values, setTerminalFrostLevel, setFrostChrome: vi.fn(), setChromeFrostLevel: vi.fn(), setVibrancyMaterial: vi.fn() }),
}));
vi.mock('@renderer/hooks/usePrefersReducedTransparency', () => ({ usePrefersReducedTransparency: () => reduceTransparency }));
vi.mock('@renderer/components/settings/TerminalFrostOpacityControl', () => ({
  TerminalFrostOpacityControl: ({ disabled }: { disabled: boolean }) => <div data-testid="opacity-stub" data-disabled={String(disabled)} />,
}));

beforeEach(() => {
  reduceTransparency = false;
  setTerminalFrostLevel.mockClear();
  values = { frostChrome: true, chromeFrostLevel: 'subtle', terminalFrostLevel: 'off', vibrancyMaterial: 'sidebar' };
});
afterEach(cleanup);

const radios = () => screen.getAllByRole('radio');

describe('TerminalFrostRow (AC4)', () => {
  it('renders the Terminal frost radiogroup with its testid and options when Frosted chrome is on', () => {
    render(<TerminalFrostRow />);
    const group = screen.getByRole('radiogroup', { name: FROSTED_GLASS_COPY.terminalFrost });
    expect(group.getAttribute('data-testid')).toBe(FROSTED_GLASS_TESTIDS.terminalFrost);
    expect(radios()).toHaveLength(TERMINAL_FROST_MODES.length);
    expect(radios().every((r) => r.getAttribute('aria-disabled') !== 'true')).toBe(true);
    expect(screen.queryByText(SETTINGS_TAB_COPY.terminalFrostDisabledHint)).toBeNull();
  });

  it('is disabled with the Appearance hint, linked by aria-describedby, while Frosted chrome is off', () => {
    values = { ...values, frostChrome: false, terminalFrostLevel: 'strong' };
    render(<TerminalFrostRow />);
    expect(radios().every((r) => r.getAttribute('aria-disabled') === 'true')).toBe(true);
    const hint = screen.getByText(SETTINGS_TAB_COPY.terminalFrostDisabledHint);
    const group = screen.getByRole('radiogroup');
    expect(group.getAttribute('aria-describedby')).toBe(hint.id);
    expect(hint.id).not.toBe('');
  });

  it('shows Custom opacity only for the custom level, enabled while chrome is on', () => {
    const { rerender } = render(<TerminalFrostRow />);
    expect(screen.queryByTestId('opacity-stub')).toBeNull();
    values = { ...values, terminalFrostLevel: 'custom' };
    rerender(<TerminalFrostRow />);
    expect(screen.getByTestId('opacity-stub').getAttribute('data-disabled')).toBe('false');
  });

  it('disables Custom opacity while Frosted chrome is off, and with reduced transparency', () => {
    values = { ...values, terminalFrostLevel: 'custom', frostChrome: false };
    const { rerender } = render(<TerminalFrostRow />);
    expect(screen.getByTestId('opacity-stub').getAttribute('data-disabled')).toBe('true');
    values = { ...values, frostChrome: true };
    reduceTransparency = true;
    rerender(<TerminalFrostRow />);
    expect(screen.getByTestId('opacity-stub').getAttribute('data-disabled')).toBe('true');
  });

  it('shows the reduce-transparency line only when the media query is on', () => {
    const { rerender } = render(<TerminalFrostRow />);
    expect(screen.queryByTestId(FROSTED_GLASS_TESTIDS.reduceTransparency)).toBeNull();
    reduceTransparency = true;
    rerender(<TerminalFrostRow />);
    expect(screen.getByTestId(FROSTED_GLASS_TESTIDS.reduceTransparency).textContent).toBe(FROSTED_GLASS_COPY.reduceTransparency);
  });

  it('uses the Linux reduce-transparency copy on linux', () => {
    reduceTransparency = true;
    render(<TerminalFrostRow platform="linux" />);
    expect(screen.getByTestId(FROSTED_GLASS_TESTIDS.reduceTransparency).textContent).toBe(FROSTED_GLASS_COPY.reduceTransparencyLinux);
  });

  it('forwards a level change to setTerminalFrostLevel', () => {
    render(<TerminalFrostRow />);
    radios()[2]!.click();
    expect(setTerminalFrostLevel).toHaveBeenCalledWith(TERMINAL_FROST_MODES[2]);
  });
});
