/**
 * Accent colour values per family, accent and mode (plan §7). `accent` is the token value, `ink`
 * the text drawn on it, `lift` the accent-tinted text used by frosted chip and label text.
 * Values marked "adjusted" in the plan are official colours darkened (light) or lightened (dark)
 * to meet the contrast floors (D12), tuned against the real-cascade oracle (accent-contrast.test.ts). `lift`
 * defaults to the accent; where given it is the same hue moved further toward the mode's pole.
 */
import { ACCENT_IDS, type AccentId, type EffectiveMode, type ThemeFamily } from './theme-contract';

export interface AccentValues {
  readonly accent: string;
  readonly ink: string;
  readonly lift: string;
}

type FamilyTable<F extends ThemeFamily> = { readonly [A in AccentId<F>]: Readonly<Record<EffectiveMode, AccentValues>> };
export type AccentTable = { readonly [F in ThemeFamily]: FamilyTable<F> };

function v(accent: string, ink: string, lift = accent): AccentValues {
  return { accent, ink, lift };
}

function pair(dark: AccentValues, light: AccentValues): Readonly<Record<EffectiveMode, AccentValues>> {
  return { dark, light };
}

const META_DARK_INK = '#11131a';
const CTP_DARK_INK = '#1e1e2e';
const RP_DARK_INK = '#191724';
const NORD_DARK_INK = '#2e3440';
const TN_DARK_INK = '#1a1b26';
const WHITE = '#fff';

export const ACCENT_TABLE: AccentTable = {
  default: {
    blue: pair(v('#3b82f6', WHITE), v('#2563eb', WHITE)),
    purple: pair(v('#bb9af7', META_DARK_INK, '#c0a1f8'), v('#7637e1', WHITE, '#622ebb')),
    pink: pair(v('#f7768e', META_DARK_INK, '#f991a5'), v('#be185d', WHITE, '#9c144c')),
    orange: pair(v('#ff9e64', META_DARK_INK), v('#af3b0b', WHITE, '#903009')),
    green: pair(v('#9ece6a', META_DARK_INK), v('#126c33', WHITE, '#0f5d2d')),
    cyan: pair(v('#7dcfff', META_DARK_INK), v('#0c667f', WHITE, '#0b586d')),
  },
  catppuccin: {
    blue: pair(v('#89b4fa', CTP_DARK_INK), v('#1e66f5', '#eff1f5')),
    lavender: pair(v('#b4befe', CTP_DARK_INK), v('#47549d', WHITE, '#404b8c')),
    mauve: pair(v('#cba6f7', CTP_DARK_INK, '#d1b1f8'), v('#7d34dc', WHITE, '#672bb6')),
    pink: pair(v('#f3c0e5', CTP_DARK_INK, '#f5c2e7'), v('#864474', WHITE, '#763c66')),
    red: pair(v('#f38ba8', CTP_DARK_INK, '#f6a9bf'), v('#ca0e37', WHITE, '#9e0b2b')),
    peach: pair(v('#fab387', CTP_DARK_INK), v('#a24007', WHITE, '#893606')),
    green: pair(v('#a3de9e', CTP_DARK_INK, '#a6e3a1'), v('#2a671c', WHITE, '#255c19')),
    teal: pair(v('#91ddd1', CTP_DARK_INK, '#94e2d5'), v('#10666b', WHITE, '#0e595e')),
  },
  'rose-pine': {
    love: pair(v('#eb6f92', RP_DARK_INK, '#f4b3c5'), v('#8e4e60', WHITE, '#7d4555')),
    gold: pair(v('#f6c177', RP_DARK_INK), v('#84591d', WHITE, '#744e1a')),
    rose: pair(v('#ebbcba', RP_DARK_INK), v('#885250', WHITE, '#794947')),
    pine: pair(v('#5f94a8', RP_DARK_INK, '#aec9d3'), v('#286983', '#faf4ed')),
    foam: pair(v('#9ccfd8', RP_DARK_INK), v('#3c6871', WHITE, '#355c63')),
    iris: pair(v('#c4a7e7', RP_DARK_INK), v('#69597c', WHITE, '#5f5070')),
  },
  nord: {
    frost: pair(v('#88c0d0', NORD_DARK_INK), v('#415c64', WHITE)),
    'frost-teal': pair(v('#8fbcbb', NORD_DARK_INK, '#bed8d8'), v('#465c5b', WHITE, '#405454')),
    'frost-blue': pair(v('#96b1cc', NORD_DARK_INK, '#c4d3e2'), v('#485a6b', WHITE, '#435364')),
    'frost-deep': pair(v('#9bb0cb', NORD_DARK_INK, '#c6d2e2'), v('#415a78', WHITE, '#3c536e')),
    'aurora-red': pair(v('#d89fa4', NORD_DARK_INK, '#e9cacd'), v('#8b464d', WHITE, '#7c3f45')),
    'aurora-orange': pair(v('#daa18e', NORD_DARK_INK, '#eacbc0'), v('#784e41', WHITE, '#6e483b')),
    'aurora-green': pair(v('#a3be8c', NORD_DARK_INK, '#c8d8ba'), v('#505c44', WHITE, '#49553f')),
    'aurora-purple': pair(v('#c4a5be', NORD_DARK_INK, '#ddccda'), v('#675162', WHITE, '#604b5c')),
  },
  tokyonight: {
    blue: pair(v('#7aa2f7', TN_DARK_INK), v('#1e5299', WHITE)),
    cyan: pair(v('#78c7f5', TN_DARK_INK, '#7dcfff'), v('#005b7a', WHITE, '#004e68')),
    teal: pair(v('#1abc9c', TN_DARK_INK, '#5acfb8'), v('#0b5f4f', WHITE, '#0a5244')),
    green: pair(v('#9ece6a', TN_DARK_INK), v('#42572a', WHITE, '#3c4f26')),
    yellow: pair(v('#e0af68', TN_DARK_INK, '#e2b573'), v('#644d2c', WHITE, '#5a4528')),
    orange: pair(v('#ff9e64', TN_DARK_INK, '#ffa772'), v('#834400', WHITE, '#703a00')),
    red: pair(v('#f7768e', TN_DARK_INK, '#faa5b4'), v('#b11e49', WHITE, '#8a1839')),
    magenta: pair(v('#bb9af7', TN_DARK_INK, '#cab0f9'), v('#693aa7', WHITE, '#5b3291')),
  },
};

