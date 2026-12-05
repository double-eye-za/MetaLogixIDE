/**
 * Accent picker, end to end (spec docs/specs/2026-12-03-1710-settings-tabs-themes.md,
 * plan E3-3). Covers AC16 (picker a11y), AC18 (live recolour, semantics untouched),
 * AC19 (per-family memory, popout, restart), AC21 (junk storage), AC22 (terminals
 * fixed, Mermaid re-renders), AC23 (upgrade values), AC24 (Rose Pine never picked) and
 * AC25 (Rose Pine explicit pick).
 *
 * Home considered: the real-Electron suite (real renderer, real localStorage, real xterm
 * and Mermaid), launched against a throwaway userData dir so a second launch sees the first
 * launch's localStorage. A unit test cannot observe a restart, the cascade, or a live
 * Mermaid re-render, so every assertion here could fail on a regression.
 *
 * Expected colours come from the plan's recorded table (src/renderer/theme/accent-table.ts)
 * plus literal AC23 values, so a drifted table fails the literals.
 *
 * Positive controls: every "did not change" check is paired with a change of the same probe
 * in the same test (accent moved, or a family switch re-themed the terminal).
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { ACCENT_TABLE } from '../../src/renderer/theme/accent-table';
import {
  ACCENT_IDS, ACCENT_LABELS, FAMILY_LABELS, accentStorageKey, THEME_STORAGE_KEYS, type ThemeFamily,
} from '../../src/renderer/theme/theme-contract';
import { SETTINGS_TAB_TESTIDS } from '../../src/renderer/components/settings/settings-tabs-contract';
import { MARKDOWN_PREVIEW_TESTID, MERMAID_OUTPUT_CLASS, MERMAID_STATE_ATTR } from '../../src/renderer/markdown/contract';
import { baseEnv, closeApp, guardedLaunch, makeClaudeShim, openProject, type Api } from './helpers/claude-harness';
import { toHex, tokenColour } from './helpers/mermaid-palette';
import { openSettings, openSettingsTab, settingsDialog } from './helpers/settings-nav';

const PROJECT = 'accproj';
const ACCENT_PREFIX = THEME_STORAGE_KEYS.accentPrefix;

interface Ide { app: ElectronApplication; win: Page; pageErrors: string[] }
interface World { home: string; root: string; cleanup: () => void }

function makeWorld(): World {
  const home = mkdtempSync(join(tmpdir(), 'metaide-accent-home-'));
  const root = mkdtempSync(join(tmpdir(), 'metaide-accent-root-'));
  const proj = join(root, PROJECT);
  mkdirSync(join(proj, '.git'), { recursive: true });
  writeFileSync(join(proj, 'diagram.md'), '# Diagram\n\n```mermaid\nflowchart LR\n  A[Start] --> B{Choice}\n  B --> C[End]\n```\n');
  return { home, root, cleanup: () => { rmSync(home, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); } };
}

async function launch(world: World, firstLaunch: boolean): Promise<Ide> {
  return guardedLaunch(async (scope) => {
    const shim = makeClaudeShim(world.home);
    const app = scope.own(await electron.launch({
      args: ['.', `--user-data-dir=${join(world.home, 'userData')}`],
      env: {
        ...baseEnv(),
        HOME: world.home,
        ...(process.platform === 'win32' ? { USERPROFILE: world.home } : { SHELL: '/bin/bash' }),
        PATH: `${join(world.home, 'bin')}${delimiter}${process.env.PATH ?? ''}`,
        METAIDE_TEST_MODE: '1',
        METAIDE_CLAUDE_PERMISSION_MODE: 'bypass',
        METAIDE_DEFAULT_LAUNCH_FIRST: JSON.stringify({ argv: [shim], env: {} }),
        METAIDE_DEFAULT_LAUNCH_SUBSEQUENT: JSON.stringify({ argv: [shim, '--continue'], env: {} }),
      },
    }));
    const win = await app.firstWindow();
    const ide: Ide = { app, win, pageErrors: [] };
    win.on('pageerror', (err) => ide.pageErrors.push(err.message));
    await win.waitForLoadState('domcontentloaded');
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900); });
    if (firstLaunch) {
      await win.evaluate(async (path: string) => {
        await (window as unknown as { api: Api }).api.invoke('roots:add', { path });
      }, world.root);
    }
    await expect(win.getByTestId('settings-open')).toBeVisible({ timeout: 15000 });
    return ide;
  });
}

/** Seeds localStorage, then reloads so the pre-paint theme read sees it. */
async function seed(win: Page, entries: Record<string, string>): Promise<void> {
  await win.evaluate((e) => {
    localStorage.clear();
    for (const [k, v] of Object.entries(e)) localStorage.setItem(k, v);
  }, entries);
  await win.reload();
  await win.waitForLoadState('domcontentloaded');
  await expect(win.getByTestId('settings-open')).toBeVisible({ timeout: 15000 });
}

