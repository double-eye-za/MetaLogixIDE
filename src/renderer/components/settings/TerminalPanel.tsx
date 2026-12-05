import { TERMINAL_FONT_FALLBACK } from '@shared/font-settings';
import { api } from '@renderer/api';
import { useFrostPlatform } from '@renderer/frost-platform';
import { FontControl, type FontDiscoveryState } from '@renderer/components/FontControl';
import { FONT_COPY } from '@renderer/fonts/font-contract';
import { useFontSettings } from '@renderer/fonts/font-settings-context';
import { SettingsSection } from '@renderer/components/settings/primitives';
import { SETTINGS_TAB_COPY, SETTINGS_TAB_TESTIDS } from '@renderer/components/settings/settings-tabs-contract';
import { TerminalBoldWeightControl, TerminalFontWeightControl } from '@renderer/components/settings/TerminalFontWeightControl';
import { TerminalFontSizeControl } from '@renderer/components/settings/TerminalFontSizeControl';
import { TerminalEngineControl } from './TerminalEngineControl';
import { TerminalFrostRow } from './TerminalFrostRow';
import { TerminalPaddingControl } from './TerminalPaddingControl';

interface Props {
  readonly fontDiscovery: FontDiscoveryState;
  readonly onLoadInstalledFonts: () => Promise<void>;
}

/** Settings > Terminal tab: Engine, the Terminal font family with size, weight and bold weight (carrying the font hint), the two paddings, and on macOS and Linux the Terminal frost row. Reads the font settings context; the font discovery state comes from Settings. */
export function TerminalPanel({ fontDiscovery, onLoadInstalledFonts }: Props) {
  const { terminalFontFamily } = useFontSettings();
  const frostPlatform = useFrostPlatform();
  const { sections } = SETTINGS_TAB_COPY;
  return (
    <div className="flex flex-col gap-[30px]">
      <SettingsSection title={sections.terminalEngine}>
        <TerminalEngineControl />
      </SettingsSection>
      <SettingsSection title={sections.terminalFont} hint={SETTINGS_TAB_COPY.fontHint} hintTestId={SETTINGS_TAB_TESTIDS.fontHintTerminal}>
        <FontControl
          settingKey="terminal_font_family"
          label={FONT_COPY.terminalLabel}
          value={terminalFontFamily}
          fallback={TERMINAL_FONT_FALLBACK}
          discovery={fontDiscovery}
          onSave={async (value) => { await api.invoke('settings:set-font', { key: 'terminal_font_family', value }); }}
          onLoadInstalledFonts={onLoadInstalledFonts}
        />
        <TerminalFontSizeControl />
        <TerminalFontWeightControl />
        <TerminalBoldWeightControl />
      </SettingsSection>
      <SettingsSection title={sections.terminalLayout}>
        <TerminalPaddingControl axis="horizontal" />
        <TerminalPaddingControl axis="vertical" />
      </SettingsSection>
      {frostPlatform !== null && (
        <SettingsSection title={sections.terminalFrost}>
          <TerminalFrostRow platform={frostPlatform} />
        </SettingsSection>
      )}
    </div>
  );
}
