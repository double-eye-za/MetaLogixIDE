/**
 * Accent contrast over the whole accent table (spec settings-tabs-themes AC18, AC20, AC23; plan A2-7). For
 * every family × mode (explicit and system-following) × accent, the real stylesheets are cascaded with the
 * accent's inline `<html>` overrides (none for the family default), at Frosted chrome off and at every chrome
 * level × terminal frost × Reduce transparency, and every accent-coloured pair is measured on the resolved
 * opaque surface the frosted-chrome oracle computes: frost layers flattened over the black-to-white material
 * envelope. Exactly two pairs are exempt (D13): metaIDE dark Blue ink and Catppuccin light Blue ink.
 */
import { describe, expect, it } from 'vitest';
import { CONTRAST_GRAPHIC, CONTRAST_TEXT } from '@renderer/markdown/mermaid/paletteContract';
import { CHROME_FROST_LEVELS } from '@shared/frosted-glass';
import { ACCENT_IDS, DEFAULT_ACCENT, THEME_FAMILY_IDS, type AccentId } from '@renderer/theme/theme-contract';
import { accentValues } from '@renderer/theme/accent-table';
import { accentOverrides } from '@renderer/theme/accent-style';
import { flatten, modalSurface, ratio, reducedSurface, unders, type ModalParams } from './helpers/modal-composite';
import {
  ALL_COMBOS,
  BASE,
  at,
  chip,
  composites,
  evalColour,
  lookup,
  minRatio,
  over,
  token,
  tree,
  type Colour,
  type Combo,
  type Decl,
  type Region,
  type State,
  type Tree,
} from './helpers/css-cascade';

/** D13: today's two inks, left as they are so no existing user sees a change; every other pair must pass. */
const D13_EXCEPTIONS = ['default/dark blue: --accent-text on --accent', 'catppuccin/light blue: --accent-text on --accent'] as const;

const STATES: readonly (readonly [string, State])[] = [
  ['Frosted chrome off', BASE],
  ['Frosted chrome off, Reduce transparency', { ...BASE, reduceTransparency: true }],
  ...CHROME_FROST_LEVELS.flatMap((cl) =>
    (['subtle', 'strong'] as const).flatMap((tl) =>
      [false, true].map((rt) => [`chrome ${cl}, terminal ${tl}${rt ? ', Reduce transparency' : ''}`, at(cl, tl, rt)] as const),
    ),
  ),
];

/**
 * Where accent paint actually sits, as the frosted-chrome oracle's inventory records it: on the chrome every
 * accent glyph reads `--accent-mark` and labels read `--accent-label`; bare `--accent` text (links, Diff and
 * Settings labels) sits on the opaque working-area sheet; the frosted Shell sheet paints only its tab-strip
 * `--accent-mark`; a split card carries the focused-pane ring.
 */
type Site = 'chrome' | 'sheet' | 'shell' | 'card';
const SITES: readonly (readonly [Site, Region, 'shell' | 'other'])[] = [
  ['chrome', 'chrome', 'shell'],
  ['sheet', 'sheet', 'other'],
  ['shell', 'sheet', 'shell'],
  ['card', 'card', 'shell'],
];

const FOCUS = 'var(--focus-outline, color-mix(in oklab, var(--accent) 70%, transparent))';
const MARK = 'var(--accent-mark, var(--accent))';
const LABEL = 'var(--accent-label, var(--accent))';

type Check = readonly [string, number, number];

const inlineOf = (c: Combo, accent: AccentId): Decl[] | undefined => {
  const map = accentOverrides(c.palette, c.resolved, accent);
  return map ? Object.entries(map) : undefined;
};

/** Contrast of a translucent paint against the backdrop it is drawn over. */
const ringMin = (paint: Colour, under: readonly Colour[]): number => Math.min(...under.map((u) => ratio(over(paint, u), u)));

function chipChecks(where: string, t: Tree): Check[] {
  const soft = chip(t, '--accent-soft');
  return [
    [`--accent-soft-text on --accent-soft (${where})`, minRatio(token(t, '--accent-soft-text'), soft), CONTRAST_TEXT],
    [`--badge-accent-text on its --accent-soft badge (${where})`, minRatio(token(t, '--badge-accent-text'), soft), CONTRAST_TEXT],
    [`--text on an --accent-soft selected row (${where})`, minRatio(token(t, '--text'), soft), CONTRAST_TEXT],
  ];
}

