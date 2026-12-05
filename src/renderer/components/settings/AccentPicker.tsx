import type { KeyboardEvent } from 'react';
import { AccentOption } from '@renderer/components/settings/AccentOption';
import { nextOptionIndex } from '@renderer/components/settings/option-keys';
import { SETTINGS_TAB_COPY, SETTINGS_TAB_TESTIDS } from '@renderer/components/settings/settings-tabs-contract';
import { accentValues } from '@renderer/theme/accent-table';
import { ACCENT_IDS, type AccentId, type EffectiveMode, type ThemeFamily } from '@renderer/theme/theme-contract';

interface Props {
  readonly family: ThemeFamily;
  readonly accent: AccentId;
  readonly effective: EffectiveMode;
  readonly onSelect: (accent: AccentId) => void;
}

/**
 * Accent picker: a radiogroup named "Accent" with one swatch radio per accent of `family`, painted
 * with the table colour for the `effective` mode. The `accent` radio is checked, tabbable and
 * marked by a ring plus a check glyph, so selection never relies on colour alone. Arrow keys move
 * and select with wrap-around, then focus the new radio. Emits `onSelect(accentId)`.
 */
export function AccentPicker({ family, accent, effective, onSelect }: Props) {
  const ids: readonly AccentId[] = ACCENT_IDS[family];

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    const next = nextOptionIndex(ids.indexOf(accent), ids.length, event.key);
    if (next === null) return;
    event.preventDefault();
    const id = ids[next];
    if (id === undefined) return;
    onSelect(id);
    event.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-accent-id="${id}"]`)?.focus();
  }

  return (
    <div
      role="radiogroup"
      aria-label={SETTINGS_TAB_COPY.accentGroupLabel}
      data-testid={SETTINGS_TAB_TESTIDS.accentPicker}
      className="flex flex-wrap gap-1"
    >
      {ids.map((id) => (
        <AccentOption
          key={id}
          id={id}
          checked={id === accent}
          values={accentValues(family, id, effective)}
          onSelect={onSelect}
          onKeyDown={onKeyDown}
        />
      ))}
    </div>
  );
}
