/**
 * accentOverrides: the inline `<html>` custom properties for a chosen accent (plan settings-tabs-themes §2.2,
 * A2-4; spec AC18, AC23 to AC25). It returns null whenever the resolved accent is the family default for the
 * mode, so today's CSS paints untouched, and otherwise the exact override map built only from table values.
 */
import { describe, expect, it } from 'vitest';
import { ACCENT_IDS, DEFAULT_ACCENT, THEME_FAMILY_IDS, type AccentId, type ThemeFamily } from '@renderer/theme/theme-contract';
import { ACCENT_TABLE } from '@renderer/theme/accent-table';
import { ACCENT_OVERRIDE_VARS, accentOverrides, resolveAccent } from '@renderer/theme/accent-style';

const MODES = ['dark', 'light'] as const;
const values = (f: ThemeFamily, a: string, m: 'dark' | 'light') =>
  (ACCENT_TABLE[f] as Record<string, Record<'dark' | 'light', { accent: string; ink: string; lift: string }>>)[a]?.[m];

describe('resolveAccent', () => {
  it.each(THEME_FAMILY_IDS.flatMap((f) => MODES.map((m) => [f, m] as const)))('%s %s never picked resolves to the mode default', (f, m) => {
    expect(resolveAccent(f, m, null)).toBe(DEFAULT_ACCENT[f][m]);
  });

  it('Rosé Pine never picked is Iris in dark and Pine in light (AC24)', () => {
    expect(resolveAccent('rose-pine', 'dark', null)).toBe('iris');
    expect(resolveAccent('rose-pine', 'light', null)).toBe('pine');
  });

  it('an explicit pick applies in both modes (AC25)', () => {
    expect(resolveAccent('rose-pine', 'dark', 'iris')).toBe('iris');
    expect(resolveAccent('rose-pine', 'light', 'iris')).toBe('iris');
  });

  it('a stored id foreign to the family resolves to the default (AC21)', () => {
    expect(resolveAccent('nord', 'dark', 'iris' as AccentId)).toBe('frost');
  });
});

describe('accentOverrides (AC23: null for the default)', () => {
  it.each(THEME_FAMILY_IDS.flatMap((f) => MODES.map((m) => [f, m] as const)))('%s %s: never picked paints the CSS default', (f, m) => {
    expect(accentOverrides(f, m, null)).toBeNull();
  });

  it.each(THEME_FAMILY_IDS.flatMap((f) => MODES.map((m) => [f, m] as const)))('%s %s: an explicit pick of the mode default paints the CSS default', (f, m) => {
    expect(accentOverrides(f, m, DEFAULT_ACCENT[f][m])).toBeNull();
  });

  it('Rosé Pine: stored Iris in dark is null, in light overrides; stored Pine in dark overrides (AC25)', () => {
    expect(accentOverrides('rose-pine', 'dark', 'iris')).toBeNull();
    expect(accentOverrides('rose-pine', 'light', 'iris')?.['--accent']).toBe(values('rose-pine', 'iris', 'light')?.accent);
    expect(accentOverrides('rose-pine', 'dark', 'pine')?.['--accent']).toBe(values('rose-pine', 'pine', 'dark')?.accent);
    expect(accentOverrides('rose-pine', 'light', 'pine')).toBeNull();
  });

  it('a foreign or junk stored id paints the CSS default (AC21)', () => {
    expect(accentOverrides('nord', 'light', 'red; background:url(x)' as AccentId)).toBeNull();
    expect(accentOverrides('catppuccin', 'dark', 'frost' as AccentId)).toBeNull();
  });
});

describe('accentOverrides (AC18: the override map)', () => {
  it('returns exactly the override variables for Nord Aurora Orange in dark', () => {
    const v = values('nord', 'aurora-orange', 'dark');
    expect(accentOverrides('nord', 'dark', 'aurora-orange')).toEqual({
      '--accent': v?.accent,
      '--accent-text': v?.ink,
      '--accent-lift': v?.lift,
      '--accent-soft-text': 'var(--accent-lift)',
      '--badge-accent-text': 'var(--accent-lift)',
      '--chrome-chip-text': 'var(--accent-lift)',
      '--chrome-accent-label': 'var(--accent-lift)',
      '--chrome-focus-ring': 'var(--accent-lift)',
      '--chrome-accent-mark': 'var(--accent-lift)',
      '--terminal-accent-mark': 'var(--accent-lift)',
    });
  });

  it('names its variables in ACCENT_OVERRIDE_VARS, so the hook can clear each one', () => {
    expect(Object.keys(accentOverrides('tokyonight', 'light', 'orange') ?? {}).sort()).toEqual([...ACCENT_OVERRIDE_VARS].sort());
  });

  const NON_DEFAULT = THEME_FAMILY_IDS.flatMap((f) =>
    MODES.flatMap((m) => (ACCENT_IDS[f] as readonly string[]).filter((a) => a !== DEFAULT_ACCENT[f][m]).map((a) => [f, m, a] as const)),
  );

  it.each(NON_DEFAULT)('%s %s %s: literal values are only the table hex for that accent and mode', (f, m, a) => {
    const map = accentOverrides(f, m, a as AccentId);
    const v = values(f, a, m);
    expect(map).not.toBeNull();
    const literals = Object.values(map ?? {}).filter((x) => !x.includes('var('));
    expect(literals.sort()).toEqual([v?.accent, v?.ink, v?.lift].sort());
    for (const x of literals) expect(x).toMatch(/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i);
  });
});
