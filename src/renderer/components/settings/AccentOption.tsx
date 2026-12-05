import type { KeyboardEvent } from 'react';
import { CheckIcon } from '@renderer/components/CheckIcon';
import { ICON_SIZE } from '@renderer/components/icon-size';
import { SETTINGS_TAB_TESTIDS } from '@renderer/components/settings/settings-tabs-contract';
import type { AccentValues } from '@renderer/theme/accent-table';
import { ACCENT_LABELS, type AccentId } from '@renderer/theme/theme-contract';

interface Props {
  readonly id: AccentId;
  readonly checked: boolean;
  readonly values: AccentValues;
  readonly onSelect: (accent: AccentId) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

const OPTION =
  'pressable flex min-h-11 min-w-[72px] flex-col items-center justify-center gap-1 rounded-lg px-1 py-1 text-center text-[12px] leading-tight text-[--text] focus-visible:rounded-lg';
const RING = 'shadow-[0_0_0_2px_var(--surface-field),0_0_0_4px_var(--text)]';

/**
 * One accent radio: a colour swatch (ring plus check glyph when `checked`) above its visible name. The
 * name is the radio's only accessible name, so there is no aria-label. Only the checked radio is
 * tabbable. Emits `onSelect(id)` on click; key handling is delegated to `onKeyDown`.
 */
export function AccentOption({ id, checked, values, onSelect, onKeyDown }: Props) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={checked ? 0 : -1}
      data-accent-id={id}
      data-testid={SETTINGS_TAB_TESTIDS.accentOption(id)}
      onClick={() => onSelect(id)}
      onKeyDown={onKeyDown}
      className={OPTION}
    >
      <span
        data-swatch
        aria-hidden="true"
        className={`flex h-7 w-7 items-center justify-center rounded-full ${checked ? RING : ''}`}
        style={{ background: values.accent, color: values.ink }}
      >
        {checked && <CheckIcon size={ICON_SIZE.md} />}
      </span>
      {ACCENT_LABELS[id]}
    </button>
  );
}
