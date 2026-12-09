import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveColour } from './helpers/mermaid-palette';
import { effectiveColours, backgroundLuminance, paintedOver, textContrast, type Theme } from './helpers/contrast';
import { isFrostedChrome } from './helpers/chrome-colour';
import { FROSTED_GLASS_COPY, FROSTED_GLASS_TESTIDS } from '../../src/renderer/frosted-chrome-contract';
import { closeApp, guardedLaunch } from './helpers/claude-harness';
import { accentValues } from '../../src/renderer/theme/accent-table';
import { DEFAULT_ACCENT } from '../../src/renderer/theme/theme-contract';
import { openSettingsTab, settingsRegion } from './helpers/settings-nav';
import { FONT_TEST_IDS } from '../../src/renderer/fonts/font-contract';
import { SETTINGS_TAB_COPY, SETTINGS_TAB_TESTIDS } from '../../src/renderer/components/settings/settings-tabs-contract';

/**
 * Settings board oracle (docs/specs/2026-10-06-settings-board-restyle.md), migrated to the tab layout
 * of docs/specs/2026-12-03-1710-settings-tabs-themes.md. Labels are BOARD-n so they never clash with
 * that spec's AC numbering. The board's geometry and colour rules now run per tab.
 *
 * Runs against the built app in Electron at window 1440x900, zoom 1, with an isolated profile;
 * the renderer is the real one, so computed styles and boxes are what the user sees. Colours
 * are compared against tokens resolved in-page through a probe inside the dialog, so the
 * assertion follows the palette x theme under test instead of hard-coding one instance.
 */

type Api = { invoke: (channel: string, request: unknown) => Promise<unknown> };
type InvokeHandler = (event: unknown, request: unknown) => unknown;
type IpcMainWithHandlers = { _invokeHandlers?: Map<string, InvokeHandler> };

const PALETTES = [
  { id: 'default', label: 'metaIDE' },
  { id: 'catppuccin', label: 'Catppuccin' },
  { id: 'rose-pine', label: 'Rosé Pine' },
  { id: 'nord', label: 'Nord' },
  { id: 'tokyonight', label: 'Tokyo Night' },
] as const;
type PaletteId = (typeof PALETTES)[number]['id'];
const THEMES: readonly Theme[] = ['dark', 'light'];

/**
 * Default accent per family and mode, read from the accent table (the plan §7 values for Nord and Tokyo Night
 * light were tuned by the contrast oracle). The six AC23 values stay pinned as literals in accent-picker.spec.ts.
 */
const DEFAULT_ACCENT_HEX = {
  nord: { light: accentValues('nord', DEFAULT_ACCENT.nord.light, 'light').accent },
  tokyonight: { light: accentValues('tokyonight', DEFAULT_ACCENT.tokyonight.light, 'light').accent },
} as const;

/** BOARD-8, left to right: base, default accent for the mode, green, highlight (plan §7). */
const SWATCHES: Record<PaletteId, Record<Theme, readonly string[]>> = {
  default: { dark: ['#1c2028', '#3b82f6', '#22c55e', '#fbbf24'], light: ['#eceef3', '#2563eb', '#16a34a', '#d97706'] },
  catppuccin: { dark: ['#1e1e2e', '#89b4fa', '#a6e3a1', '#f5c2e7'], light: ['#eff1f5', '#1e66f5', '#40a02b', '#ea76cb'] },
  'rose-pine': { dark: ['#191724', '#c4a7e7', '#9ccfd8', '#f6c177'], light: ['#faf4ed', '#286983', '#56949f', '#ea9d34'] },
  nord: { dark: ['#2e3440', '#88c0d0', '#a3be8c', '#ebcb8b'], light: ['#eceff4', DEFAULT_ACCENT_HEX.nord.light, '#6a7b5b', '#d08770'] },
  tokyonight: { dark: ['#1a1b26', '#7aa2f7', '#9ece6a', '#bb9af7'], light: ['#e1e2e7', DEFAULT_ACCENT_HEX.tokyonight.light, '#587539', '#9854f1'] },
};

const ROW_HINTS = {
  Mode: 'System follows your OS appearance.',
  'Window opacity': 'Below 100% your desktop shows through.',
  // Literal copy, not read back from `FONT_COPY` (the contract under test): BOARD-1.
  // The zoom shortcuts render per platform (⌘ on macOS, Ctrl elsewhere): pin the sentence, not the key names.
  'Terminal font size': /^Every terminal uses this size\. \S.* also change it\.$/,
  'Keep-alive cap': 'Shells kept running at once; the oldest is closed first.',
  'Root scan depth': 'Folder levels below a root that count as projects.',
  'Max watched paths': 'File-watcher limit across all roots.',
} as const;
const FONTS_HINT = 'Pick an installed font or type an exact family name.';
const NAV = ['General', 'Appearance', 'Terminal', 'Agents', 'Notifications', 'Root directories', 'Launch commands', 'Environment', 'Metaproject', 'P2P'] as const;
/** Nav icon hue per tab; General keeps the inherited text colour. Literals, not read from nav-icons. */
const NAV_HUES = [
  ['Appearance', '--hue-pink'],
  ['Terminal', '--hue-green'],
  ['Agents', '--hue-purple'],
  ['Notifications', '--hue-yellow'],
  ['Root directories', '--hue-yellow'],
  ['Launch commands', '--hue-purple'],
  ['Metaproject', '--hue-cyan'],
  ['P2P', '--hue-pink'],
] as const;
type Tab = 'General' | 'Appearance' | 'Terminal' | 'Agents' | 'Notifications';
const S = SETTINGS_TAB_COPY.sections;
const FROSTED_PLATFORM = process.platform === 'darwin' || process.platform === 'linux';
/**
 * Section headings (h2) per tab, in order, from the Settings tabs contract. The Frosted glass group is
 * a role=group inside Appearance, not a heading; Terminal frost is a section only where frost exists.
 */
const SECTIONS: Record<Tab, readonly string[]> = {
  General: [S.workspace],
  Appearance: [S.theme, S.accent, S.mode, S.window, S.uiFont],
  Terminal: [S.terminalEngine, S.terminalFont, S.terminalLayout, ...(FROSTED_PLATFORM ? [S.terminalFrost] : [])],
  Agents: [S.agentChat, S.activity],
  Notifications: [S.notifications, 'While you were away'],
};
const SWITCHES = [
  { testId: 'notify-needs-input-toggle', label: 'When Claude needs input', key: 'notify_claude_needs_input' },
  { testId: 'notify-finished-toggle', label: 'When Claude finishes', key: 'notify_claude_finished' },
] as const;
/** Agents-tab switch for the activity log (docs/specs/activity-log-toggle.md spec AC2). Literals, not read from the contract under test. */
const ACTIVITY_SWITCH = {
  testId: 'activity-log-toggle',
  label: 'Record agent activity',
  hint: 'Off stops writing .metaide/activity.jsonl in your projects and hides the Activity tab. Existing logs are kept.',
  key: 'activity_log_enabled',
} as const;
const NUMBERS = [
  { label: 'Keep-alive cap', key: 'keep_alive_cap', min: 1, max: 20, step: 1, over: 99, under: 0 },
  { label: 'Root scan depth', key: 'scan_depth', min: 1, max: 4, step: 1, over: 9, under: 0 },
  { label: 'Max watched paths', key: 'max_watched_paths', min: 50, max: 5000, step: 50, over: 6000, under: 10 },
] as const;

let app: ElectronApplication;
let win: Page;
let home: string;

test.beforeAll(async () => {
  await guardedLaunch(async (scope) => {
    const mockClaude = resolve(process.cwd(), 'scripts/mock-claude.mjs');
    home = scope.tempDir('metaide-settings-board-');
    app = scope.own(await electron.launch({
      args: ['.', `--user-data-dir=${join(home, 'userData')}`],
      env: {
        ...process.env,
        HOME: home, USERPROFILE: home,
        SHELL: '/bin/sh',
        METAIDE_TEST_MODE: '1',
        METAIDE_CLAUDE_PERMISSION_MODE: 'bypass',
        METAIDE_DEFAULT_LAUNCH_FIRST: JSON.stringify({ argv: ['node', mockClaude], env: {} }),
        METAIDE_DEFAULT_LAUNCH_SUBSEQUENT: JSON.stringify({ argv: ['node', mockClaude, '--continue'], env: {} }),
      },
    }));
    win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w?.setContentSize(1440, 900);
      w?.webContents.setZoomFactor(1);
    });
    await expect.poll(() => win.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor())).toBe(1);
    await mockLocalFonts();
  });
});

test.afterAll(async () => {
  if (app) await closeApp(app);
  rmSync(home, { recursive: true, force: true });
});

