// @vitest-environment jsdom
/**
 * useTheme accent state (plan settings-tabs-themes A2-3, A2-4; spec AC12, AC18, AC19, AC21 to AC25): the
 * per-family pick in storage, "never picked" left unwritten, the inline overrides and `data-accent` on
 * `<html>`, live System-mode flips and cross-window sync through the `storage` event.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accentStorageKey } from '@renderer/theme/theme-contract';
import { ACCENT_TABLE } from '@renderer/theme/accent-table';
import { ACCENT_OVERRIDE_VARS } from '@renderer/theme/accent-style';

vi.mock('@renderer/api', () => ({ api: { invoke: vi.fn(async () => undefined), on: vi.fn(() => () => undefined) } }));

import { useTheme } from '@renderer/hooks/useTheme';

const html = (): HTMLElement => document.documentElement;
const inline = (name: string): string => html().style.getPropertyValue(name);

/** In-memory Storage: Node's own `localStorage` global shadows jsdom's, so the test installs its own. */
class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  clear(): void {
    this.data.clear();
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }
}

let localStorage = new MemoryStorage();
let systemDark = true;
const media = new EventTarget();

function flipSystem(dark: boolean): void {
  systemDark = dark;
  act(() => {
    media.dispatchEvent(Object.assign(new Event('change'), { matches: dark }));
  });
}

beforeEach(() => {
  localStorage = new MemoryStorage();
  vi.stubGlobal('localStorage', localStorage);
  html().removeAttribute('style');
  for (const a of ['data-theme', 'data-palette', 'data-accent']) html().removeAttribute(a);
  systemDark = true;
  vi.stubGlobal('matchMedia', () => Object.assign(media, { get matches() { return systemDark; } }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function seed(entries: Record<string, string>): void {
  for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
}

const accentWrites = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.filter(([k]) => String(k).startsWith('metaide.theme.accent.'));

describe('never picked (AC23, AC24)', () => {
  it('paints the CSS default with no inline accent and marks the default in data-accent', () => {
    seed({ 'metaide.theme.palette': 'catppuccin', 'metaide.theme.v2': 'light' });
    const { result } = renderHook(() => useTheme());
    expect(result.current.accent).toBe('blue');
    expect(html().getAttribute('data-accent')).toBe('blue');
    for (const name of ACCENT_OVERRIDE_VARS) expect(inline(name), name).toBe('');
  });

  it('Rosé Pine under System shows Pine in light and Iris in dark, flipping live, and writes nothing', () => {
    seed({ 'metaide.theme.palette': 'rose-pine', 'metaide.theme.v2': 'system' });
    systemDark = false;
    const setItem = vi.spyOn(localStorage, 'setItem');
    const { result } = renderHook(() => useTheme());
    expect(result.current.accent).toBe('pine');
    expect(html().getAttribute('data-accent')).toBe('pine');
    flipSystem(true);
    expect(result.current.accent).toBe('iris');
    expect(html().getAttribute('data-accent')).toBe('iris');
    expect(inline('--accent')).toBe('');
    act(() => result.current.setMode('light'));
    act(() => result.current.setPalette('nord'));
    act(() => result.current.setPalette('rose-pine'));
    expect(accentWrites(setItem)).toEqual([]);
    expect(localStorage.getItem(accentStorageKey('rose-pine'))).toBeNull();
  });
});

describe('explicit pick (AC18, AC19, AC25)', () => {
  it('stores the pick for the active family and applies its overrides live', () => {
    seed({ 'metaide.theme.palette': 'nord', 'metaide.theme.v2': 'dark' });
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setAccent('aurora-orange'));
    expect(localStorage.getItem(accentStorageKey('nord'))).toBe('aurora-orange');
    expect(result.current.accent).toBe('aurora-orange');
    expect(html().getAttribute('data-accent')).toBe('aurora-orange');
    expect(inline('--accent')).toBe(ACCENT_TABLE.nord['aurora-orange'].dark.accent);
    expect(inline('--accent-text')).toBe(ACCENT_TABLE.nord['aurora-orange'].dark.ink);
    expect(inline('--chrome-chip-text')).toBe('var(--accent-lift)');
  });

  it('Rosé Pine Iris picked in dark survives a reload and applies its light value in light mode', () => {
    seed({ 'metaide.theme.palette': 'rose-pine', 'metaide.theme.v2': 'dark' });
    const first = renderHook(() => useTheme());
    act(() => first.result.current.setAccent('iris'));
    expect(inline('--accent')).toBe('');
    first.unmount();
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setMode('light'));
    expect(result.current.accent).toBe('iris');
    expect(inline('--accent')).toBe(ACCENT_TABLE['rose-pine'].iris.light.accent);
    expect(html().getAttribute('data-accent')).toBe('iris');
  });

  it('switching family shows that family memory or its default, and back restores the pick', () => {
    seed({ 'metaide.theme.palette': 'nord', 'metaide.theme.v2': 'dark' });
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setAccent('aurora-orange'));
    act(() => result.current.setPalette('tokyonight'));
    expect(result.current.accent).toBe('blue');
    for (const name of ACCENT_OVERRIDE_VARS) expect(inline(name), name).toBe('');
    act(() => result.current.setPalette('nord'));
    expect(result.current.accent).toBe('aurora-orange');
    expect(inline('--accent')).toBe(ACCENT_TABLE.nord['aurora-orange'].dark.accent);
  });

  it('picking the mode default again clears every inline override', () => {
    seed({ 'metaide.theme.palette': 'default', 'metaide.theme.v2': 'light' });
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setAccent('green'));
    expect(inline('--accent')).toBe(ACCENT_TABLE.default.green.light.accent);
    act(() => result.current.setAccent('blue'));
    for (const name of ACCENT_OVERRIDE_VARS) expect(inline(name), name).toBe('');
    expect(localStorage.getItem(accentStorageKey('default'))).toBe('blue');
  });

  it('ignores an accent that is not one of the active family accents', () => {
    seed({ 'metaide.theme.palette': 'nord', 'metaide.theme.v2': 'dark' });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setAccent('iris'));
    expect(localStorage.getItem(accentStorageKey('nord'))).toBeNull();
    expect(result.current.accent).toBe('frost');
  });
});

