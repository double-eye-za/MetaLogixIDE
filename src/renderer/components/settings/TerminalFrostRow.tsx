import { FROSTED_GLASS_COPY, FROSTED_GLASS_TESTIDS } from '@renderer/frosted-chrome-contract';
import { TERMINAL_FROST_MODES, type FrostPlatform } from '@shared/frosted-glass';
import { useFrostedGlassSettings } from '@renderer/hooks/useFrostedGlassSettings';
import { usePrefersReducedTransparency } from '@renderer/hooks/usePrefersReducedTransparency';
import { SegmentedRadioGroup } from '@renderer/components/settings/SegmentedRadioGroup';
import { SETTINGS_TAB_COPY } from '@renderer/components/settings/settings-tabs-contract';
import { TerminalFrostOpacityControl } from './TerminalFrostOpacityControl';

const HINT_ID = `${FROSTED_GLASS_TESTIDS.terminalFrost}-hint`;

/**
 * Settings > Terminal "Terminal frost" row and, for the Custom level, its opacity control. Mount it
 * on macOS and Linux only. Reads `useFrostedGlassSettings` per mount, so Frosted chrome turned on in
 * Appearance enables the row the next time the Terminal tab is shown. While Frosted chrome is off the
 * radios stay readable but disabled, with the "Appearance > Frosted chrome" hint linked by
 * `aria-describedby`; Custom opacity is also disabled under reduced transparency, which shows the
 * system-keeps-surfaces-solid line (`platform` picks its macOS or Linux copy).
 */
export function TerminalFrostRow({ platform }: { readonly platform?: FrostPlatform }) {
  const { values, setTerminalFrostLevel } = useFrostedGlassSettings();
  const reduceTransparency = usePrefersReducedTransparency();
  const disabled = !values.frostChrome;
  const label = FROSTED_GLASS_COPY.terminalFrost;

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="text-[13px] font-medium text-[--text]">{label}</span>
        <div className="flex flex-col items-end gap-1">
          <SegmentedRadioGroup
            label={label}
            options={TERMINAL_FROST_MODES}
            labels={FROSTED_GLASS_COPY.levels}
            value={values.terminalFrostLevel}
            disabled={disabled}
            testId={FROSTED_GLASS_TESTIDS.terminalFrost}
            describedBy={disabled ? HINT_ID : undefined}
            onChange={(next) => void setTerminalFrostLevel(next)}
          />
          {disabled && <span id={HINT_ID} className="text-xs text-[--text-muted]">{SETTINGS_TAB_COPY.terminalFrostDisabledHint}</span>}
        </div>
      </div>
      {values.terminalFrostLevel === 'custom' && <TerminalFrostOpacityControl disabled={disabled || reduceTransparency} />}
      {reduceTransparency && (
        <p data-testid={FROSTED_GLASS_TESTIDS.reduceTransparency} className="text-xs text-[--text-muted]">
          {platform === 'linux' ? FROSTED_GLASS_COPY.reduceTransparencyLinux : FROSTED_GLASS_COPY.reduceTransparency}
        </p>
      )}
    </div>
  );
}
