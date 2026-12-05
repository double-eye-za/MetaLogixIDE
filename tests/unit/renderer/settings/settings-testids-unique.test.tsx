// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsSectionPanel } from '@renderer/components/settings/SettingsSectionPanel';
import { SETTINGS_NAV_ITEMS, type SettingsSection } from '@renderer/components/settings/nav-icons';
import { SETTINGS_TAB_COPY, SETTINGS_TAB_TESTIDS } from '@renderer/components/settings/settings-tabs-contract';
import { FrostPlatformContext } from '@renderer/frost-platform';
import { FROSTED_GLASS_TESTIDS } from '@renderer/frosted-chrome-contract';
import type { EnvDrafts } from '@renderer/hooks/useEnvDrafts';

vi.mock('@renderer/api', () => ({
  api: { invoke: vi.fn(async () => ({ value: null })), on: () => () => undefined },
}));
vi.mock('@renderer/hooks/useFrostedGlassSettings', () => ({
  useFrostedGlassSettings: () => ({
    values: { frostChrome: true, chromeFrostLevel: 'subtle', terminalFrostLevel: 'custom', vibrancyMaterial: 'sidebar' },
    setFrostChrome: vi.fn(), setChromeFrostLevel: vi.fn(), setTerminalFrostLevel: vi.fn(), setVibrancyMaterial: vi.fn(),
  }),
}));
vi.mock('@renderer/hooks/useTheme', () => ({
  useTheme: () => ({ mode: 'dark', palette: 'default', family: 'default', accent: null, effective: 'dark', setMode: vi.fn(), setPalette: vi.fn(), setFamily: vi.fn(), setAccent: vi.fn(), cycle: vi.fn() }),
}));
vi.mock('@renderer/fonts/font-settings-context', () => ({ useFontSettings: () => ({ uiFontFamily: null, terminalFontFamily: null }) }));
vi.mock('@renderer/components/FontControl', () => ({
  FontControl: ({ settingKey }: { settingKey: string }) => <div data-testid={`font-${settingKey}`} />,
}));
vi.mock('@renderer/hooks/usePrefersReducedTransparency', () => ({ usePrefersReducedTransparency: () => false }));
vi.mock('@renderer/components/settings/TerminalEngineControl', () => ({ TerminalEngineControl: () => <div data-testid="terminal-engine" /> }));
vi.mock('@renderer/components/settings/TerminalFontSizeControl', () => ({ TerminalFontSizeControl: () => <div data-testid="terminal-font-size" /> }));
vi.mock('@renderer/components/settings/TerminalFontWeightControl', () => ({
  TerminalFontWeightControl: () => <div data-testid="terminal-font-weight" />,
  TerminalBoldWeightControl: () => <div data-testid="terminal-bold-weight" />,
}));
vi.mock('@renderer/components/settings/TerminalPaddingControl', () => ({
  TerminalPaddingControl: ({ axis }: { axis: string }) => <div data-testid={`terminal-padding-${axis}`} />,
}));
vi.mock('@renderer/components/settings/TerminalFrostOpacityControl', () => ({ TerminalFrostOpacityControl: () => <div data-testid="terminal-frost-opacity" /> }));
vi.mock('@renderer/components/settings/RootsPanel', () => ({ RootsPanel: () => null }));
vi.mock('@renderer/components/settings/LaunchPanel', () => ({ LaunchPanel: () => null }));
vi.mock('@renderer/components/settings/EnvironmentPanel', () => ({ EnvironmentPanel: () => null }));
vi.mock('@renderer/components/settings/MetaprojectPanel', () => ({ MetaprojectPanel: () => null }));
vi.mock('@renderer/components/settings/P2PSettings', () => ({ P2PSettings: () => null }));

afterEach(cleanup);

const SECTIONS = SETTINGS_NAV_ITEMS.map((i) => i.section);

function ids(section: SettingsSection): string[] {
  const { container } = render(
    <FrostPlatformContext.Provider value="mac">
      <SettingsSectionPanel section={section} envDrafts={{} as EnvDrafts} fontDiscovery={{ status: 'idle' }} onLoadInstalledFonts={async () => undefined} />
    </FrostPlatformContext.Provider>,
  );
  const found = [...container.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid') ?? '');
  cleanup();
  return found;
}

const OWNED: Readonly<Record<string, SettingsSection>> = {
  'show-status-bar-toggle': 'general',
  'show-status-bar-ports-toggle': 'general',
  'window-opacity-slider': 'appearance',
  [FROSTED_GLASS_TESTIDS.group]: 'appearance',
  [FROSTED_GLASS_TESTIDS.chromeFrost]: 'appearance',
  [FROSTED_GLASS_TESTIDS.terminalFrost]: 'terminal',
  'font-ui_font_family': 'appearance',
  'font-terminal_font_family': 'terminal',
  [SETTINGS_TAB_TESTIDS.fontHintAppearance]: 'appearance',
  [SETTINGS_TAB_TESTIDS.fontHintTerminal]: 'terminal',
  'agent-chat-toggle': 'agents',
  'activity-log-toggle': 'agents',
  'notify-needs-input-toggle': 'notifications',
  'notify-finished-toggle': 'notifications',
};

describe('test ids are unique per panel and owned by one tab (AC8)', () => {
  it.each(SECTIONS)('%s repeats no test id', (section) => {
    const found = ids(section);
    expect(found.filter((id, i) => found.indexOf(id) !== i)).toEqual([]);
  });

  it.each(Object.entries(OWNED))('%s appears in exactly the %s panel', (id, owner) => {
    const holders = SECTIONS.filter((s) => ids(s).includes(id));
    expect(holders).toEqual([owner]);
  });

  it('shows the font hint once per tab with distinct ids', () => {
    for (const [section, testId] of [['appearance', SETTINGS_TAB_TESTIDS.fontHintAppearance], ['terminal', SETTINGS_TAB_TESTIDS.fontHintTerminal]] as const) {
      const { container } = render(
        <FrostPlatformContext.Provider value="mac">
          <SettingsSectionPanel section={section} envDrafts={{} as EnvDrafts} fontDiscovery={{ status: 'idle' }} onLoadInstalledFonts={async () => undefined} />
        </FrostPlatformContext.Provider>,
      );
      expect(container.textContent?.split(SETTINGS_TAB_COPY.fontHint)).toHaveLength(2);
      expect(container.querySelectorAll(`[data-testid="${testId}"]`)).toHaveLength(1);
      cleanup();
    }
  });
});
