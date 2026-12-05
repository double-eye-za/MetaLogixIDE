import { useEffect, useState } from 'react';
import { UI_FONT_FALLBACK, type FontFamilyPreference } from '@shared/font-settings';
import { api } from '@renderer/api';
import { useFrostPlatform } from '@renderer/frost-platform';
import { useTheme } from '@renderer/hooks/useTheme';
import { FontControl, type FontDiscoveryState } from '@renderer/components/FontControl';
import { FONT_COPY } from '@renderer/fonts/font-contract';
import { useFontSettings } from '@renderer/fonts/font-settings-context';
import { AccentPicker } from '@renderer/components/settings/AccentPicker';
import { FrostedGlassGroup } from '@renderer/components/settings/FrostedGlassGroup';
import { ModeControl } from '@renderer/components/settings/ModeControl';
import { PaletteCards } from '@renderer/components/settings/PaletteCards';
import { SettingRow, SettingsSection } from '@renderer/components/settings/primitives';
import { SETTINGS_TAB_COPY, SETTINGS_TAB_TESTIDS } from '@renderer/components/settings/settings-tabs-contract';

interface Props {
  readonly fontDiscovery: FontDiscoveryState;
  readonly onLoadInstalledFonts: () => Promise<void>;
}

const OPACITY_MIN = 30;
const OPACITY_MAX = 100;

function useWindowOpacity(): readonly [number, (percent: number) => void] {
  const [opacity, setOpacity] = useState(OPACITY_MAX);

  useEffect(() => {
    void api.invoke('settings:get', { key: 'window_opacity' }).then((r) => setOpacity((r.value as number | null) ?? OPACITY_MAX));
  }, []);

  function apply(percent: number): void {
    const clamped = Math.max(OPACITY_MIN, Math.min(OPACITY_MAX, Math.round(percent)));
    setOpacity(clamped);
    void api.invoke('app:set-window-opacity', { percent: clamped });
  }

  return [opacity, apply];
}

function WindowOpacityRow() {
  const [opacity, applyOpacity] = useWindowOpacity();
  return (
    <SettingRow label="Window opacity" hint="Below 100% your desktop shows through.">
      <div className="flex w-[260px] max-w-full items-center gap-3">
        <input
          type="range"
          min={OPACITY_MIN}
          max={OPACITY_MAX}
          step={1}
          value={opacity}
          aria-label="Window opacity"
          onChange={(e) => applyOpacity(Number(e.target.value))}
          className="min-w-0 flex-1 accent-[--accent]"
          data-testid="window-opacity-slider"
        />
        <span className="w-10 text-right text-[13px] tabular-nums text-[--text]">{opacity}%</span>
      </div>
    </SettingRow>
  );
}

function UiFontSection({ fontDiscovery, onLoadInstalledFonts }: Props) {
  const { uiFontFamily } = useFontSettings();

  async function save(value: FontFamilyPreference): Promise<void> {
    await api.invoke('settings:set-font', { key: 'ui_font_family', value });
  }

  return (
    <SettingsSection
      title={SETTINGS_TAB_COPY.sections.uiFont}
      hint={SETTINGS_TAB_COPY.fontHint}
      hintTestId={SETTINGS_TAB_TESTIDS.fontHintAppearance}
    >
      <FontControl
        settingKey="ui_font_family"
        label={FONT_COPY.uiLabel}
        value={uiFontFamily}
        fallback={UI_FONT_FALLBACK}
        discovery={fontDiscovery}
        onSave={save}
        onLoadInstalledFonts={onLoadInstalledFonts}
      />
    </SettingsSection>
  );
}

/**
 * Settings > Appearance tab: theme family cards, accent picker, mode, window opacity, the Frosted
 * glass group (macOS and Linux only), then the UI font. Reads the theme through `useTheme` and owns
 * the window-opacity setting; `fontDiscovery` and `onLoadInstalledFonts` are passed through to the
 * UI font control by the Settings dialog.
 */
export function AppearancePanel({ fontDiscovery, onLoadInstalledFonts }: Props) {
  const { mode, palette, effective, accent, setMode, setPalette, setAccent } = useTheme();
  const frostPlatform = useFrostPlatform();

  return (
    <div className="flex flex-col gap-[30px]">
      <SettingsSection title={SETTINGS_TAB_COPY.sections.theme}>
        <PaletteCards palette={palette} effective={effective} onSelect={setPalette} />
      </SettingsSection>
      <SettingsSection title={SETTINGS_TAB_COPY.sections.accent}>
        <AccentPicker family={palette} accent={accent} effective={effective} onSelect={setAccent} />
      </SettingsSection>
      <SettingsSection title={SETTINGS_TAB_COPY.sections.mode} hint="System follows your OS appearance.">
        <ModeControl mode={mode} effective={effective} onChange={setMode} />
      </SettingsSection>
      <SettingsSection title={SETTINGS_TAB_COPY.sections.window}>
        <WindowOpacityRow />
        {frostPlatform !== null && <FrostedGlassGroup platform={frostPlatform} />}
      </SettingsSection>
      <UiFontSection fontDiscovery={fontDiscovery} onLoadInstalledFonts={onLoadInstalledFonts} />
    </div>
  );
}