const accentHex = async (win: Page): Promise<string> => toHex(await tokenColour(win, '--accent'));
const tokenHex = async (win: Page, name: `--${string}`): Promise<string> => toHex(await tokenColour(win, name));

/** Accent value the plan table holds for `family` / `accent` in `mode`. */
function expected(family: ThemeFamily, accent: string, mode: 'dark' | 'light'): string {
  const row = (ACCENT_TABLE[family] as Record<string, Record<'dark' | 'light', { accent: string }>>)[accent];
  if (!row) throw new Error(`no table row ${family}/${accent}`);
  return row[mode].accent.toLowerCase();
}

const picker = (win: Page) => win.getByTestId(SETTINGS_TAB_TESTIDS.accentPicker);
const option = (win: Page, id: string) => win.getByTestId(SETTINGS_TAB_TESTIDS.accentOption(id));

async function checkedAccent(win: Page): Promise<string | null> {
  return picker(win).locator('[role="radio"][aria-checked="true"]').getAttribute('data-accent-id');
}

async function chooseFamily(win: Page, family: ThemeFamily): Promise<void> {
  await openSettingsTab(win, 'Appearance');
  await win.getByTestId(SETTINGS_TAB_TESTIDS.themeCard(family)).click();
  await expect(win.locator('html')).toHaveAttribute('data-palette', family);
}

async function chooseMode(win: Page, mode: 'Light' | 'Dark' | 'System'): Promise<void> {
  await openSettingsTab(win, 'Appearance');
  const name = mode === 'System' ? /^System/ : mode;
  await settingsDialog(win).getByRole('radio', { name, ...(mode === 'System' ? {} : { exact: true }) }).click();
  if (mode !== 'System') await expect(win.locator('html')).toHaveAttribute('data-theme', mode.toLowerCase());
}

async function storedAccentKeys(win: Page): Promise<string[]> {
  return win.evaluate((prefix) => Object.keys(localStorage).filter((k) => k.startsWith(prefix)), ACCENT_PREFIX);
}

/** Installs a recorder of every localStorage write; returns a reader of the recorded keys. */
async function recordStorageWrites(win: Page): Promise<() => Promise<string[]>> {
  await win.evaluate(() => {
    const w = window as unknown as { __writes?: string[] };
    w.__writes = [];
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function patched(this: Storage, key: string, value: string) {
      w.__writes!.push(key);
      return original.call(this, key, value);
    };
  });
  return () => win.evaluate(() => (window as unknown as { __writes?: string[] }).__writes ?? []);
}

