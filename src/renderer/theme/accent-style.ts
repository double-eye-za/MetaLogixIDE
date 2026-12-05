/**
 * Accent application as inline custom properties on `<html>` (plan settings-tabs-themes §2.2). The family CSS
 * already paints each family's default accent per mode, including its hand-tuned frosted literals, so
 * `accentOverrides` returns null whenever the resolved accent is that default (AC23 by construction). For any
 * other accent it returns `--accent`, its ink and lift, plus the frosted chrome tokens the family blocks
 * hard-code (chip text, label, focus ring, marks) and the soft-chip and badge text, re-pointed at the accent's
 * tuned lift so accent-tinted text keeps its contrast on every surface. Only hex values from the
 * compiled accent table reach the map; a stored id is only ever compared against the family's whitelist.
 */
import { accentValues } from './accent-table';
import { DEFAULT_ACCENT, isAccentFor, type AccentId, type EffectiveMode, type ThemeFamily } from './theme-contract';

export const ACCENT_OVERRIDE_VARS = [
  '--accent',
  '--accent-text',
  '--accent-lift',
  '--accent-soft-text',
  '--badge-accent-text',
  '--chrome-chip-text',
  '--chrome-accent-label',
  '--chrome-focus-ring',
  '--chrome-accent-mark',
  '--terminal-accent-mark',
] as const;

export type AccentOverrideVar = (typeof ACCENT_OVERRIDE_VARS)[number];
export type AccentOverrides = Readonly<Record<AccentOverrideVar, string>>;

/** The accent painted for `family` in `mode`: the explicit pick when it belongs to the family, else the mode default. */
export function resolveAccent<F extends ThemeFamily>(family: F, mode: EffectiveMode, stored: AccentId | null): AccentId<F> {
  return isAccentFor(family, stored) ? stored : DEFAULT_ACCENT[family][mode];
}

/** Inline overrides for the resolved accent, or null when the family CSS already paints it. */
export function accentOverrides(family: ThemeFamily, mode: EffectiveMode, stored: AccentId | null): AccentOverrides | null {
  const accent = resolveAccent(family, mode, stored);
  if (accent === DEFAULT_ACCENT[family][mode]) return null;
  const v = accentValues(family, accent, mode);
  return {
    '--accent': v.accent,
    '--accent-text': v.ink,
    '--accent-lift': v.lift,
    '--accent-soft-text': 'var(--accent-lift)',
    '--badge-accent-text': 'var(--accent-lift)',
    '--chrome-chip-text': 'var(--accent-lift)',
    '--chrome-accent-label': 'var(--accent-lift)',
    '--chrome-focus-ring': 'var(--accent-lift)',
    '--chrome-accent-mark': 'var(--accent-lift)',
    '--terminal-accent-mark': 'var(--accent-lift)',
  };
}