function siteChecks(site: Site, t: Tree): Check[] {
  const surface = composites(t);
  if (site === 'card') return [['--pane-ring on the split card', ringMin(token(t, '--pane-ring'), surface), CONTRAST_GRAPHIC]];
  if (site === 'shell') return [['--accent-mark on the Shell sheet tab strip', minRatio(evalColour(MARK, t.scope), surface), CONTRAST_GRAPHIC]];
  const focus: Check = [`focus outline on the ${site}`, ringMin(evalColour(FOCUS, t.scope), surface), CONTRAST_GRAPHIC];
  if (site === 'chrome')
    return [
      ['--accent-mark on the chrome', minRatio(evalColour(MARK, t.scope), surface), CONTRAST_GRAPHIC],
      ['--accent-label on the chrome', minRatio(evalColour(LABEL, t.scope), surface), CONTRAST_TEXT],
      focus,
      ...chipChecks('chrome', t),
    ];
  return [
    ['--accent as a mark on the sheet', minRatio(token(t, '--accent'), surface), CONTRAST_GRAPHIC],
    ['--accent as link text on the sheet', minRatio(token(t, '--accent'), surface), CONTRAST_TEXT],
    ['--accent-label on the sheet', minRatio(evalColour(LABEL, t.scope), surface), CONTRAST_TEXT],
    focus,
    ...chipChecks('sheet', t),
  ];
}

function modalParams(t: Tree): ModalParams {
  const raw = (name: string): string => lookup(name, t.scope)?.expr ?? '';
  const scrim = raw('--modal-scrim');
  const darken = /calc\(r \* ([\d.]+)\)/.exec(scrim)?.[1];
  return {
    scrimAlpha: Number(/\/\s*([\d.]+)\)\s*$/.exec(scrim)?.[1]),
    scrimDarken: darken === undefined ? 1 : Number(darken),
    lift: Number.parseFloat(raw('--modal-lift')) / 100,
    panelAlpha: Number(raw('--modal-panel-alpha')),
  };
}

/** The highlighted modal row and the command palette chip, over the glass and the opaque panel on both bases. */
function modalChecks(c: Combo, t: Tree): Check[] {
  const theme = { dark: c.resolved === 'dark', bg: token(t, '--bg'), panelStrong: token(t, '--panel-strong') };
  const params = modalParams(t);
  const base = unders(theme);
  const panels = [base.bg, base.panelStrong].flatMap((u) => [modalSurface(theme, params, u), reducedSurface(theme, params, u)]);
  const rows = panels.map((p) => over(token(t, '--modal-row-active'), p));
  return [
    ['text on --modal-row-active', minRatio(token(t, '--modal-row-active-text'), rows), CONTRAST_TEXT],
    ['command palette chip (--accent on --modal-row-active)', minRatio(token(t, '--accent'), rows), CONTRAST_TEXT],
  ];
}

/** `--bg` as the modal oracle flattens it: over the vibrancy stand-in for its appearance. */
function bgChecks(t: Tree, dark: boolean): Check[] {
  const flat = [flatten(token(t, '--bg'), dark)];
  const accent = token(t, '--accent');
  return [
    ['--accent as a mark on --bg', minRatio(accent, flat), CONTRAST_GRAPHIC],
    ['--accent as link text on --bg', minRatio(accent, flat), CONTRAST_TEXT],
    ['--accent-text on --accent', ratio(token(t, '--accent-text'), accent), CONTRAST_TEXT],
  ];
}

function stateChecks(c: Combo, accent: AccentId, state: State): Check[] {
  const inline = inlineOf(c, accent);
  const checks: Check[] = SITES.flatMap(([site, region, content]) => siteChecks(site, tree(c, state, region, content, inline)));
  checks.push(...modalChecks(c, tree(c, state, 'modal', 'shell', inline)));
  if (state.platform === null) checks.push(...bgChecks(tree(c, state, 'chrome', 'shell', inline), c.resolved === 'dark'));
  return checks;
}

interface Shortfall {
  readonly what: string;
  readonly value: number;
  readonly floor: number;
  readonly state: string;
}

/** Every pair below its floor, at its worst state. */
function shortfalls(c: Combo, accent: AccentId): Shortfall[] {
  const worst = new Map<string, Shortfall>();
  for (const [state, root] of STATES)
    for (const [what, value, floor] of stateChecks(c, accent, root)) {
      const seen = worst.get(what);
      if (!seen || !(value >= seen.value)) worst.set(what, { what, value, floor, state });
    }
  return [...worst.values()].filter((w) => !(w.value >= w.floor));
}

const describeShortfall = (c: Combo, accent: AccentId, w: Shortfall): string =>
  `${c.palette}/${c.resolved} ${accent}: ${w.what} (${w.state}: ${w.value.toFixed(2)} < ${w.floor})`;

/**
 * Shared-formula debt (orchestrator ruling on AC20): styles.css paints the split-card ring at 28% accent and the
 * command palette chip as accent text on an accent-tinted row, for every accent alike. No accent value can lift
 * them to their floor; they are a deferred follow-up beside D15 and are re-checked below so a fix unpins them.
 */
