/**
 * Theme families Nord and Tokyo Night, live (spec docs/specs/2026-12-03-1710-settings-tabs-themes.md:
 * AC9, AC10, AC11, AC12, AC14; plan E3-2).
 *
 * Expected colours are pinned from plan §7 (official Nord and Tokyo Night values, and the derived
 * Nord light terminal set, D14) and from the shared contracts (accent-table.ts, theme-contract.ts),
 * never read back from the app's own tokens, so a wrong or missing CSS block turns a test red.
 *
 * Terminal colours are read two ways:
 *  - the xterm `Terminal.options.theme` found through the React fiber (the same technique as
 *    helpers/terminal-probe.ts), compared by identity with the first read, so "no reopen" is proven;
 *  - for Ghostty, which keeps its palette inside the WASM engine, painted pixels: ANSI background
 *    cells are printed once, then the screenshot is scanned for the expected palette colours after
 *    each theme change. The printed cells are never reprinted, so only a live palette update
 *    can recolour them.
 */

import { expect, test, type Locator, type Page } from '@playwright/test';
import { ACCENT_TABLE } from '../../src/renderer/theme/accent-table';
import {
  DEFAULT_ACCENT,
  FAMILY_LABELS,
  THEME_FAMILY_IDS,
  type EffectiveMode,
  type ThemeFamily,
} from '../../src/renderer/theme/theme-contract';
import { SETTINGS_TAB_TESTIDS } from '../../src/renderer/components/settings/settings-tabs-contract';
import { closeApp } from './helpers/claude-harness';
import { launch, newShellTab, openProject, type Launched } from './helpers/focus';
import { allSvgColours, launchPaletteIde, openSettled, RENDERED, resolveColour, toHex, tokenColour, type PaletteIde } from './helpers/mermaid-palette';
import { openSettingsTab, settingsDialog } from './helpers/settings-nav';
import { openSplit } from './helpers/split';

type Mode = 'dark' | 'light' | 'system';
const NEW_FAMILIES = ['nord', 'tokyonight'] as const;
type NewFamily = (typeof NEW_FAMILIES)[number];

/* ───────────────────────── pinned expectations (plan §7) ───────────────────────── */

interface Ansi {
  normal: readonly [string, string, string, string, string, string, string, string];
  bright: readonly [string, string, string, string, string, string, string, string];
}
interface TermSet {
  fg: string;
  ansi: Ansi;
}
const ANSI_KEYS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const;

const TERMINALS: Record<NewFamily, Record<EffectiveMode, TermSet>> = {
  nord: {
    dark: {
      fg: '#d8dee9',
      ansi: {
        normal: ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0'],
        bright: ['#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4'],
      },
    },
    // D14: derived Nord set, not official.
    light: {
      fg: '#2e3440',
      ansi: {
        normal: ['#3b4252', '#bf616a', '#7c906a', '#9b865c', '#708ca8', '#a07e9a', '#66909c', '#4c566a'],
        bright: ['#4c566a', '#bf616a', '#7c906a', '#9b865c', '#5e81ac', '#a07e9a', '#6d8f8e', '#2e3440'],
      },
    },
  },
  tokyonight: {
    dark: {
      fg: '#c0caf5',
      ansi: {
        normal: ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6'],
        bright: ['#414868', '#ff899d', '#9fe044', '#faba4a', '#8db0ff', '#c7a9ff', '#a4daff', '#c0caf5'],
      },
    },
    light: {
      // Day's official fg is #3760bf; the family CSS lifts the terminal foreground to #2d4f9d for contrast (tokyonight.css header, D12).
      fg: '#2d4f9d',
      ansi: {
        normal: ['#b4b5b9', '#f52a65', '#587539', '#8c6c3e', '#2e7de9', '#9854f1', '#007197', '#6172b0'],
        bright: ['#a1a6c5', '#ff4774', '#5c8524', '#a27629', '#358aff', '#a463ff', '#007ea8', '#3760bf'],
      },
    },
  },
};

/** Opaque chrome background of each new family per mode (plan §7 base roles). */
const BG: Record<NewFamily, Record<EffectiveMode, string>> = {
  nord: { dark: '#2e3440', light: '#eceff4' },
  tokyonight: { dark: '#1a1b26', light: '#e1e2e7' },
};

function defaultAccent(family: ThemeFamily, mode: EffectiveMode): string {
  const table = ACCENT_TABLE[family] as Record<string, Record<EffectiveMode, { accent: string }>>;
  const id: string = DEFAULT_ACCENT[family][mode];
  const entry = table[id];
  if (!entry) throw new Error(`no accent ${id} for ${family}`);
  return entry[mode].accent.toLowerCase();
}