/** Deterministic installed-font discovery, so the option list has rows besides "System default". */
async function mockLocalFonts(): Promise<void> {
  await win.evaluate(() => {
    Object.defineProperty(window, 'queryLocalFonts', {
      configurable: true,
      value: async () => [{ family: 'Menlo' }, { family: 'Helvetica Neue' }],
    });
  });
}

function dialog(): Locator {
  return win.getByRole('dialog', { name: 'Settings' });
}

/** A section region by its heading; only meaningful while its tab is the open one. */
function region(name: string): Locator {
  return settingsRegion(win, name);
}

/** The first region of a tab, used to reach the tab's scroller and for presence checks. */
function tabRegion(tab: Tab): Locator {
  return region(SECTIONS[tab][0] ?? tab);
}

/**
 * Waits for every running animation and transition in the open modal to finish: the open
 * scale/fade, colour transitions after a palette or mode change, the list pop-in. Boxes and
 * colours read mid-transition are interpolated, and the contrast oracle refuses translucent
 * ancestors.
 */
async function settle(): Promise<void> {
  if ((await win.getByTestId('settings-modal').count()) === 0) return;
  await win.getByTestId('settings-modal').evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))),
  );
}

/** Opens Settings (if closed) on `tab` and waits for its first section. */
async function openTab(tab: Tab): Promise<void> {
  await openSettingsTab(win, tab);
  await settle();
  await expect(tabRegion(tab)).toBeVisible();
}

async function closeSettings(): Promise<void> {
  if (await win.getByTestId('settings-modal').isVisible()) await win.getByTestId('settings-done').click();
  await expect(win.getByTestId('settings-modal')).toBeHidden();
}

/** Selects a palette and an explicit Light/Dark mode through the board's own controls. */
/** Cards, Mode and the accent live on Appearance, so every palette x theme loop selects them there. */
async function applyAppearance(palette: PaletteId, theme: Theme): Promise<void> {
  await openTab('Appearance');
  const label = PALETTES.find((p) => p.id === palette)?.label ?? '';
  await dialog().getByRole('button', { name: label, exact: true }).click();
  await dialog().getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true }).click();
  await expect(win.locator('html')).toHaveAttribute('data-palette', palette);
  await expect(win.locator('html')).toHaveAttribute('data-theme', theme);
  // Park the pointer off the board so no hover fill skews colours.
  await win.mouse.move(2, 2);
  await settle();
}

/**
 * Runs `fn` in every palette x theme with `tab` shown, then restores metaIDE / Dark. The palette is
 * applied on Appearance, then the dialog moves to `tab` (a no-op for Appearance).
 */
async function forEachAppearance(fn: (palette: PaletteId, theme: Theme) => Promise<void>, tab: Tab = 'Appearance'): Promise<void> {
  for (const { id } of PALETTES) {
    for (const theme of THEMES) {
      await applyAppearance(id, theme);
      if (tab !== 'Appearance') await openTab(tab);
      await fn(id, theme);
    }
  }
  await applyAppearance('default', 'dark');
}

async function box(el: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox();
  if (!b) throw new Error('element has no box');
  return b;
}

function style(el: Locator, prop: string): Promise<string> {
  return el.evaluate((node, p) => getComputedStyle(node).getPropertyValue(p), prop);
}

/** `expr` resolved as `prop` on a hidden probe appended inside `scope`, so it sees the same custom properties. */
function resolveIn(scope: Locator, prop: 'color' | 'background-color', expr: string): Promise<string> {
  return scope.evaluate((node, { prop, expr }) => {
    const probe = document.createElement('span');
    probe.style.display = 'none';
    probe.style.setProperty(prop, expr);
    node.appendChild(probe);
    const value = getComputedStyle(probe).getPropertyValue(prop);
    probe.remove();
    return value;
  }, { prop, expr });
}

/** A resolved token must be a visible colour: an undefined custom property resolves to transparent and would match anything else that is transparent. */
async function expectVisibleColour(css: string, what: string): Promise<void> {
  expect(css, `${what} resolved to transparent`).not.toBe('rgba(0, 0, 0, 0)');
  expect((await resolveColour(win, css)).a, `${what} alpha (${css})`).toBeGreaterThan(0);
}

/**
 * Waits until the renderer sees the emulated OS scheme, then two frames so React has
 * committed whatever a matchMedia change listener scheduled. A negative read after this
 * means the app had the chance to react and did not.
 */
async function osSchemeIs(scheme: Theme): Promise<void> {
  await expect
    .poll(() => win.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches))
    .toBe(scheme === 'dark');
  await win.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}

function rgbOf(hex: string): string {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `rgb(${n(1)}, ${n(3)}, ${n(5)})`;
}

async function setting(key: string): Promise<unknown> {
  return win.evaluate(async (k) => {
    const api = (window as unknown as { api: Api }).api;
    return ((await api.invoke('settings:get', { key: k })) as { value: unknown }).value;
  }, key);
}

function expectPx(actual: number, expected: number, what: string, tolerance = 0.5): void {
  expect(Math.abs(actual - expected), `${what}: ${actual} vs ${expected}`).toBeLessThanOrEqual(tolerance);
}

/** The tab's content scroller. */
function scroller(tab: Tab = 'Appearance'): Locator {
  // The nearest ancestor that scrolls: General's panel is a bare section, so its depth differs from the other tabs.
  return tabRegion(tab).locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]');
}

function cards(): Locator {
  return dialog().getByRole('region', { name: 'Theme' }).getByRole('button');
}

function swatchStrip(card: Locator): Locator {
  return card.locator(':scope > span').first();
}

async function swatchColours(card: Locator): Promise<string[]> {
  return swatchStrip(card).locator(':scope > span').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
}

test('colour oracle reads oklab() the way the browser paints it', async () => {
  const red = await paintedOver(win, 'dark', 'oklab(0.627955 0.224863 0.125846)');
  expect(Math.abs(red.r - 255) + Math.abs(red.g) + Math.abs(red.b)).toBeLessThanOrEqual(2);
  // Positive control: a translucent fill really composites over the theme base.
  const half = await paintedOver(win, 'light', 'rgba(0, 0, 0, 0.5)');
  expect(Math.abs(half.r - 128)).toBeLessThanOrEqual(1);
});

test('BOARD-1: dialog shell geometry, semantics and footer fill in every palette x theme', async () => {
  await forEachAppearance(async (palette, theme) => {
    const at = `${palette}/${theme}`;
    const panel = dialog();
    await expect(panel).toHaveAttribute('aria-modal', 'true');
    const labelledBy = await panel.getAttribute('aria-labelledby');
    const title = win.locator(`[id="${labelledBy}"]`);
    await expect(title).toHaveText('Settings');
    expect(await title.evaluate((e) => e.tagName)).toBe('H1');
    await expect(win.getByTestId('settings-modal').getByRole('dialog')).toHaveCount(1);

    const p = await box(panel);
    expectPx(p.width, 820, `${at} panel width`);
    expectPx(p.height, 640, `${at} panel height`);
    expect(await style(panel, 'border-top-left-radius')).toBe('16px');
    const panelBg = await style(panel, 'background-color');
    // Command palette D1T: the panel wears the shared translucent modal material.
    expect(panelBg, `${at} panel bg`).toBe(await resolveIn(panel, 'background-color', 'var(--modal-panel)'));
    expect(panelBg).not.toBe('rgb(31, 33, 48)');

    const header = title.locator('xpath=..');
    expectPx((await box(header)).height, 52, `${at} header height`);
    expect(await style(title, 'font-size')).toBe('15px');
    expect(await style(title, 'font-weight')).toBe('600');
    const close = win.getByTestId('settings-close');
    await expect(close).toHaveAccessibleName('Close settings');
    const c = await box(close);
    expectPx(c.width, 36, `${at} close width`);
    expectPx(c.height, 36, `${at} close height`);
    expect(await style(close, 'border-top-left-radius')).toBe('10px');

    const done = win.getByTestId('settings-done');
    const footer = done.locator('xpath=..');
    expectPx((await box(footer)).height, 60, `${at} footer height`);
    expectPx((await box(done)).height, 36, `${at} Done height`);
    expect(await style(done, 'border-top-left-radius')).toBe('10px');
    expect(await style(done, 'background-color')).toBe(await resolveIn(panel, 'background-color', 'var(--accent-soft)'));
    expect(await style(done, 'color')).toBe(await resolveIn(panel, 'color', 'var(--accent-soft-text)'));

    // User review addition: footer bar = surface-chrome 25% into panel-strong, resolved in-page.
    const footerBg = await style(footer, 'background-color');
    expect(footerBg, `${at} footer bg`).toBe(
      await resolveIn(panel, 'background-color', 'color-mix(in oklab, var(--surface-chrome) 25%, var(--panel-strong))'),
    );
    // Positive control: the mix is distinguishable from the plain panel whenever the two tokens differ.
    const chrome = await resolveIn(panel, 'background-color', 'var(--surface-chrome)');
    if (chrome !== panelBg) expect(footerBg, `${at} footer differs from panel`).not.toBe(panelBg);
  });
});