/** The first visible xterm's live theme, found through the React fiber (same route as terminal-probe.ts). */
async function xtermTheme(win: Page, stash?: string): Promise<{ foreground: string; cursor: string; red: string; same: boolean | null }> {
  return win.evaluate((stashKey) => {
    type Hook = { memoizedState: unknown; next: Hook | null };
    type Fiber = { tag: number; memoizedState: unknown; return: Fiber | null };
    type Term = { options: { theme?: Record<string, string> }; buffer: unknown; getSelection: unknown };
    const node = Array.from(document.querySelectorAll<HTMLElement>('.xterm')).find((n) => n.offsetParent !== null);
    if (!node) throw new Error('no visible xterm');
    let el: HTMLElement | null = node;
    let fiber: Fiber | null = null;
    while (el && !fiber) {
      const key = Object.keys(el).find((n) => n.startsWith('__reactFiber$'));
      if (key) fiber = (el as unknown as Record<string, Fiber>)[key] ?? null;
      el = el.parentElement;
    }
    let term: Term | null = null;
    for (let cur = fiber; cur && !term; cur = cur.return) {
      if (cur.tag !== 0) continue;
      for (let h = cur.memoizedState as Hook | null; h; h = h.next) {
        const ref = h.memoizedState as { current?: unknown } | null;
        const c = ref && typeof ref === 'object' && 'current' in ref ? (ref.current as Term | null) : null;
        if (c && typeof c === 'object' && 'buffer' in c && typeof c.getSelection === 'function') { term = c; break; }
      }
    }
    if (!term) throw new Error('xterm ref not discoverable');
    const theme = term.options.theme ?? {};
    const w = window as unknown as Record<string, unknown>;
    let same: boolean | null = null;
    if (stashKey) {
      if (w[stashKey] === undefined) w[stashKey] = theme;
      else same = w[stashKey] === theme;
    }
    return { foreground: theme.foreground ?? '', cursor: theme.cursor ?? '', red: theme.red ?? '', same };
  }, stash);
}