/* ───────────────────────────── page helpers ───────────────────────────── */

async function closeSettings(win: Page): Promise<void> {
  if (await win.getByTestId('settings-modal').isVisible()) await win.getByTestId('settings-done').click();
  await expect(win.getByTestId('settings-modal')).toBeHidden();
}

async function chooseFamily(win: Page, family: ThemeFamily): Promise<void> {
  const dialog = await openSettingsTab(win, 'Appearance');
  await dialog.getByTestId(SETTINGS_TAB_TESTIDS.themeCard(family)).click();
  await expect(win.locator('html')).toHaveAttribute('data-palette', family);
  await closeSettings(win);
}

async function chooseMode(win: Page, mode: Mode): Promise<void> {
  await openSettingsTab(win, 'Appearance');
  const name = mode === 'system' ? /^System/ : mode === 'dark' ? /^Dark$/ : /^Light$/;
  await settingsDialog(win).getByRole('radio', { name }).click();
  if (mode === 'system') await expect(win.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  else await expect(win.locator('html')).toHaveAttribute('data-theme', mode);
  await closeSettings(win);
}

/** `--bg` / `--accent` as the browser resolves them, as #rrggbb. */
async function tokenHex(win: Page, name: '--bg' | '--accent'): Promise<string> {
  const c = await tokenColour(win, name);
  return toHex(c);
}

async function hexOfCss(win: Page, css: string | undefined): Promise<string | null> {
  if (!css) return null;
  const c = await resolveColour(win, css);
  return c.a > 0 ? toHex(c) : null;
}

interface TermColours {
  fg: string | null;
  cursor: string | null;
  normal: (string | null)[];
  bright: (string | null)[];
  /** True when this is the very Terminal object the first read saw (no reopen / no remount). */
  sameInstance: boolean;
}

/**
 * Reads `options.theme` of every xterm Terminal under `scope` (hidden ones included: Ghostty's
 * xterm companion lives there). Terminal refs are found through the React fiber on `.xterm`.
 */
async function readTerminals(win: Page, scope: string, remember: boolean): Promise<TermColours[]> {
  const raw = await win.evaluate(
    ({ scope, remember }) => {
      type Theme = Record<string, string | undefined>;
      type Term = { options: { theme?: Theme }; buffer: { active: unknown }; getSelection: () => string };
      type Hook = { memoizedState: unknown; next: Hook | null };
      type Fiber = { tag: number; memoizedState: unknown; return: Fiber | null };
      const isTerm = (v: unknown): v is Term => {
        if (!v || typeof v !== 'object') return false;
        const c = v as Partial<Term>;
        return !!c.buffer?.active && typeof c.getSelection === 'function' && !!c.options;
      };
      const find = (node: HTMLElement): Term | null => {
        let el: HTMLElement | null = node;
        let fiber: Fiber | null = null;
        while (el && !fiber) {
          const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
          if (key) fiber = (el as unknown as Record<string, Fiber>)[key] ?? null;
          el = el.parentElement;
        }
        for (let cur = fiber; cur; cur = cur.return) {
          if (cur.tag !== 0) continue;
          for (let h = cur.memoizedState as Hook | null; h; h = h.next) {
            const ref = h.memoizedState as { current?: unknown } | null;
            if (ref && typeof ref === 'object' && 'current' in ref && isTerm(ref.current)) return ref.current;
          }
        }
        return null;
      };
      const g = window as unknown as { __tfFirst?: Term[] };
      const terms: Term[] = [];
      for (const node of document.querySelectorAll<HTMLElement>(`${scope} .xterm`)) {
        const t = find(node);
        if (t && !terms.includes(t)) terms.push(t);
      }
      if (remember || !g.__tfFirst) g.__tfFirst = terms;
      const first = g.__tfFirst;
      return terms.map((t) => ({
        theme: { ...(t.options.theme ?? {}) } as Theme,
        sameInstance: first.includes(t),
      }));
    },
    { scope, remember },
  );
  const out: TermColours[] = [];
  for (const { theme, sameInstance } of raw) {
    const normal: (string | null)[] = [];
    const bright: (string | null)[] = [];
    for (const k of ANSI_KEYS) {
      normal.push(await hexOfCss(win, theme[k]));
      bright.push(await hexOfCss(win, theme[`bright${k[0]?.toUpperCase()}${k.slice(1)}`]));
    }
    out.push({ fg: await hexOfCss(win, theme.foreground), cursor: await hexOfCss(win, theme.cursor), normal, bright, sameInstance });
  }
  return out;
}

function expectSet(term: TermColours, want: TermSet, label: string): void {
  expect(term.fg, `${label} foreground`).toBe(want.fg);
  expect(term.normal, `${label} ANSI 0-7`).toEqual([...want.ansi.normal]);
  expect(term.bright, `${label} ANSI 8-15`).toEqual([...want.ansi.bright]);
  expect(term.cursor, `${label} cursor is a concrete colour`).toMatch(/^#[0-9a-f]{6}$/);
}

/** Polls until every terminal under `scope` shows `want`, then returns the final reads. */
async function expectTerminalsShow(win: Page, scope: string, count: number, want: TermSet, label: string): Promise<TermColours[]> {
  await expect
    .poll(
      async () => {
        const terms = await readTerminals(win, scope, false);
        return terms.length === count && terms.every((t) => t.fg === want.fg && JSON.stringify(t.normal) === JSON.stringify(want.ansi.normal) && JSON.stringify(t.bright) === JSON.stringify(want.ansi.bright));
      },
      { message: `${label}: every open terminal recoloured live`, timeout: 10_000 },
    )
    .toBe(true);
  const terms = await readTerminals(win, scope, false);
  for (const t of terms) {
    expectSet(t, want, label);
    expect(t.sameInstance, `${label}: same terminal object, not reopened`).toBe(true);
  }
  return terms;
}

/* ─────────────────────────── 1. cards and chrome tokens ─────────────────────────── */

test.describe('theme families: chrome', () => {
  test.describe.configure({ mode: 'serial' });
  let h: Launched;

  test.beforeAll(async () => {
    h = await launch(['alpha']);
    await h.win.emulateMedia({ colorScheme: 'dark' });
  });
  test.afterAll(async () => {
    await closeApp(h.app);
    h.cleanup();
  });

  test('AC9 Appearance offers five family cards in order: metaIDE, Catppuccin, Rosé Pine, Nord, Tokyo Night', async () => {
    const win = h.win;
    const dialog = await openSettingsTab(win, 'Appearance');
    const cards = dialog.locator('[data-testid^="theme-card-"]');
    await expect(cards).toHaveCount(5);
    expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))).toEqual(
      THEME_FAMILY_IDS.map((id) => SETTINGS_TAB_TESTIDS.themeCard(id)),
    );
    expect(THEME_FAMILY_IDS.map((id) => FAMILY_LABELS[id])).toEqual(['metaIDE', 'Catppuccin', 'Rosé Pine', 'Nord', 'Tokyo Night']);
    for (const id of THEME_FAMILY_IDS) {
      await expect(dialog.getByTestId(SETTINGS_TAB_TESTIDS.themeCard(id))).toContainText(FAMILY_LABELS[id]);
    }
    // The old label is gone.
    await expect(dialog.getByRole('button', { name: 'Default', exact: true })).toHaveCount(0);
    // Exactly one card is pressed, and it follows the click.
    await dialog.getByTestId(SETTINGS_TAB_TESTIDS.themeCard('nord')).click();
    await expect(dialog.locator('[data-testid^="theme-card-"][aria-pressed="true"]')).toHaveCount(1);
    await expect(dialog.getByTestId(SETTINGS_TAB_TESTIDS.themeCard('nord'))).toHaveAttribute('aria-pressed', 'true');
    await expect(win.locator('html')).toHaveAttribute('data-palette', 'nord');
    await dialog.getByTestId(SETTINGS_TAB_TESTIDS.themeCard('default')).click();
    await expect(win.locator('html')).toHaveAttribute('data-palette', 'default');
    await closeSettings(win);
  });

  for (const family of NEW_FAMILIES) {
    test(`AC11/AC12 ${family}: dark and light set data-palette, --bg and the default --accent live`, async () => {
      const win = h.win;
      await chooseFamily(win, family);
      const seenBg: string[] = [];
      for (const mode of ['dark', 'light'] as const) {
        await chooseMode(win, mode);
        await expect(win.locator('html')).toHaveAttribute('data-palette', family);
        await expect.poll(() => tokenHex(win, '--bg')).toBe(BG[family][mode]);
        await expect.poll(() => tokenHex(win, '--accent')).toBe(defaultAccent(family, mode));
        seenBg.push(await tokenHex(win, '--bg'));
      }
      // Positive control: the two modes really differ.
      expect(seenBg[0]).not.toBe(seenBg[1]);
    });

    test(`AC12 ${family}: System follows the OS appearance, including a live flip`, async () => {
      const win = h.win;
      await chooseFamily(win, family);
      await win.emulateMedia({ colorScheme: 'dark' });
      await chooseMode(win, 'system');
      await expect.poll(() => tokenHex(win, '--bg')).toBe(BG[family].dark);
      await expect.poll(() => tokenHex(win, '--accent')).toBe(defaultAccent(family, 'dark'));
      await win.emulateMedia({ colorScheme: 'light' });
      await expect.poll(() => tokenHex(win, '--bg')).toBe(BG[family].light);
      await expect.poll(() => tokenHex(win, '--accent')).toBe(defaultAccent(family, 'light'));
      await expect(win.locator('html')).not.toHaveAttribute('data-theme', /.+/);
      await win.emulateMedia({ colorScheme: 'dark' });
      await expect.poll(() => tokenHex(win, '--bg')).toBe(BG[family].dark);
      await chooseMode(win, 'dark');
    });
  }

  test('AC10 a family switch repaints the chrome with no reload (page identity survives)', async () => {
    const win = h.win;
    await chooseMode(win, 'dark');
    await chooseFamily(win, 'default');
    await win.evaluate(() => Reflect.set(window, '__tfNoReload', true));
    const before = await tokenHex(win, '--bg');
    await chooseFamily(win, 'nord');
    await expect.poll(() => tokenHex(win, '--bg')).toBe(BG.nord.dark);
    expect(before).not.toBe(BG.nord.dark);
    await chooseFamily(win, 'tokyonight');
    await expect.poll(() => tokenHex(win, '--bg')).toBe(BG.tokyonight.dark);
    expect(await win.evaluate(() => Reflect.get(window, '__tfNoReload'))).toBe(true);
    await chooseFamily(win, 'default');
  });
});