test('BOARD-2: focus moves to the panel, Tab is contained, and returns to the opener', async () => {
  await closeSettings();
  const gear = win.getByTestId('settings-open');
  await gear.focus();
  await gear.press('Enter');
  await expect(dialog()).toBeFocused();
  // Not the first input: opening a font list would start discovery.
  await expect(dialog().getByRole('listbox')).toHaveCount(0);

  const insidePanel = () =>
    dialog().evaluate((p) => p !== document.activeElement && p.contains(document.activeElement));
  const tabbables = await dialog().evaluate(
    (p) => p.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])').length,
  );
  for (let i = 0; i < tabbables + 2; i++) {
    await win.keyboard.press('Tab');
    expect(await insidePanel(), `Tab ${i + 1} stays inside`).toBe(true);
  }
  for (let i = 0; i < 3; i++) {
    await win.keyboard.press('Shift+Tab');
    expect(await insidePanel(), `Shift+Tab ${i + 1} stays inside`).toBe(true);
  }
  // Wrap at both ends: close button is first, Done is last.
  await win.getByTestId('settings-close').focus();
  await win.keyboard.press('Shift+Tab');
  await expect(win.getByTestId('settings-done')).toBeFocused();
  await win.keyboard.press('Tab');
  await expect(win.getByTestId('settings-close')).toBeFocused();

  await win.keyboard.press('Escape');
  await expect(win.getByTestId('settings-modal')).toBeHidden();
  await expect(gear).toBeFocused();

  // Done also restores focus to the opener.
  await gear.press('Enter');
  await expect(dialog()).toBeFocused();
  await win.getByTestId('settings-done').click();
  await expect(win.getByTestId('settings-modal')).toBeHidden();
  await expect(gear).toBeFocused();

  // Escape on an open font list closes the list only; the trap still holds; a second Escape closes Settings.
  // The UI font is the last control on Appearance (spec Tab contents), so Shift+Tab from it walks back
  // through the Frosted glass group (macOS and Linux only), then the Window opacity slider. Terminal
  // frost is no longer in that group (D7): it lives on the Terminal tab.
  await openTab('Appearance');
  const input = dialog().getByRole('combobox', { name: 'Interface' });
  await input.click();
  await expect(dialog().getByRole('listbox', { name: 'Interface options' })).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(dialog().getByRole('listbox')).toHaveCount(0);
  await expect(dialog()).toBeVisible();
  await expect(input).toBeFocused();
  await win.keyboard.press('Shift+Tab');
  expect(await insidePanel()).toBe(true);
  if (await isFrostedChrome(win)) {
    const material = dialog().getByTestId(FROSTED_GLASS_TESTIDS.material);
    // Positive control: the group is actually there to land on.
    await expect(dialog().getByTestId(FROSTED_GLASS_TESTIDS.group), 'the Frosted glass group is rendered on Appearance').toBeVisible();
    // The group no longer holds Terminal frost (tabs spec: Terminal frost moved), so there is no such tab stop here.
    await expect(dialog().getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost)).toHaveCount(0);
    if (process.platform === 'darwin') {
      await expect(material, 'the Material select is rendered on mac').toBeVisible();
      await expect(material).toBeFocused();
      await win.keyboard.press('Shift+Tab');
      expect(await insidePanel()).toBe(true);
    } else {
      await expect(material, 'linux: no Material select, so no Material tab stop').toHaveCount(0);
    }

    const chromeFrost = dialog().getByTestId(FROSTED_GLASS_TESTIDS.chromeFrost).locator('[aria-checked="true"]');
    await expect(chromeFrost).toBeFocused();
    await win.keyboard.press('Shift+Tab');
    expect(await insidePanel()).toBe(true);

    const frostToggle = dialog().getByRole('switch', { name: FROSTED_GLASS_COPY.frostChrome });
    await expect(frostToggle).toBeFocused();
    await win.keyboard.press('Shift+Tab');
    expect(await insidePanel()).toBe(true);
  }
  await expect(dialog().getByRole('slider', { name: 'Window opacity' })).toBeFocused();
  await win.keyboard.press('Escape');
  await expect(win.getByTestId('settings-modal')).toBeHidden();
});

test('BOARD-3: nav geometry, icons, names, aria-current; ten items, every label on one line', async () => {
  const nav = () => dialog().getByRole('navigation', { name: 'Settings sections' });
  const item = (name: string) => nav().getByRole('button', { name, exact: true });

  await forEachAppearance(async (palette, theme) => {
    const at = `${palette}/${theme}`;
    expectPx((await box(nav())).width, 196, `${at} nav width`);
    let prevBottom: number | null = null;
    for (const name of NAV) {
      const b = item(name);
      await expect(b).toHaveCount(1);
      const bb = await box(b);
      expectPx(bb.height, 38, `${at} ${name} height`);
      expect(await style(b, 'border-top-left-radius')).toBe('10px');
      if (prevBottom !== null) expectPx(bb.y - prevBottom, 2, `${at} gap before ${name}`);
      prevBottom = bb.y + bb.height;
      const svg = b.locator('svg');
      await expect(svg).toHaveAttribute('aria-hidden', 'true');
      const s = await box(svg);
      expectPx(s.width, 14, `${at} ${name} icon width`);
      expectPx(s.height, 14, `${at} ${name} icon height`);
      expect(s.x + s.width, `${at} ${name} icon before label`).toBeLessThanOrEqual((await box(b.locator(':scope > span:last-child'))).x);
    }
    const iconColour = (name: string) => item(name).locator('svg').evaluate((e) => getComputedStyle(e).color);
    expect(await iconColour('General'), `${at} General icon`).toBe(await style(item('General'), 'color'));
    // Every item reachable: the nav may scroll vertically, so bring each into view before it is measured.
    for (const name of NAV) await item(name).scrollIntoViewIfNeeded();
    for (const [name, hue] of NAV_HUES) {
      const expected = await resolveIn(nav(), 'color', `var(${hue})`);
      expect(await iconColour(name), `${at} ${name} icon`).toBe(expected);
      // Positive control: the hue is not just the inherited item text colour.
      expect(expected).not.toBe(await style(item(name), 'color'));
    }
    // Each tab has its own glyph, so no two nav icons are the same drawing.
    const glyphs = await Promise.all(NAV.map((name) => item(name).locator('svg').evaluate((e) => e.innerHTML)));
    expect(new Set(glyphs).size, `${at} distinct nav glyphs`).toBe(NAV.length);
  });

  for (const active of NAV) {
    await item(active).click();
    await expect(item(active)).toHaveAttribute('aria-current', 'page');
    for (const other of NAV.filter((n) => n !== active)) {
      expect(await item(other).getAttribute('aria-current'), `${other} while ${active} is active`).toBeNull();
    }
    // User review addition: every label on one line, not truncated, active item included.
    for (const name of NAV) {
      const label = item(name).locator(':scope > span:last-child');
      const m = await label.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        return { lines: lines.size, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, text: el.textContent };
      });
      expect(m.text).toBe(name);
      expect(m.lines, `${name} line boxes while ${active} active`).toBe(1);
      expect(m.scrollWidth, `${name} not truncated while ${active} active`).toBeLessThanOrEqual(m.clientWidth);
    }
  }
  await openTab('General');
});