test.describe('accent picker (shared app)', () => {
  test.describe.configure({ mode: 'serial' });
  let world: World;
  let ide: Ide;

  test.beforeAll(async () => {
    world = makeWorld();
    ide = await launch(world, true);
  });
  test.afterAll(async () => {
    if (ide) await closeApp(ide.app);
    world.cleanup();
  });
  test.beforeEach(async () => {
    await ide.win.emulateMedia({ colorScheme: 'dark' });
    ide.pageErrors.length = 0;
  });

  test('AC16: accent group is a radiogroup "Accent" with 6 to 8 named radios, arrows move and select, Tab leaves, selection is not colour-only', async () => {
    const { win } = ide;
    await seed(win, { [THEME_STORAGE_KEYS.family]: 'nord', [THEME_STORAGE_KEYS.mode]: 'dark' });
    await openSettingsTab(win, 'Appearance');
    const group = settingsDialog(win).getByRole('radiogroup', { name: 'Accent' });
    await expect(group).toBeVisible();
    const radios = group.getByRole('radio');
    const count = await radios.count();
    expect(count).toBeGreaterThanOrEqual(6);
    expect(count).toBeLessThanOrEqual(8);
    expect(count).toBe(ACCENT_IDS.nord.length);
    for (const id of ACCENT_IDS.nord) {
      await expect(group.getByRole('radio', { name: ACCENT_LABELS[id], exact: true })).toBeVisible();
    }
    // Swatch shows the effective-mode value (dark Frost).
    const swatch = option(win, 'frost').locator('[data-swatch]');
    await expect.poll(() => swatch.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(
      await win.evaluate((hex) => { const p = document.createElement('i'); p.style.color = hex; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; }, expected('nord', 'frost', 'dark')),
    );

    // Selection marker other than colour: the checked swatch holds a glyph, an unchecked one does not.
    await expect(option(win, 'frost')).toHaveAttribute('aria-checked', 'true');
    await expect(option(win, 'frost').locator('svg')).toHaveCount(1);
    await expect(option(win, 'frost-teal').locator('svg')).toHaveCount(0);

    // Arrow keys move the selection and select.
    await option(win, 'frost').focus();
    await win.keyboard.press('ArrowRight');
    await expect(option(win, 'frost-teal')).toHaveAttribute('aria-checked', 'true');
    await expect(option(win, 'frost-teal')).toBeFocused();
    await expect(option(win, 'frost')).toHaveAttribute('aria-checked', 'false');
    await expect.poll(() => accentHex(win)).toBe(expected('nord', 'frost-teal', 'dark'));
    await win.keyboard.press('ArrowLeft');
    await expect(option(win, 'frost')).toHaveAttribute('aria-checked', 'true');

    // Tab leaves the group (roving tabindex: the other radios are not tab stops).
    await win.keyboard.press('Tab');
    const inside = await win.evaluate(() => !!document.activeElement?.closest('[data-testid="accent-picker"]'));
    expect(inside, 'Tab must leave the accent group').toBe(false);
    await win.keyboard.press('Shift+Tab');
    await expect(option(win, 'frost')).toBeFocused();
  });

  test('AC18: picking Aurora Orange on Nord recolours accent tokens live; danger, hue and terminal tokens do not move', async () => {
    const { win } = ide;
    await seed(win, { [THEME_STORAGE_KEYS.family]: 'nord', [THEME_STORAGE_KEYS.mode]: 'dark' });
    await openSettingsTab(win, 'Appearance');
    const names = ['--accent', '--accent-soft', '--accent-soft-text', '--pane-ring', '--accent-mark', '--accent-label', '--focus-outline'] as const;
    const semantic = ['--danger', '--hue-orange-default', '--hue-green-default', '--agent-idle', '--agent-blocked', '--term-fg', '--term-cursor'] as const;
    const read = async (list: readonly `--${string}`[]) => Object.fromEntries(await Promise.all(list.map(async (n) => [n, await win.evaluate((x) => getComputedStyle(document.querySelector('[data-chrome-root]') ?? document.documentElement).getPropertyValue(x).trim(), n)] as const)));
    await expect.poll(() => accentHex(win)).toBe(expected('nord', 'frost', 'dark'));
    const accentBefore = await read(names);
    const semBefore = await read(semantic);
    for (const [n, v] of Object.entries(semBefore)) expect(v, `positive control: ${n} must exist`).not.toBe('');

    await option(win, 'aurora-orange').click();
    await expect(option(win, 'aurora-orange')).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => accentHex(win)).toBe(expected('nord', 'aurora-orange', 'dark'));
    expect(expected('nord', 'aurora-orange', 'dark')).not.toBe(expected('nord', 'frost', 'dark'));
    await expect(win.locator('html')).toHaveAttribute('data-palette', 'nord');
    const accentAfter = await read(names);
    for (const n of names) expect(accentAfter[n], `${n} should follow the accent`).not.toBe(accentBefore[n]);
    expect(await read(semantic)).toEqual(semBefore);
    expect(await tokenHex(win, '--focus-outline')).not.toBe(await tokenHex(win, '--bg'));

    // Stored per family, as an explicit pick.
    expect(await win.evaluate((k) => localStorage.getItem(k), accentStorageKey('nord'))).toBe('aurora-orange');
    expect(ide.pageErrors).toEqual([]);
  });

  // Runs on Tokyo Night: Mermaid cannot render on Nord dark today (theme-families.spec.ts AC14 reports that app bug).
  test('AC22: an accent change leaves the xterm theme object untouched, a family change replaces it, and Mermaid re-renders on the accent change', async () => {
    const { win } = ide;
    await seed(win, { [THEME_STORAGE_KEYS.family]: 'tokyonight', [THEME_STORAGE_KEYS.mode]: 'dark' });
    await openProject(win, PROJECT);
    const stash = '__e3cTheme';
    const termBefore = await xtermTheme(win, stash);
    expect(termBefore.foreground).not.toBe('');

    // Terminals first: the shell tab is on screen, the diagram is opened afterwards (leaving the Files tab unmounts the preview).
    await openSettingsTab(win, 'Appearance');
    await option(win, 'orange').click();
    await expect.poll(() => accentHex(win)).toBe(expected('tokyonight', 'orange', 'dark'));
    const termAfter = await xtermTheme(win, stash);
    expect(termAfter.same, 'accent change must not assign a new terminal theme').toBe(true);
    expect({ ...termAfter, same: null }).toEqual({ ...termBefore, same: null });
    await win.getByTestId('settings-done').click();

    // Mermaid: open the diagram, then change the accent again with the preview mounted.
    await win.getByRole('button', { name: 'Files', exact: true }).click();
    await win.getByTestId('file-entry').filter({ has: win.getByText('diagram.md', { exact: true }) }).click();
    const preview = win.getByTestId(MARKDOWN_PREVIEW_TESTID);
    await expect(preview).toBeVisible({ timeout: 10000 });
    const output = preview.locator(`.${MERMAID_OUTPUT_CLASS} svg`);
    await expect(output).toHaveCount(1, { timeout: 20000 });
    await expect(preview.locator(`[${MERMAID_STATE_ATTR}="rendered"]`)).toHaveCount(1, { timeout: 20000 });
    const svgHtml = () => output.first().evaluate((n) => n.outerHTML).catch(() => '');
    const diagramBefore = await svgHtml();
    expect(diagramBefore.length, 'positive control: a diagram was rendered').toBeGreaterThan(0);

    await openSettingsTab(win, 'Appearance');
    await option(win, 'red').click();
    await expect.poll(() => accentHex(win)).toBe(expected('tokyonight', 'red', 'dark'));
    await win.getByTestId('settings-done').click();
    await expect.poll(svgHtml, { timeout: 15000, message: 'diagram must re-render on accent change' }).not.toBe(diagramBefore);
    await expect(preview.locator(`[${MERMAID_STATE_ATTR}="rendered"]`)).toHaveCount(1, { timeout: 20000 });

    // Positive control: a family change does re-theme the same terminal probe.
    await win.getByRole('button', { name: 'Shell', exact: true }).click();
    await chooseFamily(win, 'default');
    await expect.poll(async () => (await xtermTheme(win, stash)).same).toBe(false);
    expect((await xtermTheme(win)).foreground).not.toBe(termBefore.foreground);
  });

  test('AC19: each family remembers its own accent (Nord Aurora Orange, Tokyo Night default Blue, back to Nord)', async () => {
    const { win } = ide;
    await seed(win, { [THEME_STORAGE_KEYS.family]: 'nord', [THEME_STORAGE_KEYS.mode]: 'dark' });
    await openSettingsTab(win, 'Appearance');
    await option(win, 'aurora-orange').click();
    await expect.poll(() => accentHex(win)).toBe(expected('nord', 'aurora-orange', 'dark'));

    await chooseFamily(win, 'tokyonight');
    await expect(option(win, 'blue')).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => accentHex(win)).toBe(expected('tokyonight', 'blue', 'dark'));
    expect(await storedAccentKeys(win)).toEqual([accentStorageKey('nord')]);

    await chooseFamily(win, 'nord');
    await expect(option(win, 'aurora-orange')).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => accentHex(win)).toBe(expected('nord', 'aurora-orange', 'dark'));
  });

  test('AC19: an accent change reaches an open popout window live', async () => {
    const { app, win } = ide;
    await seed(win, { [THEME_STORAGE_KEYS.family]: 'nord', [THEME_STORAGE_KEYS.mode]: 'dark' });
    await openProject(win, PROJECT);
    const [popout] = await Promise.all([app.waitForEvent('window'), win.getByTestId('popout-shell').click()]);
    try {
      await popout.waitForLoadState('domcontentloaded');
      await expect.poll(() => accentHex(popout)).toBe(expected('nord', 'frost', 'dark'));
      await openSettingsTab(win, 'Appearance');
      await option(win, 'aurora-purple').click();
      await expect.poll(() => accentHex(popout), { timeout: 10000 }).toBe(expected('nord', 'aurora-purple', 'dark'));
      await expect.poll(() => accentHex(win)).toBe(expected('nord', 'aurora-purple', 'dark'));
    } finally {
      await popout.close().catch(() => undefined);
    }
  });

  test('AC23: with no accent stored, every existing family paints today\'s accent and the picker shows the default checked', async () => {
    const { win } = ide;
    const cases: Array<[ThemeFamily, 'dark' | 'light', string, string]> = [
      ['default', 'dark', '#3b82f6', 'blue'],
      ['default', 'light', '#2563eb', 'blue'],
      ['catppuccin', 'dark', '#89b4fa', 'blue'],
      ['catppuccin', 'light', '#1e66f5', 'blue'],
      ['rose-pine', 'dark', '#c4a7e7', 'iris'],
      ['rose-pine', 'light', '#286983', 'pine'],
    ];
    for (const [family, mode, hex, checked] of cases) {
      await seed(win, { [THEME_STORAGE_KEYS.family]: family, [THEME_STORAGE_KEYS.mode]: mode });
      await expect(win.locator('html')).toHaveAttribute('data-palette', family);
      expect(await accentHex(win), `${family} ${mode}`).toBe(hex);
      await openSettingsTab(win, 'Appearance');
      expect(await checkedAccent(win), `${family} ${mode} picker`).toBe(checked);
      expect(await storedAccentKeys(win), 'viewing the picker writes nothing').toEqual([]);
    }
  });

  test('AC21: a junk, injection-shaped or cross-family stored accent falls back to the default, with no error and no style injection', async () => {
    const { win } = ide;
    const junk = ['red; background:url(x)', '', 'iris', '"><img src=x onerror=1>'];
    for (const value of junk) {
      await seed(win, {
        [THEME_STORAGE_KEYS.family]: 'nord',
        [THEME_STORAGE_KEYS.mode]: 'dark',
        [accentStorageKey('nord')]: value,
      });
      expect(await accentHex(win), `stored ${JSON.stringify(value)}`).toBe(expected('nord', 'frost', 'dark'));
      const inline = await win.evaluate(() => document.documentElement.getAttribute('style') ?? '');
      expect(inline).not.toContain('url(');
      await openSettingsTab(win, 'Appearance');
      expect(await checkedAccent(win)).toBe('frost');
      await expect(win.getByRole('alert')).toHaveCount(0);
    }
    expect(ide.pageErrors).toEqual([]);
    // Positive control: a valid stored value is honoured by the same path.
    await seed(win, {
      [THEME_STORAGE_KEYS.family]: 'nord',
      [THEME_STORAGE_KEYS.mode]: 'dark',
      [accentStorageKey('nord')]: 'aurora-orange',
    });
    expect(await accentHex(win)).toBe(expected('nord', 'aurora-orange', 'dark'));
  });

  test('AC24: Rose Pine never picked shows Pine in light and Iris in dark live under System, and writes no accent key', async () => {
    const { win } = ide;
    await win.emulateMedia({ colorScheme: 'light' });
    await seed(win, { [THEME_STORAGE_KEYS.family]: 'rose-pine', [THEME_STORAGE_KEYS.mode]: 'system' });
    expect(await storedAccentKeys(win)).toEqual([]);
    const writes = await recordStorageWrites(win);
    expect(await accentHex(win)).toBe('#286983');
    await openSettingsTab(win, 'Appearance');
    await expect(option(win, 'pine')).toHaveAttribute('aria-checked', 'true');

    await win.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => accentHex(win)).toBe('#c4a7e7');
    await expect(option(win, 'iris')).toHaveAttribute('aria-checked', 'true');
    await win.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => accentHex(win)).toBe('#286983');
    await expect(option(win, 'pine')).toHaveAttribute('aria-checked', 'true');

    // Mode changes through the control also write no accent.
    await chooseMode(win, 'Dark');
    await expect.poll(() => accentHex(win)).toBe('#c4a7e7');
    await chooseMode(win, 'Light');
    await expect.poll(() => accentHex(win)).toBe('#286983');

    const recorded = await writes();
    expect(recorded, 'positive control: the recorder sees the mode write').toContain(THEME_STORAGE_KEYS.mode);
    expect(recorded.filter((k) => k.startsWith(ACCENT_PREFIX))).toEqual([]);
    expect(await storedAccentKeys(win)).toEqual([]);
  });

  test('AC25: an explicit Iris pick in dark applies in light with Iris\'s light value, and is stored', async () => {
    const { win } = ide;
    await seed(win, { [THEME_STORAGE_KEYS.family]: 'rose-pine', [THEME_STORAGE_KEYS.mode]: 'dark' });
    await openSettingsTab(win, 'Appearance');
    await option(win, 'iris').click();
    await expect.poll(() => accentHex(win)).toBe('#c4a7e7');
    expect(await win.evaluate((k) => localStorage.getItem(k), accentStorageKey('rose-pine'))).toBe('iris');
    await chooseMode(win, 'Light');
    await expect.poll(() => accentHex(win)).toBe(expected('rose-pine', 'iris', 'light'));
    expect(expected('rose-pine', 'iris', 'light')).not.toBe(expected('rose-pine', 'pine', 'light'));
    expect(await accentHex(win), 'must not fall back to Pine').not.toBe('#286983');
    await expect(option(win, 'iris')).toHaveAttribute('aria-checked', 'true');
  });
});

