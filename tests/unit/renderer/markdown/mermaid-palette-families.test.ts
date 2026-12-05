/**
 * Every registered theme family must give Mermaid a usable palette. For each family × mode
 * (explicit and system-following) × Frosted chrome state, the theme tokens are resolved from the
 * real stylesheets on `<html>`, where `readThemeTokens` reads them, and `mermaidThemeVariables`
 * must derive a palette without throwing (a `CategoricalColourError` or contrast fit failure
 * means diagrams fail to render in that theme).
 */
import { describe, expect, it } from 'vitest';
import { mermaidThemeVariables } from '@renderer/markdown/mermaid/mermaidPalette';
import { accentOverrides } from '@renderer/theme/accent-style';
import { ACCENT_IDS, DEFAULT_ACCENT, type AccentId } from '@renderer/theme/theme-contract';
import { THEME_TOKEN_NAMES, type ThemeTokens } from '@renderer/markdown/mermaid/paletteContract';
import {
  ALL_COMBOS,
  BASE,
  allRules,
  at,
  cascade,
  envOf,
  evalColour,
  htmlEl,
  type Combo,
  type Decl,
  type State,
} from '../helpers/css-cascade';

const STATES: ReadonlyArray<readonly [string, State]> = [
  ['Frosted chrome off', BASE],
  ['chrome subtle', at('subtle', 'off')],
  ['chrome medium', at('medium', 'off')],
  ['chrome strong', at('strong', 'off')],
];

const channel = (v: number): string => (v * 255).toFixed(3);

/** The `<html>` computed value of every palette token, as the DOM adapter would read it. */
function rootTokens(combo: Combo, state: State, inline?: readonly Decl[]): ThemeTokens {
  const decls = cascade(allRules(), [htmlEl(combo, state, inline)], envOf(combo, state));
  const entries = Object.entries(THEME_TOKEN_NAMES).map(([field, name]) => {
    const { c, a } = evalColour(`var(${name})`, { decls });
    return [field, `rgba(${c.map(channel).join(', ')}, ${a})`];
  });
  return Object.fromEntries(entries) as ThemeTokens;
}

/**
 * Known pre-existing debt, out of scope for the settings/themes change (styles.css is frozen, D13):
 * Rosé Pine light repeats seed colours (--icon-md = --icon-code, --hljs-function = --hljs-number,
 * close to --danger), so --hljs-number gets no usable categorical colour. Logged as a follow-up.
 * `it.fails` turns red once it is fixed, so the exemption cannot outlive the bug.
 */
const KNOWN_BROKEN: ReadonlySet<string> = new Set(['rose-pine/light', 'rose-pine/system-light']);

describe.each(ALL_COMBOS)('$label Mermaid palette', (combo) => {
  const test = KNOWN_BROKEN.has(combo.label) ? it.fails : it;
  test.each(STATES)('%s: mermaidThemeVariables derives a palette', (_, state) => {
    const tokens = rootTokens(combo, state);
    expect(() => mermaidThemeVariables(tokens, combo.resolved)).not.toThrow();
  });
});

const NON_DEFAULT_CASES = ALL_COMBOS.filter((c) => !c.theme.startsWith('system')).flatMap((combo) =>
  (ACCENT_IDS[combo.palette] as readonly AccentId[])
    .filter((accent) => accent !== DEFAULT_ACCENT[combo.palette][combo.resolved])
    .map((accent) => [`${combo.label} ${accent}`, combo, accent] as const),
);

describe('Mermaid palette under every non-default accent', () => {
  it.each(NON_DEFAULT_CASES)('%s: mermaidThemeVariables derives a palette', (label, combo, accent) => {
    const overrides = accentOverrides(combo.palette, combo.resolved, accent);
    const tokens = rootTokens(combo, BASE, Object.entries(overrides ?? {}));
    const check = () => expect(() => mermaidThemeVariables(tokens, combo.resolved), label).not.toThrow();
    if (KNOWN_BROKEN.has(combo.label)) expect(check).toThrow();
    else check();
  });
});
