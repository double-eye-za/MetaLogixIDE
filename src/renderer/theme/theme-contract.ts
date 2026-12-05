/**
 * Theme registry contract: family ids and labels, each family's named accents, the default accent
 * per mode, and the storage keys. Pure data with no colour values (those live in accent-table.ts).
 * CSS cannot import this file; tests/unit/renderer/theme-registry.test.ts guards the CSS side.
 */

export const THEME_FAMILY_IDS = ['default', 'catppuccin', 'rose-pine', 'nord', 'tokyonight'] as const;
export type ThemeFamily = (typeof THEME_FAMILY_IDS)[number];
export type EffectiveMode = 'dark' | 'light';

/** Card and palette labels. The id `default` is kept for storage and CSS; its label is "metaIDE". */
export const FAMILY_LABELS: Readonly<Record<ThemeFamily, string>> = {
  default: 'metaIDE',
  catppuccin: 'Catppuccin',
  'rose-pine': 'Rosé Pine',
  nord: 'Nord',
  tokyonight: 'Tokyo Night',
};

/** Accent ids per family, in picker order. */
export const ACCENT_IDS = {
  default: ['blue', 'purple', 'pink', 'orange', 'green', 'cyan'],
  catppuccin: ['blue', 'lavender', 'mauve', 'pink', 'red', 'peach', 'green', 'teal'],
  'rose-pine': ['love', 'gold', 'rose', 'pine', 'foam', 'iris'],
  nord: ['frost', 'frost-teal', 'frost-blue', 'frost-deep', 'aurora-red', 'aurora-orange', 'aurora-green', 'aurora-purple'],
  tokyonight: ['blue', 'cyan', 'teal', 'green', 'yellow', 'orange', 'red', 'magenta'],
} as const satisfies Record<ThemeFamily, readonly string[]>;

export type AccentId<F extends ThemeFamily = ThemeFamily> = (typeof ACCENT_IDS)[F][number];

/** Display names, keyed by accent id (ids shared across families share a name). */
export const ACCENT_LABELS: Readonly<Record<AccentId, string>> = {
  blue: 'Blue',
  purple: 'Purple',
  pink: 'Pink',
  orange: 'Orange',
  green: 'Green',
  cyan: 'Cyan',
  lavender: 'Lavender',
  mauve: 'Mauve',
  red: 'Red',
  peach: 'Peach',
  teal: 'Teal',
  love: 'Love',
  gold: 'Gold',
  rose: 'Rose',
  pine: 'Pine',
  foam: 'Foam',
  iris: 'Iris',
  frost: 'Frost',
  'frost-teal': 'Frost Teal',
  'frost-blue': 'Frost Blue',
  'frost-deep': 'Frost Deep',
  'aurora-red': 'Aurora Red',
  'aurora-orange': 'Aurora Orange',
  'aurora-green': 'Aurora Green',
  'aurora-purple': 'Aurora Purple',
  yellow: 'Yellow',
  magenta: 'Magenta',
};

/** The accent the family's CSS paints when the user never picked one. Rosé Pine differs per mode. */
export const DEFAULT_ACCENT: { readonly [F in ThemeFamily]: Readonly<Record<EffectiveMode, AccentId<F>>> } = {
  default: { dark: 'blue', light: 'blue' },
  catppuccin: { dark: 'blue', light: 'blue' },
  'rose-pine': { dark: 'iris', light: 'pine' },
  nord: { dark: 'frost', light: 'frost' },
  tokyonight: { dark: 'blue', light: 'blue' },
};

export const THEME_STORAGE_KEYS = {
  mode: 'metaide.theme.v2',
  family: 'metaide.theme.palette',
  accentPrefix: 'metaide.theme.accent.',
} as const;

/** Storage key for one family's explicit accent pick; absent means "never picked". */
export function accentStorageKey(family: ThemeFamily): string {
  return `${THEME_STORAGE_KEYS.accentPrefix}${family}`;
}

export function isThemeFamily(value: unknown): value is ThemeFamily {
  return typeof value === 'string' && (THEME_FAMILY_IDS as readonly string[]).includes(value);
}

/** True only for an accent id that belongs to `family`; anything else (other family, junk) is false. */
export function isAccentFor<F extends ThemeFamily>(family: F, value: unknown): value is AccentId<F> {
  return typeof value === 'string' && (ACCENT_IDS[family] as readonly string[]).includes(value);
}
