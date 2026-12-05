/**
 * The theme registry against the stylesheets (plan settings-tabs-themes §2.1, A2-6; spec AC9, AC11, AC17,
 * AC23). CSS cannot import the registry, so this test proves the CSS side: every family has its base and
 * frosted blocks for dark, light and system-light at every chrome level, its CSS default accent and ink equal
 * the accent table's default for each mode (pinning today's six accents), and the table itself is complete,
 * well-formed hex and sized 6 to 8 accents per family.
 */
import { describe, expect, it } from 'vitest';
import { FROST_ATTR } from '@renderer/frosted-chrome-contract';
import { ACCENT_IDS, DEFAULT_ACCENT, THEME_FAMILY_IDS, type ThemeFamily } from '@renderer/theme/theme-contract';
import { ACCENT_TABLE, FAMILY_SWATCHES, accentValues } from '@renderer/theme/accent-table';
import { ALL_COMBOS, BASE, allRules, at, evalColour, token, tree } from './helpers/css-cascade';

const RULES = allRules();
const GATE = `:root[${FROST_ATTR.platform}]`;
const LIGHT_QUERY = '(prefers-color-scheme: light)';

/** Selector of a family's block for one theme and layer; metaIDE's are the bare palette-less blocks. */
function blockSelectors(family: ThemeFamily, theme: 'dark' | 'light' | 'system', level: 'base' | 'subtle' | 'medium' | 'strong'): string {
  const pal = family === 'default' ? '' : `[data-palette="${family}"]`;
  const root = level === 'base' ? ':root' : GATE;
  const cf = level === 'base' || level === 'subtle' ? '' : `[${FROST_ATTR.chromeFrost}="${level}"]`;
  if (theme === 'light') return `${root}${pal}[data-theme="light"]${cf}`;
  if (theme === 'system') return `${root}${pal}${cf}:not([data-theme])`;
  return family === 'default' ? `${root}${cf}, ${root}[data-theme="dark"]${cf}` : `${root}${pal}${cf}`;
}

const hasBlock = (selector: string, system: boolean): boolean =>
  RULES.some(
    (r) => r.selectors.join(', ') === selector && (system ? r.media.join() === LIGHT_QUERY : r.media.length === 0) && r.decls.length > 0,
  );

const LAYERS = ['base', 'subtle', 'medium', 'strong'] as const;

describe.each(THEME_FAMILY_IDS)('%s blocks (AC11, AC13)', (family) => {
  it.each(LAYERS.flatMap((l) => (['dark', 'light', 'system'] as const).map((t) => [l, t] as const)))('has its %s block for %s', (level, theme) => {
    expect(hasBlock(blockSelectors(family, theme, level), theme === 'system'), blockSelectors(family, theme, level)).toBe(true);
  });
});

describe('CSS default accent equals the table (AC23, AC11)', () => {
  it.each(ALL_COMBOS)('$label: --accent and --accent-text are the table default for the mode', (c) => {
    const v = accentValues(c.palette, DEFAULT_ACCENT[c.palette][c.resolved] as never, c.resolved);
    const root = tree(c, BASE, 'chrome');
    expect(token(root, '--accent'), `${c.label} --accent`).toEqual(evalColour(v.accent, root.scope));
    expect(token(root, '--accent-text'), `${c.label} --accent-text`).toEqual(evalColour(v.ink, root.scope));
  });

  it.each(ALL_COMBOS)('$label: frosted chrome never redeclares the accent at any level', (c) => {
    const base = token(tree(c, BASE, 'chrome'), '--accent');
    for (const level of ['subtle', 'medium', 'strong'] as const) expect(token(tree(c, at(level, 'subtle'), 'chrome'), '--accent'), level).toEqual(base);
  });

  it("pins today's six rendered accents and the two existing inks", () => {
    const pinned = [
      ['default', 'dark', '#3b82f6', '#fff'],
      ['default', 'light', '#2563eb', '#fff'],
      ['catppuccin', 'dark', '#89b4fa', '#1e1e2e'],
      ['catppuccin', 'light', '#1e66f5', '#eff1f5'],
      ['rose-pine', 'dark', '#c4a7e7', '#191724'],
      ['rose-pine', 'light', '#286983', '#faf4ed'],
    ] as const;
    for (const [f, m, accent, ink] of pinned) {
      const v = accentValues(f, DEFAULT_ACCENT[f][m] as never, m);
      expect([v.accent, v.ink], `${f} ${m}`).toEqual([accent, ink]);
    }
  });
});

describe('accent table (AC17, AC9)', () => {
  it.each(THEME_FAMILY_IDS)('%s offers 6 to 8 accents and its defaults are among them', (family) => {
    const ids = ACCENT_IDS[family] as readonly string[];
    expect(ids.length).toBeGreaterThanOrEqual(6);
    expect(ids.length).toBeLessThanOrEqual(8);
    expect(ids).toContain(DEFAULT_ACCENT[family].dark);
    expect(ids).toContain(DEFAULT_ACCENT[family].light);
    expect(Object.keys(ACCENT_TABLE[family]).sort()).toEqual([...ids].sort());
  });

  it.each(THEME_FAMILY_IDS)('%s holds only six-digit or three-digit hex in every slot (only table hex reaches the CSS sink)', (family) => {
    for (const [id, modes] of Object.entries(ACCENT_TABLE[family]))
      for (const [mode, values] of Object.entries(modes))
        for (const [slot, value] of Object.entries(values)) expect(value, `${family} ${id} ${mode} ${slot}`).toMatch(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/);
  });

  it('Rosé Pine defaults differ by mode: Iris dark, Pine light, and the light card accent is the painted #286983 (AC9, D11)', () => {
    expect(DEFAULT_ACCENT['rose-pine']).toEqual({ dark: 'iris', light: 'pine' });
    expect(accentValues('rose-pine', 'pine', 'light').accent).toBe('#286983');
  });

  it.each(ALL_COMBOS.filter((c) => c.theme === 'dark' || c.theme === 'light'))('$label: the card swatch holds base, green and highlight as hex', (c) => {
    const swatch = FAMILY_SWATCHES[c.palette][c.resolved];
    expect(swatch).toHaveLength(3);
    for (const hex of swatch) expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  });
});