test('BOARD-3b: nav items are in the spec order and exactly one carries aria-current', async () => {
  await openTab('General');
  const nav = dialog().getByRole('navigation', { name: 'Settings sections' });
  const labels = await nav.getByRole('button').evaluateAll((els) =>
    els.map((e) => e.querySelector(':scope > span:last-child')?.textContent ?? ''),
  );
  // Environment may carry an unsaved marker in its accessible name only; the visible label is plain.
  expect(labels).toEqual([...NAV]);
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(nav.getByRole('button', { name: 'General', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('BOARD-4: footer shows the real version; no "Phase 1" in any section', async () => {
  await openTab('General');
  const version = await app.evaluate(({ app: a }) => a.getVersion());
  expect(version).toMatch(/^\d+\.\d+\.\d+/);
  const label = dialog().getByRole('navigation', { name: 'Settings sections' }).getByText(/^MetaLogix IDE/);
  await expect(label).toHaveText(`MetaLogix IDE ${version}`);
  expect(await style(label, 'font-size')).toBe('11.5px');
  for (const name of NAV) {
    const item = dialog().getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name, exact: true });
    await item.click();
    await expect(item).toHaveAttribute('aria-current', 'page');
    const text = await dialog().innerText();
    expect(text, `${name} section text`).toContain('MetaLogix IDE');
    expect(text, `${name} section`).not.toContain('Phase 1');
  }
  await openTab('General');
});

test('BOARD-5: section headings, control order, spacing, row layout and hints, per tab', async () => {
  const TABS = ['General', 'Appearance', 'Terminal', 'Agents', 'Notifications'] as const;
  const frosted = await isFrostedChrome(win);

  // Heading style in every palette x theme (Appearance), then heading names and order on every tab.
  await forEachAppearance(async (palette, theme) => {
    const at = `${palette}/${theme}`;
    const headings = scroller('Appearance').getByRole('heading', { level: 2 });
    await expect(headings).toHaveText([...SECTIONS.Appearance]);
    const muted = await resolveIn(dialog(), 'color', 'var(--text-muted)');
    for (const h of await headings.all()) {
      expect(await style(h, 'font-size')).toBe('12px');
      expect(await style(h, 'font-weight')).toBe('600');
      expect(await style(h, 'text-transform')).toBe('uppercase');
      expect(await style(h, 'letter-spacing')).toBe('0.6px');
      expect(await style(h, 'color'), `${at} heading colour`).toBe(muted);
    }
  });
  for (const tab of TABS) {
    await openTab(tab);
    await expect(scroller(tab).getByRole('heading', { level: 2 }), `${tab} headings`).toHaveText([...SECTIONS[tab]]);
  }

  // No board header; the nav item named General is the positive control that the word exists in the dialog.
  await openTab('General');
  await expect(scroller('General').getByText('Appearance and workspace defaults')).toHaveCount(0);
  await expect(dialog().getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(dialog().getByRole('button', { name: 'General', exact: true })).toHaveCount(1);
  // The old five-heading General layout is gone: no Fonts section on any tab (spec: Tab contents).
  for (const tab of TABS) {
    await openTab(tab);
    await expect(dialog().getByRole('heading', { level: 2, name: 'Fonts', exact: true }), `Fonts heading on ${tab}`).toHaveCount(0);
  }

  // Control order per tab, top to bottom (spec Tab contents table).
  const inDialog = (role: Parameters<Locator['getByRole']>[0], name: string) => dialog().getByRole(role, { name, exact: true });
  const order: [Tab, Locator[]][] = [
    ['General', [
      dialog().getByTestId('show-status-bar-toggle'),
      dialog().getByTestId('show-status-bar-ports-toggle'),
      ...NUMBERS.map((n) => inDialog('spinbutton', n.label)),
    ]],
    ['Appearance', [
      dialog().getByRole('region', { name: 'Theme' }),
      dialog().getByTestId(SETTINGS_TAB_TESTIDS.accentPicker),
      dialog().getByRole('radiogroup', { name: 'Mode' }),
      dialog().getByRole('slider', { name: 'Window opacity' }),
      ...(frosted ? [
        dialog().getByRole('switch', { name: FROSTED_GLASS_COPY.frostChrome }),
        dialog().getByTestId(FROSTED_GLASS_TESTIDS.chromeFrost),
        ...(process.platform === 'darwin' ? [dialog().getByTestId(FROSTED_GLASS_TESTIDS.material)] : []),
      ] : []),
      inDialog('combobox', 'Interface'),
    ]],
    ['Terminal', [
      inDialog('radiogroup', 'Terminal engine'),
      inDialog('combobox', 'Terminal'),
      inDialog('spinbutton', 'Terminal font size'),
      dialog().getByTestId(FONT_TEST_IDS.terminalWeightSelect),
      dialog().getByTestId(FONT_TEST_IDS.terminalBoldSelect),
      inDialog('spinbutton', 'Terminal horizontal padding'),
      inDialog('spinbutton', 'Terminal vertical padding'),
      ...(FROSTED_PLATFORM ? [dialog().getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost)] : []),
    ]],
    ['Agents', [
      dialog().getByTestId('agent-chat-toggle'),
      dialog().getByTestId(ACTIVITY_SWITCH.testId),
    ]],
    ['Notifications', SWITCHES.map((sw) => dialog().getByTestId(sw.testId))],
  ];
  for (const [tab, controls] of order) {
    await openTab(tab);
    let prevY = -Infinity;
    for (const [i, control] of controls.entries()) {
      await expect(control, `${tab} control ${i}`).toHaveCount(1);
      const y = (await box(control)).y;
      expect(y, `${tab} order at ${i}`).toBeGreaterThan(prevY);
      prevY = y;
    }
  }
  // Each control lives in exactly one tab: a probe from another tab finds none of this tab's ids.
  await openTab('Notifications');
  for (const id of ['agent-chat-toggle', ACTIVITY_SWITCH.testId, FONT_TEST_IDS.terminalWeightSelect, 'window-opacity-slider']) {
    await expect(dialog().getByTestId(id), `${id} absent on Notifications`).toHaveCount(0);
  }

  for (const tab of TABS) {
    await openTab(tab);
    // Content padding and section gap.
    const sc = scroller(tab);
    expect(await style(sc, 'padding-top')).toBe('4px');
    expect(await style(sc, 'padding-right')).toBe('28px');
    expect(await style(sc, 'padding-bottom')).toBe('28px');
    expect(await style(sc, 'padding-left')).toBe('12px');
    let prevBottom: number | null = null;
    for (const name of SECTIONS[tab]) {
      const b = await box(region(name));
      if (prevBottom !== null) expectPx(b.y - prevBottom, 30, `${tab}: gap before ${name}`);
      prevBottom = b.y + b.height;
    }
  }

  // Row layout and exact hints, per owning tab; Theme has a label and no hint.
  const HINT_TABS: Record<Tab, readonly (keyof typeof ROW_HINTS)[]> = {
    General: ['Keep-alive cap', 'Root scan depth', 'Max watched paths'],
    Appearance: ['Window opacity'],
    Terminal: ['Terminal font size'],
    Agents: [],
    Notifications: [],
  };
  for (const tab of TABS) {
    await openTab(tab);
    const muted = await resolveIn(dialog(), 'color', 'var(--text-muted)');
    for (const label of HINT_TABS[tab]) {
      const hint = ROW_HINTS[label];
      const hintEl = dialog().getByText(hint, { exact: true });
      await expect(hintEl, `${tab}: ${label} hint`).toHaveCount(1);
      const labelCol = hintEl.locator('xpath=..');
      const row = labelCol.locator('xpath=..');
      const labelEl = labelCol.locator(':scope > *').first();
      await expect(labelEl).toHaveText(label);
      expect(await style(labelEl, 'font-weight')).toBe('500');
      expect(await style(hintEl, 'font-size')).toBe('12px');
      expect(await style(hintEl, 'color')).toBe(muted);
      // The row is a wrapping flex row: off macOS the zoom hint ("Ctrl+= / Ctrl+- / Ctrl+0") is long enough that the
      // stepper wraps under the label, so the one-line geometry below holds only where the hint is short (⌘).
      if (label === 'Terminal font size' && process.platform !== 'darwin') continue;
      const control = row.locator(':scope > *').nth(1);
      const [l, c, r] = [await box(labelCol), await box(control), await box(row)];
      expect(c.x - (l.x + l.width), `${label}: label/control gap`).toBeGreaterThanOrEqual(16);
      expectPx(c.y + c.height / 2, l.y + l.height / 2, `${label}: vertical centre`, 1);
      expectPx(c.x + c.width, r.x + r.width, `${label}: control at right`, 1);
    }
  }
  // Mode's hint is the section hint under its heading (not a row): muted, 12px, exactly once.
  await openTab('Appearance');
  const modeHint = dialog().getByText(ROW_HINTS.Mode, { exact: true });
  await expect(modeHint).toHaveCount(1);
  expect(await style(modeHint, 'font-size')).toBe('12px');
  expect(await style(modeHint, 'color')).toBe(await resolveIn(dialog(), 'color', 'var(--text-muted)'));
  // The font hint shows once on Appearance and once on Terminal, each with its own test id (unique test ids).
  for (const [tab, testId] of [['Appearance', SETTINGS_TAB_TESTIDS.fontHintAppearance], ['Terminal', SETTINGS_TAB_TESTIDS.fontHintTerminal]] as const) {
    await openTab(tab);
    await expect(dialog().getByText(FONTS_HINT, { exact: true })).toHaveCount(1);
    await expect(dialog().getByTestId(testId)).toHaveText(FONTS_HINT);
  }
  for (const tab of ['General', 'Agents', 'Notifications'] as const) {
    await openTab(tab);
    await expect(dialog().getByText(FONTS_HINT, { exact: true }), `no font hint on ${tab}`).toHaveCount(0);
  }

  await openTab('Appearance');
  await expect(dialog().getByRole('region', { name: 'Theme' })).toHaveText('ThememetaIDECatppuccinRosé PineNordTokyo Night');

  // The Frosted glass group is a role=group named "Frosted glass" inside Appearance, with its own hints
  // (mac-gated copy, guarded on process.platform). Terminal frost left it (D7).
  if (frosted) {
    const group = dialog().getByRole('group', { name: FROSTED_GLASS_COPY.group });
    await expect(group).toHaveCount(1);
    await expect(group.getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost), 'Terminal frost is not in the group').toHaveCount(0);
    if (process.platform === 'darwin') {
      await expect(dialog().getByText(FROSTED_GLASS_COPY.frostChromeHint, { exact: true })).toHaveCount(1);
      await expect(dialog().getByText(FROSTED_GLASS_COPY.materialHint, { exact: true })).toHaveCount(1);
    } else {
      // Positive control first (the Linux hint is there), then the absences.
      await expect(dialog().getByText(FROSTED_GLASS_COPY.frostChromeHintLinux, { exact: true })).toHaveCount(1);
      await expect(dialog().getByText(FROSTED_GLASS_COPY.frostChromeHint, { exact: true })).toHaveCount(0);
      await expect(dialog().getByText(FROSTED_GLASS_COPY.materialHint, { exact: true })).toHaveCount(0);
    }
    await openTab('Terminal');
    await expect(dialog().getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost), 'Terminal frost is on the Terminal tab').toHaveCount(1);
  } else {
    await expect(dialog().getByTestId(FROSTED_GLASS_TESTIDS.group)).toHaveCount(0);
    await openTab('Terminal');
    await expect(dialog().getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost)).toHaveCount(0);
  }
});

