import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { api } from '@renderer/api';
import { ACCENT_OVERRIDE_VARS, accentOverrides, resolveAccent, type AccentOverrides } from '@renderer/theme/accent-style';
import { THEME_STORAGE_KEYS, type AccentId, type EffectiveMode, type ThemeFamily } from '@renderer/theme/theme-contract';
import { readAccent, readFamily, readMode, writeAccent, type ThemeMode } from '@renderer/theme/theme-storage';

export type { ThemeMode };
export type ThemePalette = ThemeFamily;

const STORAGE_KEY = THEME_STORAGE_KEYS.mode;
const PALETTE_KEY = THEME_STORAGE_KEYS.family;
const CHANGE_EVENT = 'metaide:theme-changed';

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

function announce(): void {
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function savePreference(key: string, value: string): void {
  localStorage.setItem(key, value);
  announce();
}

/** Sets or clears every accent override on `el`, then marks the resolved accent for observers (Mermaid). */
function applyAccent(el: HTMLElement, overrides: AccentOverrides | null, resolved: AccentId): void {
  for (const name of ACCENT_OVERRIDE_VARS) {
    if (overrides) el.style.setProperty(name, overrides[name]);
    else el.style.removeProperty(name);
  }
  if (el.getAttribute('data-accent') !== resolved) el.setAttribute('data-accent', resolved);
}

/** The family's resolved accent, its stored pick and a setter that writes only an explicit pick (AC19, AC24, AC25). */
function useAccent(palette: ThemeFamily, effective: EffectiveMode) {
  const stored = useSyncExternalStore(subscribe, () => readAccent(palette));
  const accent: AccentId = resolveAccent(palette, effective, stored);

  useLayoutEffect(() => {
    applyAccent(document.documentElement, accentOverrides(palette, effective, stored), accent);
  }, [palette, effective, stored, accent]);

  const setAccent = useCallback(
    (next: AccentId) => {
      if (writeAccent(palette, next)) announce();
      else console.warn(`[metaide] accent ${next} not stored for ${palette}`);
    },
    [palette],
  );
  return { accent, setAccent };
}

function useSystemDark(): boolean {
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent): void => setSystemDark(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return systemDark;
}

/**
 * Persistent family, mode and per-family accent preferences shared by controls and renderer windows. Family
 * and mode land on `<html>` as `data-palette` / `data-theme`; a non-default accent lands as inline custom
 * properties plus `data-accent`. Native chrome follows the appearance mode.
 */
export function useTheme(): {
  mode: ThemeMode;
  palette: ThemePalette;
  effective: 'light' | 'dark';
  setMode: (mode: ThemeMode) => void;
  setPalette: (palette: ThemePalette) => void;
  accent: AccentId;
  setAccent: (accent: AccentId) => void;
  cycle: () => void;
} {
  const mode = useSyncExternalStore(subscribe, () => readMode());
  const palette = useSyncExternalStore(subscribe, () => readFamily());
  const systemDark = useSystemDark();

  useLayoutEffect(() => {
    const el = document.documentElement;
    if (mode === 'system') el.removeAttribute('data-theme');
    else if (el.getAttribute('data-theme') !== mode) el.setAttribute('data-theme', mode);
    if (el.getAttribute('data-palette') !== palette) el.setAttribute('data-palette', palette);
  }, [mode, palette]);

  useEffect(() => {
    void api.invoke('app:set-native-theme', { source: mode });
  }, [mode]);

  const effective = mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
  const { accent, setAccent } = useAccent(palette, effective);
  const setMode = useCallback((next: ThemeMode) => savePreference(STORAGE_KEY, next), []);
  const setPalette = useCallback((next: ThemePalette) => savePreference(PALETTE_KEY, next), []);
  const cycle = useCallback(() => {
    const current = readMode();
    const dark = current === 'system' ? systemDark : current === 'dark';
    savePreference(STORAGE_KEY, dark ? 'light' : 'dark');
  }, [systemDark]);

  return { mode, palette, effective, setMode, setPalette, accent, setAccent, cycle };
}
