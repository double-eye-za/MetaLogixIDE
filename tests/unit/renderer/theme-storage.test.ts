/**
 * theme-storage: the localStorage adapter for mode, family and the per-family accent pick (plan
 * settings-tabs-themes A2-2; spec AC19, AC21, AC24 to AC26). Reads parse against the registry whitelists,
 * so anything unknown, foreign, injection-shaped or unreadable resolves to its default, and only an explicit
 * write stores an accent ("never picked" stays absent).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEME_FAMILY_IDS, accentStorageKey } from '@renderer/theme/theme-contract';
import { readAccent, readFamily, readMode, writeAccent, type ThemeStore } from '@renderer/theme/theme-storage';

function memory(seed: Record<string, string> = {}): ThemeStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

function throwing(): ThemeStore {
  return {
    getItem: () => {
      throw new DOMException('denied', 'SecurityError');
    },
    setItem: () => {
      throw new DOMException('quota', 'QuotaExceededError');
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe('readMode (AC26)', () => {
  it.each(['dark', 'light', 'system'] as const)('keeps a stored %s', (mode) => {
    expect(readMode(memory({ 'metaide.theme.v2': mode }))).toBe(mode);
  });

  it.each([null, '', 'DARK', 'sepia', 'dark; x'])('falls back to dark for %j', (raw) => {
    expect(readMode(memory(raw === null ? {} : { 'metaide.theme.v2': raw }))).toBe('dark');
  });
});

describe('readFamily (AC26)', () => {
  it.each(THEME_FAMILY_IDS)('keeps a stored %s', (family) => {
    expect(readFamily(memory({ 'metaide.theme.palette': family }))).toBe(family);
  });

  it.each([null, '', 'solarized', 'Nord', 'nord "', '__proto__'])('falls back to default (metaIDE) for %j', (raw) => {
    expect(readFamily(memory(raw === null ? {} : { 'metaide.theme.palette': raw }))).toBe('default');
  });
});

describe('readAccent (AC19, AC21, AC24)', () => {
  it('is null when the family key is absent (never picked)', () => {
    expect(readAccent('rose-pine', memory())).toBeNull();
  });

  it('returns an explicit pick that belongs to the family', () => {
    expect(readAccent('nord', memory({ [accentStorageKey('nord')]: 'aurora-orange' }))).toBe('aurora-orange');
  });

  it('reads each family from its own key', () => {
    const store = memory({ [accentStorageKey('nord')]: 'frost-deep', [accentStorageKey('tokyonight')]: 'magenta' });
    expect(readAccent('nord', store)).toBe('frost-deep');
    expect(readAccent('tokyonight', store)).toBe('magenta');
    expect(readAccent('catppuccin', store)).toBeNull();
  });

  it.each([
    ['unknown id', 'chartreuse'],
    ['empty string', ''],
    ['id from another family', 'aurora-orange'],
    ['CSS-injection-shaped value', 'red; background:url(x)'],
    ['case variant', 'Pine'],
    ['prototype key', '__proto__'],
  ])('treats a stored %s as never picked', (_, raw) => {
    expect(readAccent('rose-pine', memory({ [accentStorageKey('rose-pine')]: raw }))).toBeNull();
  });
});

describe('unreadable storage', () => {
  it('resolves every read to its default and logs the failure once, not per read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = throwing();
    expect(readMode(store)).toBe('dark');
    expect(readFamily(store)).toBe('default');
    expect(readAccent('nord', store)).toBeNull();
    expect(readAccent('nord', store)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/theme/i);
  });
});

describe('writeAccent (AC19, AC25)', () => {
  it('stores an accent of the family under that family key only', () => {
    const store = memory();
    expect(writeAccent('rose-pine', 'iris', store)).toBe(true);
    expect([...store.data]).toEqual([[accentStorageKey('rose-pine'), 'iris']]);
    expect(readAccent('rose-pine', store)).toBe('iris');
  });

  it('refuses an id that is not one of the family accents and writes nothing', () => {
    const store = memory();
    expect(writeAccent('nord', 'iris', store)).toBe(false);
    expect(store.data.size).toBe(0);
  });

  it('reports a failed write instead of pretending it stored', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(writeAccent('nord', 'frost', throwing())).toBe(false);
  });
});