const SHARED_DEBT = ['--pane-ring on the split card', 'command palette chip (--accent on --modal-row-active)'] as const;

/** Residual debt (reported to the orchestrator): --text on a red-tinted row on the light Catppuccin sheet; no same-hue shade clears it. */
const RESIDUAL_DEBT = ['catppuccin/light red: --text on an --accent-soft selected row (sheet)'] as const;

const LEGACY = ['default', 'catppuccin', 'rose-pine'] as const;
const isLegacyDefault = (c: Combo, accent: AccentId): boolean =>
  (LEGACY as readonly string[]).includes(c.palette) && accent === DEFAULT_ACCENT[c.palette][c.resolved];

/**
 * D13 no-regression debt (orchestrator ruling on AC20): the legacy families' never-picked accents are painted by
 * the stylesheets D13 freezes, so each pair they already miss is pinned at today's worst value and must not drop.
 */
const LEGACY_DEFAULT_DEBT: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'default/dark': {
    '--accent-label on the chrome': 4.05,
    'focus outline on the chrome': 2.27,
    '--accent as link text on the sheet': 4.09,
    '--accent-label on the sheet': 4.09,
    'focus outline on the sheet': 2.7,
    '--accent as link text on --bg': 4.42,
  },
  'default/light': {
    '--accent-label on the chrome': 4.13,
    'focus outline on the chrome': 2.31,
    '--accent as link text on the sheet': 4.33,
    '--accent-label on the sheet': 4.33,
    'focus outline on the sheet': 2.72,
    '--accent as link text on --bg': 4.36,
  },
  'catppuccin/light': {
    '--accent-label on the chrome': 4.03,
    'focus outline on the chrome': 2.24,
    '--accent-soft-text on --accent-soft (chrome)': 3.57,
    '--accent as link text on the sheet': 3.85,
    '--accent-label on the sheet': 3.85,
    'focus outline on the sheet': 2.55,
    '--accent-soft-text on --accent-soft (sheet)': 3.43,
    '--accent as link text on --bg': 4.34,
  },
  'rose-pine/light': {
    '--accent-soft-text on --accent-soft (sheet)': 4.24,
  },
};

const exempt = (c: Combo, accent: AccentId, w: Shortfall): boolean =>
  (SHARED_DEBT as readonly string[]).includes(w.what) ||
  D13_EXCEPTIONS.includes(`${c.palette}/${c.resolved} ${accent}: ${w.what}` as (typeof D13_EXCEPTIONS)[number]) ||
  (RESIDUAL_DEBT as readonly string[]).includes(`${c.palette}/${c.resolved} ${accent}: ${w.what}`) ||
  (isLegacyDefault(c, accent) && LEGACY_DEFAULT_DEBT[`${c.palette}/${c.resolved}`]?.[w.what] !== undefined);

const CASES = ALL_COMBOS.flatMap((c) => (ACCENT_IDS[c.palette] as readonly AccentId[]).map((a) => [`${c.label} ${a}`, c, a] as const));
const LEGACY_DEFAULT_CASES = CASES.filter(([, c, a]) => isLegacyDefault(c, a));

describe('accent contrast over the whole table (AC20)', () => {
  it.each(CASES)('%s', (_, c, accent) => {
    expect(shortfalls(c, accent).filter((w) => !exempt(c, accent, w)).map((w) => describeShortfall(c, accent, w))).toEqual([]);
  });
});

describe('pinned AC20 debt, re-checked', () => {
  it.each(LEGACY_DEFAULT_CASES)('%s: never-picked legacy pairs do not drop below today, and each pin still fails', (_, c, accent) => {
    const pins = LEGACY_DEFAULT_DEBT[`${c.palette}/${c.resolved}`] ?? {};
    const now = new Map(shortfalls(c, accent).map((w) => [w.what, w.value]));
    for (const [what, today] of Object.entries(pins)) {
      expect(now.has(what), `${what} now passes: unpin it`).toBe(true);
      expect(now.get(what), what).toBeGreaterThanOrEqual(today - 0.005);
    }
  });

  it.each(SHARED_DEBT)('%s still fails for some accent (else unpin it)', (what) => {
    const [, c, accent] = CASES[0] as (typeof CASES)[number];
    expect(shortfalls(c, accent).some((w) => w.what === what)).toBe(true);
  });
});