test.describe('accent picker (restart)', () => {
  test('AC19/AC25: an explicit Iris pick on Rose Pine and a Nord Aurora Orange pick survive an app restart in both modes', async () => {
    const world = makeWorld();
    let ide: Ide | undefined;
    try {
      ide = await launch(world, true);
      await seed(ide.win, { [THEME_STORAGE_KEYS.family]: 'rose-pine', [THEME_STORAGE_KEYS.mode]: 'dark' });
      await openSettingsTab(ide.win, 'Appearance');
      await option(ide.win, 'iris').click();
      await chooseFamily(ide.win, 'nord');
      await option(ide.win, 'aurora-orange').click();
      await chooseFamily(ide.win, 'rose-pine');
      await expect.poll(() => accentHex(ide!.win)).toBe('#c4a7e7');
      await chooseMode(ide.win, 'Light');
      await expect.poll(() => accentHex(ide!.win)).toBe(expected('rose-pine', 'iris', 'light'));
      await closeApp(ide.app);
      ide = undefined;

      ide = await launch(world, false);
      const { win } = ide;
      await expect(win.locator('html')).toHaveAttribute('data-palette', 'rose-pine');
      await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
      expect(await accentHex(win), 'Iris light after restart').toBe(expected('rose-pine', 'iris', 'light'));
      await openSettingsTab(win, 'Appearance');
      await expect(option(win, 'iris')).toHaveAttribute('aria-checked', 'true');
      await chooseMode(win, 'Dark');
      await expect.poll(() => accentHex(win)).toBe('#c4a7e7');
      await chooseFamily(win, 'nord');
      await expect(option(win, 'aurora-orange')).toHaveAttribute('aria-checked', 'true');
      await expect.poll(() => accentHex(win)).toBe(expected('nord', 'aurora-orange', 'dark'));
      await expect(settingsDialog(win)).toBeVisible();
      // Reopened dialog still lists the card for the family under test.
      await expect(win.getByTestId(SETTINGS_TAB_TESTIDS.themeCard('nord'))).toContainText(FAMILY_LABELS.nord);
    } finally {
      if (ide) await closeApp(ide.app);
      world.cleanup();
    }
  });

  test('AC24: Rose Pine never picked stays never picked across a restart (no accent key written) and still shows Pine in light', async () => {
    const world = makeWorld();
    let ide: Ide | undefined;
    try {
      ide = await launch(world, true);
      await ide.win.emulateMedia({ colorScheme: 'light' });
      await seed(ide.win, { [THEME_STORAGE_KEYS.family]: 'rose-pine', [THEME_STORAGE_KEYS.mode]: 'system' });
      await openSettings(ide.win);
      await openSettingsTab(ide.win, 'Appearance');
      await closeApp(ide.app);
      ide = await launch(world, false);
      expect(await storedAccentKeys(ide.win)).toEqual([]);
      const dark = await ide.win.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
      expect(await accentHex(ide.win)).toBe(dark ? '#c4a7e7' : '#286983');
    } finally {
      if (ide) await closeApp(ide.app);
      world.cleanup();
    }
  });
});