test('BOARD-6: no tab scrolls horizontally in the 820x640 dialog at 1440 and 900 wide, or in a 900x600 window', async () => {
  const TABS = ['General', 'Appearance', 'Terminal', 'Agents', 'Notifications'] as const;
  const probe = async (what: string) => {
    for (const tab of TABS) {
      await openTab(tab);
      const m = await scroller(tab).evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
      expect(m.sw, `${what}: ${tab} scrollWidth`).toBe(m.cw);
    }
    // Every nav item is reachable: scrolling the nav into each one works and the item ends up inside the panel.
    const panel = await box(dialog());
    for (const name of NAV) {
      const item = dialog().getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name, exact: true });
      await item.scrollIntoViewIfNeeded();
      const b = await box(item);
      expect(b.y, `${what}: ${name} top inside panel`).toBeGreaterThanOrEqual(panel.y - 0.5);
      expect(b.y + b.height, `${what}: ${name} bottom inside panel`).toBeLessThanOrEqual(panel.y + panel.height + 0.5);
    }
  };
  const setSize = async (w: number, h: number) => {
    await app.evaluate(({ BrowserWindow }, [cw, ch]) => {
      const win0 = BrowserWindow.getAllWindows()[0];
      // The main window's minimum is 1024x640 (src/main/index.ts); lift it so 900 wide / 600 high is reachable.
      win0?.setMinimumSize(1, 1);
      win0?.setContentSize(cw as number, ch as number);
    }, [w, h]);
    await expect.poll(() => win.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([w, h]);
    await settle();
  };
  try {
    for (const width of [1440, 900]) {
      await setSize(width, 900);
      await probe(`${width}x900`);
    }
    // Positive control: with room for the full dialog the Appearance tab scrolls vertically, so the measure reads overflow.
    await setSize(1440, 900);
    await openTab('Appearance');
    const full = await box(dialog());
    expectPx(full.width, 820, 'full dialog width');
    expectPx(full.height, 640, 'full dialog height');
    const m = await scroller('Appearance').evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
    expect(m.sh, 'Appearance vertical overflow at 1440x900').toBeGreaterThan(m.ch);

    // A 900x600 window caps the dialog at 92% of it: 828 x 552.
    await setSize(900, 600);
    await probe('900x600');
    const capped = await box(dialog());
    expect(capped.width, 'capped width').toBeLessThanOrEqual(900 * 0.92 + 1);
    expect(capped.height, 'capped height').toBeLessThanOrEqual(600 * 0.92 + 1);
    expect(capped.height, 'capped below full height').toBeLessThan(640);
  } finally {
    await setSize(1440, 900);
  }
});

test('BOARD-7: palette card geometry, selected state and swatch colours in every palette x theme', async () => {
  await forEachAppearance(async (selected, theme) => {
    const at = `${selected}/${theme}`;
    // Five families, in order: metaIDE, Catppuccin, Rosé Pine, Nord, Tokyo Night.
    await expect(cards()).toHaveCount(5);
    expect(await cards().evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim() ?? ''))).toEqual(PALETTES.map((p) => p.label));
    const accentSoft = await resolveIn(dialog(), 'background-color', 'var(--accent-soft)');
    const accent = await resolveIn(dialog(), 'color', 'var(--accent)');
    for (const { id, label } of PALETTES) {
      const card = dialog().getByRole('button', { name: label, exact: true });
      await expect(card).toHaveAccessibleName(label);
      await expect(card).toHaveAttribute('data-testid', SETTINGS_TAB_TESTIDS.themeCard(id));
      const cb = await box(card);
      expectPx(cb.width, 152, `${at} ${label} width`);
      for (const side of ['top', 'right', 'bottom', 'left']) expect(await style(card, `padding-${side}`)).toBe('10px');
      expect(await style(card, 'border-top-left-radius')).toBe('12px');

      const strip = swatchStrip(card);
      const sb = await box(strip);
      expectPx(sb.height, 26, `${at} ${label} strip height`);
      expect(await style(strip, 'border-top-left-radius')).toBe('7px');
      // The strip fills the card and its four swatches share it evenly.
      expectPx(sb.width, cb.width - 20, `${at} ${label} strip width`, 1);
      const swatches = await strip.locator(':scope > span').all();
      expect(swatches).toHaveLength(4);
      for (const [i, sw] of swatches.entries()) {
        const w = (await box(sw)).width;
        expect(w, `${at} ${label} swatch ${i} width`).toBeGreaterThan(0);
        expectPx(w, sb.width / 4, `${at} ${label} swatch ${i} share`, 1);
      }
      expect(await swatchColours(card), `${at} ${label} swatches`).toEqual(SWATCHES[id][theme].map(rgbOf));

      const check = card.locator('svg');
      if (id === selected) {
        await expect(card).toHaveAttribute('aria-pressed', 'true');
        expect(await style(card, 'background-color'), `${at} selected fill`).toBe(accentSoft);
        // Tailwind stacks transparent ring/shadow layers before the arbitrary inset ring.
        const shadows = (await style(card, 'box-shadow')).split(/,(?![^(]*\))/).map((x) => x.trim());
        expect(shadows.at(-1), `${at} selected ring`).toBe(`${accent} 0px 0px 0px 1.5px inset`);
        for (const other of shadows.slice(0, -1)) expect(other, `${at} other shadow layers`).toMatch(/^rgba\(0, 0, 0, 0\) /);
        await expect(check).toHaveCount(1);
        await expect(check).toHaveAttribute('aria-hidden', 'true');
        const k = await box(check);
        expectPx(k.width, 14, `${at} check size`);
        expectPx(cb.x + cb.width - (k.x + k.width), 10, `${at} check inset from card right`, 1);
      } else {
        await expect(card).toHaveAttribute('aria-pressed', 'false');
        expect(await style(card, 'box-shadow'), `${at} ${label} unselected ring`).toBe('none');
        await expect(check).toHaveCount(0);
      }
    }
  });
});