/** Card preview: [base, green, highlight]; the accent slot comes from the family's default accent. */
export type FamilySwatch = readonly [base: string, green: string, highlight: string];

export const FAMILY_SWATCHES: { readonly [F in ThemeFamily]: Readonly<Record<EffectiveMode, FamilySwatch>> } = {
  default: { dark: ['#1c2028', '#22c55e', '#fbbf24'], light: ['#eceef3', '#16a34a', '#d97706'] },
  catppuccin: { dark: ['#1e1e2e', '#a6e3a1', '#f5c2e7'], light: ['#eff1f5', '#40a02b', '#ea76cb'] },
  'rose-pine': { dark: ['#191724', '#9ccfd8', '#f6c177'], light: ['#faf4ed', '#56949f', '#ea9d34'] },
  nord: { dark: ['#2e3440', '#a3be8c', '#ebcb8b'], light: ['#eceff4', '#6a7b5b', '#d08770'] },
  tokyonight: { dark: ['#1a1b26', '#9ece6a', '#bb9af7'], light: ['#e1e2e7', '#587539', '#9854f1'] },
};

/** Look up one accent's values; `accent` must belong to `family`. */
export function accentValues<F extends ThemeFamily>(family: F, accent: AccentId<F>, mode: EffectiveMode): AccentValues {
  return (ACCENT_TABLE[family] as FamilyTable<F>)[accent][mode];
}

/** Every family's accent ids in picker order (re-exported for table-driven tests). */
export const TABLE_ACCENT_IDS = ACCENT_IDS;
