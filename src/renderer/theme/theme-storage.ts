/**
 * Theme preference storage: mode, family and each family's explicit accent pick, in renderer localStorage
 * (per machine, shared by every window, readable before first paint). Every read parses against the
 * registry whitelists, so an unknown, foreign or unreadable value resolves to its default: mode `dark`,
 * family `default` (metaIDE), accent `null` ("never picked"). Only `writeAccent` stores an accent, so
 * viewing the picker, switching family or changing mode never turns "never picked" into a pick (AC24).
 * The `store` parameter is the storage seam; it defaults to the global `localStorage`.
 */
import { THEME_STORAGE_KEYS, accentStorageKey, isAccentFor, isThemeFamily, type AccentId, type ThemeFamily } from './theme-contract';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ThemeStore = Pick<Storage, 'getItem' | 'setItem'>;

let warned = false;

function warnOnce(what: string, err: unknown): void {
  if (warned) return;
  warned = true;
  console.warn(`[metaide] theme storage ${what} failed; using defaults`, err);
}

function browserStore(): ThemeStore {
  return globalThis.localStorage;
}

function read(key: string, store: ThemeStore): string | null {
  try {
    return store.getItem(key);
  } catch (err) {
    warnOnce('read', err);
    return null;
  }
}

export function readMode(store: ThemeStore = browserStore()): ThemeMode {
  const value = read(THEME_STORAGE_KEYS.mode, store);
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'dark';
}

export function readFamily(store: ThemeStore = browserStore()): ThemeFamily {
  const value = read(THEME_STORAGE_KEYS.family, store);
  return isThemeFamily(value) ? value : 'default';
}

/** The family's explicit accent pick, or `null` when it was never picked or the stored value is not one of its accents. */
export function readAccent<F extends ThemeFamily>(family: F, store: ThemeStore = browserStore()): AccentId<F> | null {
  const value = read(accentStorageKey(family), store);
  return isAccentFor(family, value) ? value : null;
}

/** Stores an explicit pick for `family`; returns false (and writes nothing) for a foreign id or a failed write. */
export function writeAccent(family: ThemeFamily, accent: string, store: ThemeStore = browserStore()): boolean {
  if (!isAccentFor(family, accent)) return false;
  try {
    store.setItem(accentStorageKey(family), accent);
    return true;
  } catch (err) {
    warnOnce('write', err);
    return false;
  }
}