test('BOARD-8: swatches follow Light/Dark live and the OS only in System mode', async () => {
  await applyAppearance('default', 'dark');
  const all = async () => Promise.all(PALETTES.map((p) => swatchColours(dialog().getByRole('button', { name: p.label, exact: true }))));
  const set = (theme: Theme) => PALETTES.map((p) => SWATCHES[p.id][theme].map(rgbOf));
  const radio = (name: string) => dialog().getByRole('radio', { name: new RegExp(`^${name}`) });

  await radio('Light').click();
  await expect.poll(all).toEqual(set('light'));
  await radio('Dark').click();
  await expect.poll(all).toEqual(set('dark'));

  await win.emulateMedia({ colorScheme: 'dark' });
  await osSchemeIs('dark');
  await radio('System').click();
  await expect(radio('System')).toHaveText('System · dark');
  await expect.poll(all).toEqual(set('dark'));
  await win.emulateMedia({ colorScheme: 'light' });
  await osSchemeIs('light');
  await expect(radio('System')).toHaveText('System · light');
  await expect.poll(all).toEqual(set('light'));
  await win.emulateMedia({ colorScheme: 'dark' });
  await osSchemeIs('dark');
  await expect.poll(all).toEqual(set('dark'));

  // Each negative flip is real: the OS starts on the scheme the explicit mode matches, then moves away.
  await win.emulateMedia({ colorScheme: 'light' });
  await osSchemeIs('light');
  await radio('Light').click();
  await expect.poll(all).toEqual(set('light'));
  await win.emulateMedia({ colorScheme: 'dark' });
  await osSchemeIs('dark');
  expect(await all(), 'Light ignores an OS flip to dark').toEqual(set('light'));
  await radio('Dark').click();
  await expect.poll(all).toEqual(set('dark'));
  await win.emulateMedia({ colorScheme: 'light' });
  await osSchemeIs('light');
  expect(await all(), 'Dark ignores an OS flip to light').toEqual(set('dark'));

  await win.emulateMedia({ colorScheme: null });
  await applyAppearance('default', 'dark');
});

test('BOARD-9: Mode is a radiogroup with roving tab stop and arrow-key selection', async () => {
  await applyAppearance('default', 'dark');
  const group = dialog().getByRole('radiogroup', { name: 'Mode' });
  const radio = (name: 'System' | 'Light' | 'Dark') => group.getByRole('radio', { name: new RegExp(`^${name}`) });
  const stored = () => win.evaluate(() => localStorage.getItem('metaide.theme.v2'));
  await expect(group.getByRole('radio')).toHaveCount(3);

  const expectChecked = async (mode: 'system' | 'light' | 'dark') => {
    const name = ({ system: 'System', light: 'Light', dark: 'Dark' } as const)[mode];
    await expect(group.locator('[aria-checked="true"]')).toHaveCount(1);
    await expect(radio(name)).toHaveAttribute('aria-checked', 'true');
    await expect(radio(name)).toHaveAttribute('tabindex', '0');
    await expect(group.locator('[tabindex="-1"]')).toHaveCount(2);
    await expect(radio(name)).toBeFocused();
    expect(await stored()).toBe(mode);
  };

  await radio('Dark').click();
  await radio('Dark').focus();
  await expectChecked('dark');
  for (const [key, mode] of [
    ['ArrowRight', 'system'],
    ['ArrowLeft', 'dark'],
    ['ArrowDown', 'system'],
    ['ArrowUp', 'dark'],
    ['ArrowLeft', 'light'],
  ] as const) {
    await win.keyboard.press(key);
    await expectChecked(mode);
  }
  // Only the checked radio is a Tab stop: Tab leaves the group, Shift+Tab comes back to it.
  await win.keyboard.press('Tab');
  await expect(dialog().getByRole('slider', { name: 'Window opacity' })).toBeFocused();
  await win.keyboard.press('Shift+Tab');
  await expect(radio('Light')).toBeFocused();
  await applyAppearance('default', 'dark');
});

test('BOARD-10: System segment names the effective theme; segment and tray sizes in every palette x theme', async () => {
  await forEachAppearance(async (palette, theme) => {
    const at = `${palette}/${theme}`;
    const group = dialog().getByRole('radiogroup', { name: 'Mode' });
    const system = group.getByRole('radio', { name: /^System/ });
    await expect(system).toHaveText(`System · ${theme}`);
    const suffix = system.locator('span');
    expect(await style(suffix, 'font-weight')).toBe('400');
    expect(await style(suffix, 'color'), `${at} suffix colour`).toBe(await style(system, 'color'));
    for (const r of await group.getByRole('radio').all()) {
      expectPx((await box(r)).height, 30, `${at} segment height`);
      expect(await style(r, 'border-top-left-radius')).toBe('8px');
    }
    for (const side of ['top', 'right', 'bottom', 'left']) expect(await style(group, `padding-${side}`)).toBe('3px');
    expect(await style(group, 'border-top-left-radius')).toBe('11px');
  });
});

test('BOARD-11: opacity group is 260 wide with a 40px tabular percentage that updates live', async () => {
  await openTab('Appearance');
  const slider = dialog().getByRole('slider', { name: 'Window opacity' });
  await expect(slider).toHaveAttribute('data-testid', 'window-opacity-slider');
  await expect(slider).toHaveAttribute('min', '30');
  await expect(slider).toHaveAttribute('max', '100');
  const group = slider.locator('xpath=..');
  expectPx((await box(group)).width, 260, 'opacity group width');
  const pct = group.locator(':scope > span');
  expectPx((await box(pct)).width, 40, 'percentage width');
  expect(await style(pct, 'text-align')).toBe('right');
  expect(await style(pct, 'font-variant-numeric')).toBe('tabular-nums');
  const before = await slider.inputValue();
  await slider.fill('70');
  await expect(pct).toHaveText('70%');
  await slider.fill(before);
  await expect(pct).toHaveText(`${before}%`);
});

test('BOARD-12: font rows, option list and previews (UI font on Appearance, Terminal font on Terminal)', async () => {
  // [accessible name, tab, region heading]
  const FONT_ROWS = [['Interface', 'Appearance', SETTINGS_TAB_COPY.sections.uiFont], ['Terminal', 'Terminal', SETTINGS_TAB_COPY.sections.terminalFont]] as const;
  const rowsOn = (tab: Tab) => FONT_ROWS.filter((r) => r[1] === tab);
  const fontTabs = ['Appearance', 'Terminal'] as const;
  for (const tab of fontTabs) {
    await forEachAppearance(async (palette, theme) => {
      const at = `${palette}/${theme}/${tab}`;
      for (const [name, , heading] of rowsOn(tab)) {
        const label = region(heading).getByText(name, { exact: true });
        const input = region(heading).getByRole('combobox', { name, exact: true });
        const [l, i] = [await box(label), await box(input)];
        expectPx(l.width, 110, `${at} ${name} label column`);
        expectPx(i.x - l.x, 126, `${at} ${name} column gap`);
        expect(await style(label, 'font-weight')).toBe('500');
        expectPx(i.height, 40, `${at} ${name} input height`);
        expect(await style(input, 'border-top-left-radius')).toBe('10px');
        expect(await style(input, 'font-size')).toBe('14px');
      }
      // The open list sits lighter than the dialog.
      const [name, , heading] = rowsOn(tab)[0]!;
      const input = region(heading).getByRole('combobox', { name, exact: true });
      await input.click();
      const list = dialog().getByRole('listbox', { name: `${name} options` });
      await expect(list).toBeVisible();
      await settle();
      const listLum = await backgroundLuminance(win, list, theme);
      const dialogLum = await backgroundLuminance(win, dialog(), theme);
      expect(listLum.lum, `${at} list ${listLum.hex} vs dialog ${dialogLum.hex}`).toBeGreaterThan(dialogLum.lum);
      await win.keyboard.press('Escape');
      await expect(list).toHaveCount(0);
    }, tab);
  }

  // Detailed list checks run on the Appearance tab's Interface font; the Terminal font list reuses the control.
  await openTab('Appearance');
  const uiHeading = SETTINGS_TAB_COPY.sections.uiFont;
  await expect(region(uiHeading).getByRole('heading', { name: uiHeading, level: 2 })).toBeVisible();
  await expect(region(uiHeading).getByText(FONTS_HINT, { exact: true })).toBeVisible();

  // Editable, focus ring visible on focus.
  const input = region(uiHeading).getByRole('combobox', { name: 'Interface' });
  await expect(input).toBeEditable();
  expect(await input.getAttribute('readonly')).toBeNull();
  expect(await style(input, 'box-shadow'), 'no ring before focus').toBe('none');
  await input.focus();
  await expect.poll(() => style(input, 'box-shadow'), { message: 'focus ring' }).not.toBe('none');

  const list = dialog().getByRole('listbox', { name: 'Interface options' });
  await expect(list).toBeVisible();
  await expect(list.getByRole('option', { name: 'Menlo' })).toBeVisible();
  await settle();
  expect(await style(list, 'border-top-left-radius')).toBe('12px');
  for (const side of ['top', 'right', 'bottom', 'left']) expect(await style(list, `padding-${side}`)).toBe('5px');
  expect(await style(list, 'overflow-y')).toBe('auto');
  expect(await style(list, 'max-height')).not.toBe('none');
  await expect(list).toHaveClass(/\bpopover\b/);
  const options = list.getByRole('option');
  for (const o of await options.all()) {
    expectPx((await box(o)).height, 34, 'option row height');
    expect(await style(o, 'border-top-left-radius')).toBe('8px');
    expect(await style(o, 'font-size')).toBe('14px');
    expectPx((await box(o.locator(':scope > span').first())).width, 14, 'check slot width');
  }
  const selected = list.locator('[aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveText('System default');
  const check = selected.locator('svg');
  const k = await box(check);
  expectPx(k.width, 14, 'check width');
  expectPx(k.height, 14, 'check height');
  expect(await check.evaluate((e) => getComputedStyle(e).color)).toBe(await resolveIn(list, 'color', 'var(--accent)'));
  await expect(list.locator('[aria-selected="false"] svg')).toHaveCount(0);
  expect(await list.innerText()).not.toContain('✓');
  expect(await list.innerText()).not.toContain('SF Mono');
  const defaultLabel = selected.locator(':scope > span').nth(1);
  expect(await style(defaultLabel, 'color')).toBe(await resolveIn(list, 'color', 'var(--text-muted)'));
  const hover = await resolveIn(list, 'background-color', 'var(--surface-hover)');
  const menlo = list.getByRole('option', { name: 'Menlo' });
  // The first pointer sample only seeds the position (a list opening under a still pointer must not highlight); the second moves.
  await menlo.hover({ position: { x: 40, y: 10 } });
  await menlo.hover({ position: { x: 60, y: 14 } });
  await expect.poll(() => style(menlo, 'background-color'), { message: 'highlighted row fill' }).toBe(hover);
  expect(await style(list.getByRole('option', { name: 'Helvetica Neue' }), 'background-color'), 'non-highlighted row').toBe('rgba(0, 0, 0, 0)');
  // The list's mousedown handler keeps focus in the input.
  const lb = await box(list);
  // Top padding, mid-width: the rounded corners are not part of the hit area.
  await win.mouse.move(lb.x + lb.width / 2, lb.y + 2);
  expect(await win.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('role'), { x: lb.x + lb.width / 2, y: lb.y + 2 })).toBe('listbox');
  await win.mouse.down();
  await win.mouse.up();
  await expect(input).toBeFocused();
  await expect(list).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(list).toHaveCount(0);

  // Previews: Interface preview on Appearance only, Terminal preview on Terminal only.
  await expect(dialog().getByLabel('Interface preview')).toHaveText('The quick brown fox jumps over the lazy dog.');
  await expect(dialog().getByLabel('Terminal preview')).toHaveCount(0);
  expect(await style(dialog().getByLabel('Interface preview'), 'font-family')).toBe(await style(input, 'font-family'));
  await openTab('Terminal');
  const terminal = dialog().getByLabel('Terminal preview');
  expect(await terminal.textContent()).toMatch(/^Aa 0O 1l → ~\/project .$/u);
  await expect(terminal).not.toContainText('⎇ main');
  await expect(terminal.getByRole('img', { name: 'private-use glyph sample' })).toHaveCount(1);
  await expect(dialog().getByLabel('Interface preview')).toHaveCount(0);
  const family = await style(region(SETTINGS_TAB_COPY.sections.terminalFont).getByRole('combobox', { name: 'Terminal', exact: true }), 'font-family');
  expect(await style(terminal, 'font-family')).toBe(family);
});