/* ───────────────────────── 2. xterm terminals, live ───────────────────────── */

test.describe('theme families: xterm terminals', () => {
  test.describe.configure({ mode: 'serial' });
  let h: Launched;
  const SCOPE = '[data-testid="shell-tab"]';

  test.beforeAll(async () => {
    h = await launch(['alpha']);
    const { win } = h;
    await win.emulateMedia({ colorScheme: 'dark' });
    await win.evaluate(() => Reflect.get(window, 'api').invoke('settings:set', { key: 'terminal_engine', value: 'xterm' }));
    await openProject(win, 'alpha');
    await newShellTab(win, 'alpha');
    await openSplit(win, 'alpha');
    await expect(win.locator(`${SCOPE} .xterm-screen`)).toHaveCount(2);
  });
  test.afterAll(async () => {
    await closeApp(h.app);
    h.cleanup();
  });

  test('AC10 xterm: every open terminal takes the new family and mode live, without reopening', async () => {
    const { win } = h;
    await chooseMode(win, 'dark');
    await chooseFamily(win, 'default');
    const start = await readTerminals(win, SCOPE, true);
    expect(start, 'both panes are open').toHaveLength(2);
    expect(start.every((t) => t.sameInstance)).toBe(true);

    const steps: { family: NewFamily; mode: EffectiveMode }[] = [
      { family: 'nord', mode: 'dark' },
      { family: 'nord', mode: 'light' },
      { family: 'tokyonight', mode: 'dark' },
      { family: 'tokyonight', mode: 'light' },
    ];
    let previous: TermColours[] = start;
    for (const { family, mode } of steps) {
      await chooseFamily(win, family);
      await chooseMode(win, mode);
      const label = `${family} ${mode}`;
      const now = await expectTerminalsShow(win, SCOPE, 2, TERMINALS[family][mode], label);
      // Positive control: this really is a change from the previous state.
      expect(now[0]?.fg, `${label} differs from the previous state`).not.toBe(previous[0]?.fg);
      expect(now[0]?.cursor, `${label} cursor moved with the theme`).not.toBe(previous[0]?.cursor);
      previous = now;
    }

    // Back to metaIDE: the terminals return to the colours they started with.
    await chooseFamily(win, 'default');
    await chooseMode(win, 'dark');
    await expect
      .poll(async () => JSON.stringify((await readTerminals(win, SCOPE, false)).map((t) => [t.fg, t.cursor, t.normal, t.bright])))
      .toBe(JSON.stringify(start.map((t) => [t.fg, t.cursor, t.normal, t.bright])));
  });

  test('AC12 xterm: with System mode an OS appearance flip recolours open terminals', async () => {
    const { win } = h;
    await chooseFamily(win, 'nord');
    await win.emulateMedia({ colorScheme: 'dark' });
    await chooseMode(win, 'system');
    await readTerminals(win, SCOPE, true);
    await expectTerminalsShow(win, SCOPE, 2, TERMINALS.nord.dark, 'nord system/dark');
    await win.emulateMedia({ colorScheme: 'light' });
    await expectTerminalsShow(win, SCOPE, 2, TERMINALS.nord.light, 'nord system/light');
    await win.emulateMedia({ colorScheme: 'dark' });
    await expectTerminalsShow(win, SCOPE, 2, TERMINALS.nord.dark, 'nord system/dark again');
    await chooseMode(win, 'dark');
    await chooseFamily(win, 'default');
  });

  test('AC11 Nord light terminal shows the derived set (D14), distinct from the official dark set', async () => {
    const { win } = h;
    await chooseMode(win, 'dark');
    await chooseFamily(win, 'nord');
    await readTerminals(win, SCOPE, true);
    const dark = await expectTerminalsShow(win, SCOPE, 2, TERMINALS.nord.dark, 'nord dark');
    await chooseMode(win, 'light');
    const light = await expectTerminalsShow(win, SCOPE, 2, TERMINALS.nord.light, 'nord light');
    const l = light[0];
    const d = dark[0];
    if (!l || !d) throw new Error('terminal reads missing');
    // Derived values from plan §7, one by one, so the failing slot is named.
    ANSI_KEYS.forEach((name, i) => {
      expect(l.normal[i], `light ${name}`).toBe(TERMINALS.nord.light.ansi.normal[i]);
      expect(l.bright[i], `light bright ${name}`).toBe(TERMINALS.nord.light.ansi.bright[i]);
    });
    expect(l.fg).toBe('#2e3440');
    // The derived green and yellow are not the official ones, the red is shared.
    expect(l.normal[2]).not.toBe(d.normal[2]);
    expect(l.normal[3]).not.toBe(d.normal[3]);
    expect(l.normal[1]).toBe(d.normal[1]);
    await chooseMode(win, 'dark');
    await chooseFamily(win, 'default');
  });
});

