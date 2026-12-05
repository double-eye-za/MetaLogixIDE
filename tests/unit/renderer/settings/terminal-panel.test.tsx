// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TerminalPanel } from '@renderer/components/settings/TerminalPanel';
import { FrostPlatformContext } from '@renderer/frost-platform';
import { SETTINGS_TAB_COPY, SETTINGS_TAB_TESTIDS } from '@renderer/components/settings/settings-tabs-contract';
import type { FrostPlatform } from '@shared/frosted-glass';

const saveFont = vi.hoisted(() => vi.fn());
vi.mock('@renderer/api', () => ({ api: { invoke: saveFont } }));
vi.mock('@renderer/fonts/font-settings-context', () => ({ useFontSettings: () => ({ uiFontFamily: null, terminalFontFamily: null }) }));
vi.mock('@renderer/components/FontControl', () => ({
  FontControl: (p: { settingKey: string; label: string; onSave: (v: unknown) => Promise<void> }) => (
    <button data-testid={`font-${p.settingKey}`} onClick={() => void p.onSave('Mono')}>{p.label}</button>
  ),
}));
vi.mock('@renderer/components/settings/TerminalEngineControl', () => ({ TerminalEngineControl: () => <div data-testid="engine" /> }));
vi.mock('@renderer/components/settings/TerminalFontSizeControl', () => ({ TerminalFontSizeControl: () => <div data-testid="size" /> }));
vi.mock('@renderer/components/settings/TerminalFontWeightControl', () => ({
  TerminalFontWeightControl: () => <div data-testid="weight" />,
  TerminalBoldWeightControl: () => <div data-testid="bold" />,
}));
vi.mock('@renderer/components/settings/TerminalPaddingControl', () => ({
  TerminalPaddingControl: ({ axis }: { axis: string }) => <div data-testid={`pad-${axis}`} />,
}));
vi.mock('@renderer/components/settings/TerminalFrostRow', () => ({
  TerminalFrostRow: ({ platform }: { platform?: string }) => <div data-testid="frost-row" data-platform={platform} />,
}));

afterEach(cleanup);

function panel(platform: FrostPlatform | null) {
  return render(
    <FrostPlatformContext.Provider value={platform}>
      <TerminalPanel fontDiscovery={{ status: 'idle' }} onLoadInstalledFonts={async () => undefined} />
    </FrostPlatformContext.Provider>,
  );
}

const ids = (c: HTMLElement) => [...c.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));

describe('TerminalPanel (AC2, AC4)', () => {
  it('renders engine, terminal font, size, weight, bold, paddings then the frost row, in order', () => {
    const { container } = panel('mac');
    expect(ids(container).filter((i) => i !== SETTINGS_TAB_TESTIDS.fontHintTerminal)).toEqual([
      'engine', 'font-terminal_font_family', 'size', 'weight', 'bold', 'pad-horizontal', 'pad-vertical', 'frost-row',
    ]);
  });

  it('does not render the UI font control', () => {
    const { container } = panel('mac');
    expect(ids(container)).not.toContain('font-ui_font_family');
  });

  it('shows the font hint once with the Terminal-tab test id', () => {
    const { container } = panel('linux');
    const hints = container.querySelectorAll(`[data-testid="${SETTINGS_TAB_TESTIDS.fontHintTerminal}"]`);
    expect(hints).toHaveLength(1);
    expect(hints[0]?.textContent).toBe(SETTINGS_TAB_COPY.fontHint);
    expect(container.textContent?.split(SETTINGS_TAB_COPY.fontHint)).toHaveLength(2);
  });

  it.each(['mac', 'linux'] as const)('mounts the frost row on %s and passes the platform', (platform) => {
    const { getByTestId } = panel(platform);
    expect(getByTestId('frost-row').getAttribute('data-platform')).toBe(platform);
  });

  it('omits the frost row where frosted glass does not apply', () => {
    const { container } = panel(null);
    expect(ids(container)).not.toContain('frost-row');
  });

  it('saves the terminal font through settings:set-font', () => {
    const { getByTestId } = panel('mac');
    getByTestId('font-terminal_font_family').click();
    expect(saveFont).toHaveBeenCalledWith('settings:set-font', { key: 'terminal_font_family', value: 'Mono' });
  });
});