test('BOARD-13: workspace numbers are 84x34, right-aligned, labelled and clamp as before', async () => {
  await openTab('General');
  for (const n of NUMBERS) {
    const input = region(SETTINGS_TAB_COPY.sections.workspace).getByRole('spinbutton', { name: n.label, exact: true });
    await expect(input).toHaveAccessibleName(n.label);
    const b = await box(input);
    expectPx(b.width, 84, `${n.label} width`);
    expectPx(b.height, 34, `${n.label} height`);
    expect(await style(input, 'border-top-left-radius')).toBe('9px');
    expect(await style(input, 'text-align')).toBe('right');
    expect(await style(input, 'font-variant-numeric')).toBe('tabular-nums');
    await expect(input).toHaveAttribute('min', String(n.min));
    await expect(input).toHaveAttribute('max', String(n.max));
    await expect(input).toHaveAttribute('step', String(n.step));

    const original = await setting(n.key);
    await input.fill(String(n.over));
    await expect(input).toHaveValue(String(n.max));
    await expect.poll(() => setting(n.key)).toBe(n.max);
    await input.fill(String(n.under));
    await expect(input).toHaveValue(String(n.min));
    await expect.poll(() => setting(n.key)).toBe(n.min);
    await input.fill(String(original));
    await expect.poll(() => setting(n.key)).toBe(original);
  }
});

test('BOARD-14: notification switches in every palette x theme', async () => {
  const track = (sw: Locator) => sw.locator('xpath=following-sibling::span[1]');
  const thumb = (sw: Locator) => sw.locator('xpath=following-sibling::span[2]');

  await forEachAppearance(async (palette, theme) => {
    const at = `${palette}/${theme}`;
    const accent = await resolveIn(dialog(), 'background-color', 'var(--accent)');
    const off = await resolveIn(dialog(), 'background-color', 'var(--switch-off)');
    await expectVisibleColour(off, `${at} --switch-off`);
    for (const s of SWITCHES) {
      const sw = win.getByTestId(s.testId);
      const t = await box(track(sw));
      expectPx(t.width, 38, `${at} ${s.label} track width`);
      expectPx(t.height, 22, `${at} ${s.label} track height`);
      expect(await style(track(sw), 'border-top-left-radius')).toBe('11px');
      const th = await box(thumb(sw));
      expectPx(th.width, 16, `${at} thumb width`);
      expectPx(th.height, 16, `${at} thumb height`);
      // Both defaults are on (both on by default): accent track, thumb at the right.
      await expect(sw).toBeChecked();
      await expect.poll(() => style(track(sw), 'background-color'), { message: `${at} on track` }).toBe(accent);
      await expect.poll(async () => {
        const [tt, hh] = [await box(track(sw)), await box(thumb(sw))];
        return Math.round(tt.x + tt.width - (hh.x + hh.width));
      }, { message: `${at} ${s.label} thumb right when on` }).toBe(3);
      expect(off, `${at} off track differs from on`).not.toBe(accent);
    }
  }, 'Notifications');

  await openTab('Notifications');
  const accent = await resolveIn(dialog(), 'background-color', 'var(--accent)');
  const off = await resolveIn(dialog(), 'background-color', 'var(--switch-off)');
  await expectVisibleColour(off, '--switch-off');
  for (const s of SWITCHES) {
    const sw = win.getByTestId(s.testId);
    await expect(sw).toHaveRole('switch');
    const name = (await sw.getAttribute('aria-label')) ?? '';
    expect(name.toLowerCase()).toContain(s.label.toLowerCase());
    await expect(sw).toHaveAccessibleName(name);
    const onX = (await box(thumb(sw))).x;

    // Clicking the row label toggles off; state shows by thumb position as well as colour.
    await region(SETTINGS_TAB_COPY.sections.notifications).getByText(s.label, { exact: true }).click();
    await expect(sw).not.toBeChecked();
    await expect.poll(() => setting(s.key)).toBe(false);
    await expect.poll(() => style(track(sw), 'background-color')).toBe(off);
    await expect.poll(async () => Math.round((await box(thumb(sw))).x - (await box(track(sw))).x), {
      message: `${s.label} thumb left when off`,
    }).toBe(3);
    expect((await box(thumb(sw))).x, 'thumb moved').toBeLessThan(onX - 8);

    // Clicking the switch itself toggles back on.
    await sw.click();
    await expect(sw).toBeChecked();
    await expect.poll(() => setting(s.key)).toBe(true);
    await expect.poll(() => style(track(sw), 'background-color')).toBe(accent);
    await expect.poll(async () => (await box(thumb(sw))).x).toBeCloseTo(onX, 0);
  }

  // Keyboard focus shows a ring on the track; the sibling switch, unfocused, has none. Shift+Tab from
  // the second switch is keyboard modality, so the first shows its ring.
  const first = win.getByTestId(SWITCHES[0].testId);
  expect(await style(track(first), 'box-shadow')).toBe('none');
  await win.getByTestId(SWITCHES[1].testId).focus();
  await win.keyboard.press('Shift+Tab');
  await expect(first).toBeFocused();
  await expect.poll(() => style(track(first), 'box-shadow'), { message: 'switch focus ring' }).not.toBe('none');
  expect(await style(track(win.getByTestId(SWITCHES[1].testId)), 'box-shadow')).toBe('none');
});