/* ─────────────────────── 3. Ghostty terminals, live (own test) ─────────────────────── */

const GHOSTTY_HOST = '[data-terminal-engine-host="ghostty"]';

/** Counts pixels of `host` within +-2 per channel of each wanted colour. */
async function paintedPixels(host: Locator, wanted: readonly string[]): Promise<Record<string, number>> {
  const png = (await host.screenshot({ scale: 'css' })).toString('base64');
  return host.page().evaluate(
    async ({ encoded, wanted }) => {
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('screenshot pixels unavailable');
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      const targets = wanted.map((hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)] as const);
      const counts: Record<string, number> = Object.fromEntries(wanted.map((w) => [w, 0]));
      for (let i = 0; i < data.length; i += 4) {
        for (let t = 0; t < targets.length; t += 1) {
          const [r, g, b] = targets[t] ?? [0, 0, 0];
          if (Math.abs((data[i] ?? 0) - r) <= 2 && Math.abs((data[i + 1] ?? 0) - g) <= 2 && Math.abs((data[i + 2] ?? 0) - b) <= 2) {
            const key = wanted[t];
            if (key) counts[key] = (counts[key] ?? 0) + 1;
          }
        }
      }
      return counts;
    },
    { encoded: png, wanted: [...wanted] },
  );
}