describe('unknown stored accent (AC21)', () => {
  it.each(['chartreuse', '', 'red; background:url(x)', 'iris'])('a stored %j on Nord paints the default with no inline value', (raw) => {
    seed({ 'metaide.theme.palette': 'nord', 'metaide.theme.v2': 'light', [accentStorageKey('nord')]: raw });
    const { result } = renderHook(() => useTheme());
    expect(result.current.accent).toBe('frost');
    expect(inline('--accent')).toBe('');
    expect(html().getAttribute('data-accent')).toBe('frost');
  });
});

describe('cross-window sync (AC19)', () => {
  it('follows a pick another window stored, announced by the storage event', () => {
    seed({ 'metaide.theme.palette': 'tokyonight', 'metaide.theme.v2': 'dark' });
    const { result } = renderHook(() => useTheme());
    act(() => {
      localStorage.setItem(accentStorageKey('tokyonight'), 'magenta');
      window.dispatchEvent(new StorageEvent('storage', { key: accentStorageKey('tokyonight') }));
    });
    expect(result.current.accent).toBe('magenta');
    expect(inline('--accent')).toBe(ACCENT_TABLE.tokyonight.magenta.dark.accent);
  });

  it('a pick in one hook instance reaches another through the theme-changed event', () => {
    seed({ 'metaide.theme.palette': 'catppuccin', 'metaide.theme.v2': 'dark' });
    const a = renderHook(() => useTheme());
    const b = renderHook(() => useTheme());
    act(() => a.result.current.setAccent('mauve'));
    expect(b.result.current.accent).toBe('mauve');
  });
});