describe('D13 named exceptions (AC20)', () => {
  it('lists exactly the two inks the spec names', () => {
    expect(D13_EXCEPTIONS).toEqual(['default/dark blue: --accent-text on --accent', 'catppuccin/light blue: --accent-text on --accent']);
  });

  it.each([
    ['default', 'dark', 'blue', '#fff', '#3b82f6'],
    ['catppuccin', 'light', 'blue', '#eff1f5', '#1e66f5'],
  ] as const)('%s %s %s ink %s on %s is still below 4.5:1 (else drop the exception)', (family, mode, accent, ink, fill) => {
    const v = accentValues(family, accent, mode);
    expect([v.ink, v.accent]).toEqual([ink, fill]);
    expect(ratio({ c: hexOf(ink), a: 1 }, { c: hexOf(fill), a: 1 })).toBeLessThan(CONTRAST_TEXT);
  });
});

function hexOf(h: string): Colour['c'] {
  const s = h.length === 4 ? h.replace(/[0-9a-f]/gi, '$&$&') : h;
  return [1, 3, 5].map((i) => Number.parseInt(s.slice(i, i + 2), 16) / 255) as unknown as Colour['c'];
}

/** Accent-derived tokens (AC18), each in a region that paints it. */
const DERIVED: readonly (readonly [string, Region])[] = [
  ['--accent', 'chrome'],
  ['--accent-soft', 'sheet'],
  ['--accent-soft-text', 'sheet'],
  ['--pane-ring', 'card'],
  ['--badge-accent-text', 'sheet'],
  ['--modal-row-active', 'modal'],
  ['--accent-soft', 'chrome'],
  ['--accent-soft-text', 'chrome'],
];

/** A token's colour, or null where the family leaves it undeclared (metaIDE has no ANSI tokens). */
function maybeToken(t: Tree, name: string): Colour | null {
  return lookup(name, t.scope) ? token(t, name) : null;
}

/** Semantic tokens the accent must never move (AC18 non-goals). */
const SEMANTIC = ['--danger', '--agent-idle', '--agent-busy', '--agent-blocked', '--hue-pink', '--hue-cyan', '--hue-yellow', '--hue-orange', '--hljs-keyword', '--hljs-string', '--term-fg', '--term-cursor', '--term-selection', '--term-red', '--term-blue', '--text', '--bg'];

const FRAMES: readonly (readonly [string, State])[] = [
  ['Frosted chrome off', BASE],
  ['chrome medium, terminal subtle', at('medium', 'subtle')],
];

describe.each(THEME_FAMILY_IDS)('%s tokens follow the accent (AC18, AC22, AC23)', (family) => {
  const combos = ALL_COMBOS.filter((c) => c.palette === family);
  const others = (c: Combo) => (ACCENT_IDS[family] as readonly AccentId[]).filter((a) => a !== DEFAULT_ACCENT[family][c.resolved]);

  it.each(combos)('$label: every derived token moves with a non-default accent, frosted marks and focus ring included', (c) => {
    for (const [frame, state] of FRAMES)
      for (const a of others(c)) {
        const inline = inlineOf(c, a);
        for (const [name, region] of DERIVED) {
          const before = token(tree(c, state, region), name);
          const after = token(tree(c, state, region, 'shell', inline), name);
          expect(after, `${frame} ${a} ${region} ${name}`).not.toEqual(before);
        }
        const mac = tree(c, at('strong', 'subtle'), 'chrome', 'shell', inline);
        expect(evalColour(MARK, mac.scope), `${a} chrome mark`).toEqual(evalColour('var(--accent-lift)', mac.scope));
        expect(evalColour(FOCUS, mac.scope), `${a} chrome focus ring`).toEqual(evalColour('var(--accent-lift)', mac.scope));
        expect(token(mac, '--accent-soft-text'), `${a} chrome chip text`).toEqual(evalColour('var(--accent-lift)', mac.scope));
      }
  });

  it.each(combos)('$label: semantic and terminal tokens are identical with and without an accent override', (c) => {
    for (const [frame, state] of FRAMES)
      for (const a of others(c))
        for (const region of ['chrome', 'sheet', 'card'] as const)
          for (const name of SEMANTIC)
            expect(maybeToken(tree(c, state, region, 'shell', inlineOf(c, a)), name), `${frame} ${a} ${region} ${name}`).toEqual(maybeToken(tree(c, state, region), name));
  });

  it.each(combos)('$label: with no pick the default paints with no inline override, so today stays as is (AC23)', (c) => {
    expect(inlineOf(c, DEFAULT_ACCENT[family][c.resolved])).toBeUndefined();
    const v = accentValues(family, DEFAULT_ACCENT[family][c.resolved] as never, c.resolved);
    const root = tree(c, BASE, 'chrome');
    expect(token(root, '--accent')).toEqual(evalColour(v.accent, root.scope));
    expect(token(root, '--accent-text')).toEqual(evalColour(v.ink, root.scope));
  });
});