test('AC10 Ghostty: an open Ghostty terminal takes the new family and mode live, without reopening', async () => {
  const h = await launch(['alpha']);
  const { win } = h;
  try {
    await win.emulateMedia({ colorScheme: 'dark' });
    await openProject(win, 'alpha');
    await newShellTab(win, 'alpha');
    await win.evaluate(() => Reflect.get(window, 'api').invoke('settings:set', { key: 'terminal_engine', value: 'ghostty' }));
    // The engine applies when a view is (re)opened: bounce the tab once, before any theme change.
    await win.getByRole('button', { name: 'Files', exact: true }).click();
    await win.getByRole('button', { name: 'Shell', exact: true }).click();
    const host = win.locator(GHOSTTY_HOST).first();
    await expect(host).toBeVisible();
    await expect(host.locator('textarea')).toBeEnabled();
    await chooseMode(win, 'dark');
    await chooseFamily(win, 'default');

    // The metaIDE palette's own red and green, as the app resolves them now.
    const metaRed = toHex(await tokenColour(win, '--term-red'));
    const metaGreen = toHex(await tokenColour(win, '--term-green'));
    const nordRed = TERMINALS.nord.dark.ansi.normal[1];
    const nordGreen = TERMINALS.nord.dark.ansi.normal[2];
    const nordLightGreen = TERMINALS.nord.light.ansi.normal[2];
    // The checks below are only meaningful if the palettes differ.
    expect(new Set([metaRed, nordRed, TERMINALS.tokyonight.dark.ansi.normal[1]]).size).toBe(3);
    expect(new Set([metaGreen, nordGreen, nordLightGreen]).size).toBe(3);

    // Paint ANSI red and green background cells once. They are never reprinted.
    await host.click();
    await win.keyboard.type("printf '\\033[41m                \\033[42m                \\033[0m\\n'");
    await win.keyboard.press('Enter');
    await expect
      .poll(async () => {
        const c = await paintedPixels(host, [metaRed, metaGreen]);
        return (c[metaRed] ?? 0) > 50 && (c[metaGreen] ?? 0) > 50;
      }, { message: 'positive control: the probe sees the printed cells in the metaIDE palette', timeout: 15_000 })
      .toBe(true);
    await win.evaluate(() => Reflect.set(window, '__tfGhosttyHostMarker', document.querySelectorAll('[data-terminal-engine-host="ghostty"]').length));
    await host.evaluate((el) => el.setAttribute('data-tf-marker', 'same'));

    const recolours: { family: NewFamily; mode: EffectiveMode; red: string; green: string; gone: string[] }[] = [
      { family: 'nord', mode: 'dark', red: nordRed, green: nordGreen, gone: [metaRed, metaGreen] },
      { family: 'nord', mode: 'light', red: TERMINALS.nord.light.ansi.normal[1], green: nordLightGreen, gone: [nordGreen] },
    ];
    for (const step of recolours) {
      await chooseFamily(win, step.family);
      await chooseMode(win, step.mode);
      const label = `${step.family} ${step.mode}`;
      await expect
        .poll(async () => {
          const c = await paintedPixels(host, [step.red, step.green, ...step.gone]);
          return { red: (c[step.red] ?? 0) > 50, green: (c[step.green] ?? 0) > 50, goneCount: step.gone.reduce((n, g) => n + (c[g] ?? 0), 0) };
        }, { message: `${label}: printed cells repaint in the new palette`, timeout: 15_000 })
        .toEqual({ red: true, green: true, goneCount: 0 });
      // No reopen: the very same host element is still mounted.
      await expect(win.locator(`${GHOSTTY_HOST}[data-tf-marker="same"]`)).toHaveCount(1);
    }
    // And the xterm-side options (kept in step by the same observer) agree on the foreground.
    const [probe] = await readTerminals(win, '[data-testid="shell-tab"]', false);
    if (probe) expect(probe.fg).toBe(TERMINALS.nord.light.fg);
  } finally {
    await closeApp(h.app);
    h.cleanup();
  }
});

