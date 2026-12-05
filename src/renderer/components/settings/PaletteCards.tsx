import type { ThemePalette } from '@renderer/hooks/useTheme';
import { CheckIcon } from '@renderer/components/CheckIcon';
import { ICON_SIZE } from '@renderer/components/icon-size';
import { SETTINGS_TAB_TESTIDS } from '@renderer/components/settings/settings-tabs-contract';
import { accentValues, FAMILY_SWATCHES } from '@renderer/theme/accent-table';
import { DEFAULT_ACCENT, FAMILY_LABELS, THEME_FAMILY_IDS, type EffectiveMode, type ThemeFamily } from '@renderer/theme/theme-contract';

interface Props {
  readonly palette: ThemePalette;
  readonly effective: 'light' | 'dark';
  readonly onSelect: (palette: ThemePalette) => void;
}

function previewColours(family: ThemeFamily, mode: EffectiveMode): readonly string[] {
  const [base, green, highlight] = FAMILY_SWATCHES[family][mode];
  const { accent } = accentValues(family, DEFAULT_ACCENT[family][mode], mode);
  return [base, accent, green, highlight];
}

const CARD = 'pressable flex w-[152px] flex-col items-stretch gap-[9px] rounded-xl p-2.5 text-left text-[13px] transition-colors focus-visible:rounded-xl';
const SELECTED = 'bg-[--accent-soft] shadow-[inset_0_0_0_1.5px_var(--accent)]';
const UNSELECTED = 'bg-[--surface-field] hover:bg-[--surface-active]';

/**
 * Theme family picker: one `aria-pressed` button per registry family, each previewing its own swatch set for
 * the `effective` theme (base, the family's default accent, green, highlight). The selected card gets the accent-soft fill, an inset accent ring and a
 * decorative check, so its accessible name stays the palette label. Emits `onSelect(palette)`.
 */
export function PaletteCards({ palette, effective, onSelect }: Props) {
  return (
    <div className="flex flex-wrap gap-2.5">
      {THEME_FAMILY_IDS.map((id) => {
        const selected = palette === id;
        const label = FAMILY_LABELS[id];
        return (
          <button
            key={id}
            data-testid={SETTINGS_TAB_TESTIDS.themeCard(id)}
            type="button"
            aria-pressed={selected}
            onClick={() => onSelect(id)}
            className={`${CARD} ${selected ? SELECTED : UNSELECTED}`}
          >
            <span aria-hidden="true" className="flex h-[26px] overflow-hidden rounded-[7px]">
              {previewColours(id, effective).map((colour) => (
                <span key={colour} className="flex-1" style={{ background: colour }} />
              ))}
            </span>
            {selected ? (
              <span className="flex items-center justify-between font-medium text-[--accent-soft-text]">
                {label}
                <CheckIcon size={ICON_SIZE.md} />
              </span>
            ) : (
              <span className="text-[--text]">{label}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