test('BOARD-15: Agents holds the Record agent activity switch, on by default, with its hint; label toggles it and the setting follows', async () => {
  await openTab('Agents');
  const activity = region(SETTINGS_TAB_COPY.sections.activity);
  const sw = activity.getByTestId(ACTIVITY_SWITCH.testId);
  await expect(activity.getByRole('switch', { name: ACTIVITY_SWITCH.label, exact: true })).toHaveCount(1);
  // Each control lives in one tab only: the switch is on neither General nor Notifications.
  await expect(dialog().getByTestId('agent-chat-toggle'), 'Agent chat switch shares the Agents tab').toHaveCount(1);
  await expect(sw).toHaveRole('switch');
  await expect(sw).toHaveAccessibleName(ACTIVITY_SWITCH.label);
  await expect(activity.getByText(ACTIVITY_SWITCH.hint, { exact: true })).toHaveCount(1);
  await expect(sw).toBeChecked();
  expect(await setting(ACTIVITY_SWITCH.key)).toBe(true);
  try {
    await activity.getByText(ACTIVITY_SWITCH.label, { exact: true }).click();
    await expect(sw).not.toBeChecked();
    await expect.poll(() => setting(ACTIVITY_SWITCH.key)).toBe(false);
  } finally {
    if (!(await sw.isChecked())) await sw.click();
  }
  await expect(sw).toBeChecked();
  await expect.poll(() => setting(ACTIVITY_SWITCH.key)).toBe(true);
  for (const other of ['General', 'Notifications'] as const) {
    await openTab(other);
    await expect(dialog().getByTestId(ACTIVITY_SWITCH.testId), `not on ${other}`).toHaveCount(0);
  }
});

test('BOARD-16: text contrast on the effective background in every palette x theme, per tab', async () => {
  const check = async (at: string, theme: Theme, items: [string, Locator][], floor: number) => {
    for (const [what, el] of items) {
      await expect(el, `${at} ${what}`).toHaveCount(1);
      const { ratio, detail } = await textContrast(win, el, theme);
      expect(ratio, `${at} ${what}: ${detail}`).toBeGreaterThanOrEqual(floor);
    }
  };
  const labelOf = (t: string): [string, Locator] => [`label ${t}`, dialog().getByText(t, { exact: true })];
  const headingsOf = (tab: Tab): [string, Locator][] => SECTIONS[tab].map((h): [string, Locator] => [`heading ${h}`, region(h).getByRole('heading', { level: 2 })]);
  const hint = (h: string | RegExp): [string, Locator] => [`hint ${String(h)}`, dialog().getByText(h, { exact: true })];

  // Appearance: labels, cards, Mode segments, hints, accent options.
  await forEachAppearance(async (palette, theme) => {
    const at = `${palette}/${theme}/Appearance`;
    const primary = (): [string, Locator][] => [
      // Theme, Accent and Mode are section headings now (muted uppercase h2): they sit in `secondary` through headingsOf.
      ...['Window opacity', 'Interface'].map(labelOf),
      ['opacity value', dialog().getByRole('slider', { name: 'Window opacity' }).locator('xpath=../span')],
    ];
    const secondary: [string, Locator][] = [
      ...headingsOf('Appearance'),
      hint(ROW_HINTS.Mode), hint(ROW_HINTS['Window opacity']), hint(FONTS_HINT),
      ['selected card label', cards().and(win.locator('[aria-pressed="true"]')).locator(':scope > span').nth(1)],
      // Scoped to the Mode radiogroup: the Frosted glass and Accent groups have their own checked radios.
      ['checked Mode segment', dialog().getByRole('radiogroup', { name: 'Mode' }).getByRole('radio', { checked: true })],
    ];
    // Unselected cards and Mode segments carry primary text on their own fills.
    const unselected: [string, Locator][] = [
      ...(await cards().and(win.locator('[aria-pressed="false"]')).all()).map((c, i): [string, Locator] => [`unselected card ${i}`, c.locator(':scope > span').nth(1)]),
      ...(await dialog().getByRole('radiogroup', { name: 'Mode' }).getByRole('radio', { checked: false }).all()).map((r, i): [string, Locator] => [`unchecked segment ${i}`, r]),
    ];
    await check(at, theme, [...primary(), ...unselected], 4.5);
    await check(at, theme, secondary, 3);

    // The active System segment with its "· <effective>" suffix, reached through System + the OS scheme.
    await win.emulateMedia({ colorScheme: theme });
    await dialog().getByRole('radio', { name: /^System/ }).click();
    await expect(win.locator('html')).not.toHaveAttribute('data-theme', /.+/);
    await win.mouse.move(2, 2);
    await settle();
    const system = dialog().getByRole('radio', { name: /^System/ });
    await expect(system).toHaveAttribute('aria-checked', 'true');
    const suffix = system.locator('span');
    await expect(suffix).toHaveText(` · ${theme}`);
    expect(await style(suffix, 'color'), `${at} suffix inherits the label colour`).toBe(await style(system, 'color'));
    await check(`${at} system`, theme, [['System segment', system], ['System suffix', suffix]], 3);
    // Positive control: the effective background under the active segment includes the accent-soft fill.
    const e = await effectiveColours(win, system, theme);
    expect(e.layers.at(-1), `${at} segment fill`).toBe(await resolveIn(dialog(), 'background-color', 'var(--accent-soft)'));
    await check(`${at} system`, theme, primary(), 4.5);
  });
  await win.emulateMedia({ colorScheme: null });

  // The other tabs, in every palette x theme.
  const others: [Tab, () => [string, Locator][], () => [string, Locator][]][] = [
    ['General', () => [...NUMBERS.map((n) => labelOf(n.label)), ['value Keep-alive cap', dialog().getByRole('spinbutton', { name: 'Keep-alive cap', exact: true })]],
      () => [...headingsOf('General'), hint(ROW_HINTS['Keep-alive cap']), hint(ROW_HINTS['Root scan depth']), hint(ROW_HINTS['Max watched paths'])]],
    ['Terminal', () => [labelOf('Terminal font size'), ['label Terminal', region(SETTINGS_TAB_COPY.sections.terminalFont).getByText('Terminal', { exact: true })]],
      () => [...headingsOf('Terminal'), hint(ROW_HINTS['Terminal font size']), hint(FONTS_HINT),
        ['checked Terminal engine', dialog().getByRole('radiogroup', { name: 'Terminal engine' }).getByRole('radio', { checked: true })],
        ['terminal engine hint', dialog().getByText('Applies when you open or reopen a terminal view. Open views stay as they are.', { exact: true })]]],
    ['Agents', () => [labelOf(ACTIVITY_SWITCH.label)], () => [...headingsOf('Agents'), hint(ACTIVITY_SWITCH.hint)]],
    ['Notifications', () => SWITCHES.map((sw) => labelOf(sw.label)), () => headingsOf('Notifications')],
  ];
  for (const [tab, primary, secondary] of others) {
    await forEachAppearance(async (palette, theme) => {
      const at = `${palette}/${theme}/${tab}`;
      await check(at, theme, primary(), 4.5);
      await check(at, theme, secondary(), 3);
    }, tab);
  }
});

test('BOARD-17: footer falls back to the wordmark when app:get-version rejects', async () => {
  await closeSettings();
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as IpcMainWithHandlers)._invokeHandlers;
    if (!handlers?.get('app:get-version')) throw new Error('app:get-version handler unavailable');
    const g = globalThis as typeof globalThis & { __versionCalls?: number };
    g.__versionCalls = 0;
    ipcMain.removeHandler('app:get-version');
    ipcMain.handle('app:get-version', () => {
      g.__versionCalls = (g.__versionCalls ?? 0) + 1;
      throw new Error('injected version failure');
    });
  });
  const versionCalls = () =>
    app.evaluate(() => (globalThis as typeof globalThis & { __versionCalls?: number }).__versionCalls ?? 0);
  const errors: string[] = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.reload();
  await win.waitForLoadState('domcontentloaded');
  await mockLocalFonts();
  // A fresh start opens Settings on General (the first open after app start).
  await win.getByTestId('settings-open').click();
  await expect(dialog()).toBeVisible();
  await settle();
  await expect(dialog().getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'General', exact: true })).toHaveAttribute('aria-current', 'page');
  // Positive sentinel: the rejecting handler has actually answered every mounted caller
  // (Settings' useAppVersion, plus the status bar's own fetch when it is mounted), then a
  // render tick, so the wordmark below is the post-rejection render, not the pre-fetch one.
  const callers = 1 + (await win.getByTestId('status-bar').count());
  await expect.poll(versionCalls, { message: 'injected app:get-version invoked' }).toBeGreaterThanOrEqual(callers);
  await win.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const nav = dialog().getByRole('navigation', { name: 'Settings sections' });
  await expect(nav.getByText(/^MetaLogix IDE/)).toHaveText('MetaLogix IDE');
  await expect(win.getByTestId('settings-modal').getByRole('alert')).toHaveCount(0);
  // Positive control: the rest of the dialog rendered normally in the same pass.
  await expect(region(SETTINGS_TAB_COPY.sections.workspace)).toBeVisible();
  expect(errors).toEqual([]);
});