/* ─────────────────────────── 4. Mermaid, AC14 ─────────────────────────── */

test('AC14 Mermaid diagrams re-render when the family changes, and again when it is restored', async () => {
  let ide: PaletteIde | undefined;
  try {
    ide = await launchPaletteIde('families');
    const { win } = ide;
    await win.emulateMedia({ colorScheme: 'dark' });
    await chooseMode(win, 'dark');
    await chooseFamily(win, 'default');
    const preview = await openSettled(win, 'flowchart.md', 3);
    const block = preview.locator(RENDERED).first();
    const original = await allSvgColours(block);
    expect(original.length, 'positive control: the diagram carries colours to compare').toBeGreaterThan(2);

    for (const family of NEW_FAMILIES) {
      await chooseFamily(win, family);
      await expect
        .poll(async () => JSON.stringify(await allSvgColours(preview.locator(RENDERED).first())), {
          message: `${family}: diagram repainted`,
          timeout: 20_000,
        })
        .not.toBe(JSON.stringify(original));
      await expect(preview.locator(RENDERED)).toHaveCount(3);
    }

    await chooseFamily(win, 'default');
    await expect
      .poll(async () => JSON.stringify(await allSvgColours(preview.locator(RENDERED).first())), {
        message: 'back on metaIDE the diagram returns to its original colours',
        timeout: 20_000,
      })
      .toBe(JSON.stringify(original));
  } finally {
    if (ide) await ide.cleanup();
  }
});
