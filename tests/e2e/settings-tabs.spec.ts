/**
 * Settings tabs (docs/specs/2026-12-03-1710-settings-tabs-themes.md, AC1 AC2 AC4 AC5 AC6 AC7 AC8;
 * plan E3-1). Real Electron, real React, nothing mocked except one rejecting `shells:launch` handler
 * to provoke the launch-failure toast.
 *
 * Scenario ids ("T1".."T9") are this file's own labels, not the spec's AC numbers.
 *
 * Authored against the setup contracts: nav labels from SETTINGS_NAV_ITEMS, test ids from
 * settings-tabs-contract.ts, theme-contract.ts, frosted-chrome-contract.ts, agent-chat-contract.ts
 * and font-contract.ts. Windows is out of scope (spec Non-goals); frost cases run on macOS and Linux.
 */
import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { SETTINGS_NAV_ITEMS } from '../../src/renderer/components/settings/nav-icons';
import { SETTINGS_TAB_COPY, SETTINGS_TAB_TESTIDS } from '../../src/renderer/components/settings/settings-tabs-contract';
import { THEME_FAMILY_IDS } from '../../src/renderer/theme/theme-contract';
import { FROSTED_GLASS_COPY, FROSTED_GLASS_TESTIDS } from '../../src/renderer/frosted-chrome-contract';
import { AGENT_CHAT_TESTIDS } from '../../src/renderer/agent-chat-contract';
import { FONT_TEST_IDS } from '../../src/renderer/fonts/font-contract';
import { ENV_TESTIDS } from '../../src/renderer/project-env-copy';
import { PROJECT_SETTINGS_TESTIDS } from '../../src/renderer/project-settings-contract';
import { PALETTE_COPY, PALETTE_TESTIDS } from '../../src/renderer/command-palette-contract';
import { launch, projectRow, type Launched } from './helpers/focus';
import { openSettings, openSettingsTab, settingsDialog, settingsTabButton } from './helpers/settings-nav';

type Api = { invoke: (c: string, r: unknown) => Promise<unknown> };

const FROST_PLATFORM = process.platform === 'darwin' || process.platform === 'linux';
const TAB_LABELS = SETTINGS_NAV_ITEMS.map((i) => i.label);
const MOD_COMMA = 'ControlOrMeta+,';

async function withApp(fn: (l: Launched) => Promise<void>): Promise<void> {
  const l = await launch(['alpha']);
  try {
    await fn(l);
  } finally {
    await l.app.close();
    l.cleanup();
  }
}

async function closeSettings(win: Page): Promise<void> {
  await win.getByTestId('settings-done').click();
  await expect(win.getByTestId('settings-modal')).toHaveCount(0);
}

/** The label of the one nav item carrying aria-current="page" (asserts there is exactly one). */
async function currentTab(win: Page): Promise<string> {
  const current = settingsDialog(win).getByRole('navigation', { name: 'Settings sections' }).locator('[aria-current="page"]');
  await expect(current, 'exactly one nav item is current').toHaveCount(1);
  const name = (await current.getAttribute('aria-label')) ?? (await current.innerText());
  return name.replace(/, unsaved changes$/, '').trim();
}

async function storedSetting(win: Page, key: string): Promise<unknown> {
  return win.evaluate(async (k: string) => {
    const r = (await (window as unknown as { api: Api }).api.invoke('settings:get', { key: k })) as { value: unknown };
    return r.value;
  }, key);
}

async function failIpc(app: ElectronApplication, channel: string, message: string): Promise<void> {
  await app.evaluate(({ ipcMain }, a: { channel: string; message: string }) => {
    ipcMain.removeHandler(a.channel);
    ipcMain.handle(a.channel, async () => { throw new Error(a.message); });
  }, { channel, message });
}

async function setContentSize(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, s: { width: number; height: number }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    // The main window's minimum size is 1024x640 (src/main/index.ts); lift it so the spec's 900x600 window is reachable.
    w.setMinimumSize(1, 1);
    w.setContentSize(s.width, s.height);
  }, { width, height });
}

/* ───────────────────────── T1: nav order, icons, aria-current (AC1) ───────────────────────── */

test('T1 (AC1): the nav lists the ten tabs in spec order, each with an icon and a label, one aria-current', async () => {
  await withApp(async ({ win }) => {
    // Positive control: the contract itself holds the order the spec names.
    expect(TAB_LABELS).toEqual([
      'General', 'Appearance', 'Terminal', 'Agents', 'Notifications',
      'Root directories', 'Launch commands', 'Environment', 'Metaproject', 'P2P',
    ]);
    const dialog = await openSettings(win);
    const buttons = dialog.getByRole('navigation', { name: 'Settings sections' }).getByRole('button');
    await expect(buttons).toHaveCount(10);
    const names = (await buttons.evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim())))
      .map((n) => n.replace(/, unsaved changes$/, ''));
    expect(names, 'nav order').toEqual(TAB_LABELS);

    // Every item has exactly one inline icon and visible text; icons are all different shapes.
    const icons = await buttons.evaluateAll((els) => els.map((e) => ({
      svgs: e.querySelectorAll('svg').length,
      text: (e.textContent ?? '').trim(),
      shape: e.querySelector('svg')?.innerHTML ?? '',
    })));
    for (const [i, icon] of icons.entries()) {
      expect(icon.svgs, `${TAB_LABELS[i]} has one icon`).toBe(1);
      expect(icon.text.length, `${TAB_LABELS[i]} has a text label`).toBeGreaterThan(0);
      expect(icon.shape.length, `${TAB_LABELS[i]} icon is not empty`).toBeGreaterThan(0);
    }
    expect(new Set(icons.map((i) => i.shape)).size, 'every tab has its own glyph').toBe(10);

    // aria-current follows the click, one at a time.
    for (const label of TAB_LABELS) {
      await settingsTabButton(win, label).click();
      expect(await currentTab(win)).toBe(label);
      for (const other of TAB_LABELS.filter((l) => l !== label)) {
        await expect(settingsTabButton(win, other), `${other} is not current while ${label} is`).not.toHaveAttribute('aria-current', 'page');
      }
    }
  });
});

/* ───────────────────── T2: every control in exactly one tab (AC2) ───────────────────── */

interface Owned { readonly name: string; readonly tab: string; readonly find: (d: Locator) => Locator; readonly enabled?: boolean }

const byId = (id: string) => (d: Locator) => d.getByTestId(id);
const spin = (name: string) => (d: Locator) => d.getByRole('spinbutton', { name, exact: true });
const group = (name: string) => (d: Locator) => d.getByRole('radiogroup', { name, exact: true });

const CONTROLS: readonly Owned[] = [
  // General
  { name: 'Show the status bar', tab: 'General', find: byId('show-status-bar-toggle') },
  { name: 'Show ports in the status bar', tab: 'General', find: byId('show-status-bar-ports-toggle') },
  { name: 'Keep-alive cap', tab: 'General', find: (d) => d.getByLabel('Keep-alive cap', { exact: true }) },
  { name: 'Root scan depth', tab: 'General', find: (d) => d.getByLabel('Root scan depth', { exact: true }) },
  { name: 'Max watched paths', tab: 'General', find: (d) => d.getByLabel('Max watched paths', { exact: true }) },
  // Appearance
  ...THEME_FAMILY_IDS.map((f): Owned => ({ name: `theme card ${f}`, tab: 'Appearance', find: byId(SETTINGS_TAB_TESTIDS.themeCard(f)) })),
  { name: 'Accent picker', tab: 'Appearance', find: byId(SETTINGS_TAB_TESTIDS.accentPicker) },
  { name: 'Mode', tab: 'Appearance', find: group('Mode') },
  { name: 'Window opacity', tab: 'Appearance', find: byId('window-opacity-slider') },
  { name: 'UI font input', tab: 'Appearance', find: byId(FONT_TEST_IDS.uiInput) },
  { name: 'font hint (Appearance copy)', tab: 'Appearance', find: byId(SETTINGS_TAB_TESTIDS.fontHintAppearance) },
  ...(FROST_PLATFORM ? [
    { name: 'Frosted glass group', tab: 'Appearance', find: byId(FROSTED_GLASS_TESTIDS.group) },
    { name: 'Frosted chrome', tab: 'Appearance', find: byId(FROSTED_GLASS_TESTIDS.frostChrome) },
    { name: 'Chrome frost', tab: 'Appearance', find: byId(FROSTED_GLASS_TESTIDS.chromeFrost) },
  ] satisfies Owned[] : []),
  // Terminal
  { name: 'Terminal engine', tab: 'Terminal', find: group('Terminal engine') },
  { name: 'Terminal font input', tab: 'Terminal', find: byId(FONT_TEST_IDS.terminalInput) },
  { name: 'font hint (Terminal copy)', tab: 'Terminal', find: byId(SETTINGS_TAB_TESTIDS.fontHintTerminal) },
  { name: 'Terminal font size', tab: 'Terminal', find: byId(FONT_TEST_IDS.terminalSizeInput) },
  { name: 'Terminal font weight', tab: 'Terminal', find: byId(FONT_TEST_IDS.terminalWeightSelect) },
  { name: 'Terminal bold weight', tab: 'Terminal', find: byId(FONT_TEST_IDS.terminalBoldSelect) },
  { name: 'Terminal horizontal padding', tab: 'Terminal', find: spin('Terminal horizontal padding') },
  { name: 'Terminal vertical padding', tab: 'Terminal', find: spin('Terminal vertical padding') },
  ...(FROST_PLATFORM ? [
    { name: 'Terminal frost', tab: 'Terminal', find: byId(FROSTED_GLASS_TESTIDS.terminalFrost) },
  ] satisfies Owned[] : []),
  // Agents
  { name: 'Agent chat switch', tab: 'Agents', find: byId(AGENT_CHAT_TESTIDS.ideToggle) },
  { name: 'Record agent activity', tab: 'Agents', find: byId('activity-log-toggle') },
  // Notifications
  { name: 'When Claude needs input', tab: 'Notifications', find: byId('notify-needs-input-toggle') },
  { name: 'When Claude finishes', tab: 'Notifications', find: byId('notify-finished-toggle') },
];

test('T2 (AC2): every listed control appears in its tab and in no other tab', async () => {
  await withApp(async ({ win }) => {
    const dialog = await openSettings(win);
    // owners[control] -> tab -> match count
    const seen = new Map<string, Map<string, number>>(CONTROLS.map((c) => [c.name, new Map<string, number>()]));
    for (const tab of TAB_LABELS) {
      await openSettingsTab(win, tab);
      for (const c of CONTROLS) seen.get(c.name)!.set(tab, await c.find(dialog).count());
    }
    for (const c of CONTROLS) {
      const counts = seen.get(c.name)!;
      expect(counts.get(c.tab), `${c.name} is in ${c.tab}`).toBeGreaterThanOrEqual(1);
      const elsewhere = TAB_LABELS.filter((t) => t !== c.tab && (counts.get(t) ?? 0) > 0);
      expect(elsewhere, `${c.name} appears in no tab other than ${c.tab}`).toEqual([]);
    }
    // Positive control for the scan itself: a control that belongs nowhere is found nowhere.
    for (const tab of TAB_LABELS) {
      await openSettingsTab(win, tab);
      await expect(dialog.getByTestId('no-such-settings-control')).toHaveCount(0);
    }
  });
});

test('T2b (AC2): the legacy five-section General layout is gone', async () => {
  await withApp(async ({ win }) => {
    const dialog = await openSettingsTab(win, 'General');
    for (const heading of ['Fonts', 'Appearance', 'Terminal', 'Notifications']) {
      await expect(dialog.getByRole('region', { name: heading, exact: true }), `General has no "${heading}" section`).toHaveCount(0);
    }
    await expect(dialog.getByTestId('activity-log-toggle')).toHaveCount(0);
    await expect(dialog.getByTestId(AGENT_CHAT_TESTIDS.ideToggle)).toHaveCount(0);
  });
});

/* ───────────────────── T3: cross-tab Terminal frost enable (AC4) ───────────────────── */

test('T3 (AC4): Terminal frost is disabled with the Appearance hint while Frosted chrome is off, then enabled after turning it on in Appearance', async () => {
  test.skip(!FROST_PLATFORM, 'Frosted glass is specified for macOS and Linux only');
  await withApp(async ({ win }) => {
    // Appearance: the group is there, Frosted chrome is off, Chrome frost is disabled with its reason,
    // and Terminal frost is not part of it any more.
    const dialog = await openSettingsTab(win, 'Appearance');
    const group = dialog.getByTestId(FROSTED_GLASS_TESTIDS.group);
    await expect(group).toBeVisible();
    const toggle = dialog.getByTestId(FROSTED_GLASS_TESTIDS.frostChrome);
    // Frosted chrome defaults to ON (FROSTED_GLASS_DEFAULTS), so switch it off first and wait for the saved value.
    if (await toggle.isChecked()) await toggle.click();
    await expect.poll(() => storedSetting(win, 'frost_chrome'), { timeout: 3000 }).toBe(false);
    await expect(toggle).not.toBeChecked();
    await expect(group.getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost)).toHaveCount(0);
    await expect(group.getByText(FROSTED_GLASS_COPY.disabledReason).first()).toBeVisible();
    for (const radio of await dialog.getByTestId(FROSTED_GLASS_TESTIDS.chromeFrost).getByRole('radio').all()) {
      await expect(radio, 'Chrome frost is disabled while Frosted chrome is off').toBeDisabled();
    }

    // Terminal: disabled, and the hint points back at Appearance > Frosted chrome.
    await openSettingsTab(win, 'Terminal');
    const terminalFrost = dialog.getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost);
    await expect(terminalFrost).toBeVisible();
    const radios = terminalFrost.getByRole('radio');
    expect(await radios.count(), 'Terminal frost offers its levels').toBeGreaterThanOrEqual(4);
    for (const radio of await radios.all()) await expect(radio).toBeDisabled();
    await expect(dialog.getByText(SETTINGS_TAB_COPY.terminalFrostDisabledHint)).toBeVisible();

    // Turn Frosted chrome on in Appearance. No restart, same app instance.
    await openSettingsTab(win, 'Appearance');
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect.poll(() => storedSetting(win, 'frost_chrome'), { timeout: 3000 }).toBe(true);

    // Back on Terminal: enabled, hint gone, and a pick is saved.
    await openSettingsTab(win, 'Terminal');
    const enabled = dialog.getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost);
    for (const radio of await enabled.getByRole('radio').all()) await expect(radio).toBeEnabled();
    await expect(dialog.getByText(SETTINGS_TAB_COPY.terminalFrostDisabledHint)).toHaveCount(0);
    await enabled.getByRole('radio', { name: FROSTED_GLASS_COPY.levels.subtle }).click();
    await expect.poll(() => storedSetting(win, 'terminal_frost_level'), { timeout: 3000 }).toBe('subtle');

    // Turning it off again disables Terminal frost again (the control tracks the setting, not first mount).
    await openSettingsTab(win, 'Appearance');
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await openSettingsTab(win, 'Terminal');
    for (const radio of await dialog.getByTestId(FROSTED_GLASS_TESTIDS.terminalFrost).getByRole('radio').all()) {
      await expect(radio).toBeDisabled();
    }
  });
});

/* ───────────────────── T4: palette "Settings: <tab>" rows (AC5) ───────────────────── */

test('T4 (AC5): the palette has one "Settings: <tab>" row per nav tab and each opens that tab', async () => {
  await withApp(async ({ win }) => {
    const root = win.getByTestId(PALETTE_TESTIDS.root);
    const input = win.getByTestId(PALETTE_TESTIDS.input);
    const open = async (query: string): Promise<void> => {
      await win.keyboard.press('ControlOrMeta+Shift+P');
      await expect(root).toBeVisible();
      await input.fill(`>${query}`);
    };

    // One row per tab, no more.
    await open(PALETTE_COPY.settingsPrefix);
    for (const label of TAB_LABELS) {
      await expect(root.getByRole('option').filter({ has: win.getByText(`${PALETTE_COPY.settingsPrefix}${label}`, { exact: true }) }), `row for ${label}`).toHaveCount(1);
    }
    await win.keyboard.press('Escape');
    await expect(root).toHaveCount(0);

    // Run every row in reverse order so a row that merely reopens the last tab cannot pass.
    for (const label of [...TAB_LABELS].reverse()) {
      const title = `${PALETTE_COPY.settingsPrefix}${label}`;
      await open(title);
      const row = root.getByRole('option').filter({ has: win.getByText(title, { exact: true }) });
      await expect(row).toHaveCount(1);
      await row.click();
      await expect(root).toHaveCount(0);
      await expect(win.getByTestId('settings-modal'), `${title} opens Settings`).toBeVisible();
      expect(await currentTab(win), `${title} opens ${label}`).toBe(label);
      await closeSettings(win);
    }
  });
});

/* ───────────────────── T5: which tab Settings opens on (AC6) ───────────────────── */

test('T5 (AC6): the first open shows General, later opens show the last tab used, by shortcut and by gear', async () => {
  await withApp(async ({ win }) => {
    await win.getByTestId('settings-open').click();
    await expect(win.getByTestId('settings-modal')).toBeVisible();
    expect(await currentTab(win), 'first open after start').toBe('General');

    await settingsTabButton(win, 'Appearance').click();
    expect(await currentTab(win)).toBe('Appearance');
    await closeSettings(win);

    await win.keyboard.press(MOD_COMMA);
    await expect(win.getByTestId('settings-modal')).toBeVisible();
    expect(await currentTab(win), 'Cmd/Ctrl+, reopens the last tab').toBe('Appearance');
    await settingsTabButton(win, 'Notifications').click();
    await closeSettings(win);

    await win.getByTestId('settings-open').click();
    await expect(win.getByTestId('settings-modal')).toBeVisible();
    expect(await currentTab(win), 'the gear reopens the last tab').toBe('Notifications');
  });
});

test('T5b (AC6): a launch failure opens Settings on Launch commands, then the last-used tab follows', async () => {
  await withApp(async ({ app, win }) => {
    await failIpc(app, 'shells:launch', 'e2e: forced launch failure');
    await projectRow(win, 'alpha').click();
    await expect(win.getByTestId('settings-modal'), 'the failure opens Settings').toBeVisible({ timeout: 10_000 });
    expect(await currentTab(win), 'launch failure lands on Launch commands').toBe('Launch commands');
    await closeSettings(win);
    // The deep link counts as "last used".
    await win.keyboard.press(MOD_COMMA);
    await expect(win.getByTestId('settings-modal')).toBeVisible();
    expect(await currentTab(win)).toBe('Launch commands');
  });
});

test('T5c (AC6): the project Environment tab link opens Settings on Environment', async () => {
  await withApp(async ({ win }) => {
    await projectRow(win, 'alpha').click();
    await expect.poll(() => win.title(), { timeout: 10_000 }).toBe('alpha — MetaLogix IDE');
    await win.getByTestId(PROJECT_SETTINGS_TESTIDS.tab).click();
    const link = win.getByTestId(ENV_TESTIDS.openAppEnv);
    await expect(link).toBeVisible();
    await expect(win.getByTestId('settings-modal')).toHaveCount(0);
    await link.click();
    await expect(win.getByTestId('settings-modal')).toBeVisible();
    const env = settingsTabButton(win, 'Environment');
    await expect(env).toHaveAttribute('aria-current', 'page');
    expect(await currentTab(win)).toBe('Environment');
  });
});

/* ───────────────────── T6/T7: layout limits (AC7) ───────────────────── */

/** Everything that would make a tab scroll sideways or spill out of the dialog, as a list of offenders. */
async function horizontalOverflow(dialog: Locator): Promise<string[]> {
  return dialog.evaluate((d) => {
    const out: string[] = [];
    const rect = d.getBoundingClientRect();
    if (d.scrollWidth > d.clientWidth + 1) out.push(`dialog scrollWidth ${d.scrollWidth} > ${d.clientWidth}`);
    for (const el of d.querySelectorAll<HTMLElement>('*')) {
      const cs = getComputedStyle(el);
      const label = `${el.tagName.toLowerCase()}${el.dataset['testid'] ? `[${el.dataset['testid']}]` : ''}.${String(el.className).slice(0, 40)}`;
      if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
        out.push(`scrolls sideways: ${label} (${el.scrollWidth} > ${el.clientWidth})`);
      }
      const r = el.getBoundingClientRect();
      if (r.width > 2 && r.height > 2 && el.checkVisibility() && r.right > rect.right + 1) {
        out.push(`spills right: ${label} (${Math.round(r.right)} > ${Math.round(rect.right)})`);
      }
    }
    return out;
  });
}

async function assertEveryTabFits(win: Page, dialog: Locator): Promise<void> {
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox, 'dialog has a box').not.toBeNull();
  for (const label of TAB_LABELS) {
    const button = settingsTabButton(win, label);
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    expect(box, `${label} nav item is laid out`).not.toBeNull();
    expect(box!.y, `${label} nav item is inside the dialog (top)`).toBeGreaterThanOrEqual(dialogBox!.y - 1);
    expect(box!.y + box!.height, `${label} nav item is inside the dialog (bottom)`).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height + 1);
    await button.click();
    await expect(button, `${label} is reachable and opens`).toHaveAttribute('aria-current', 'page');
    // Let async content (font list, engine probe) settle before measuring.
    await win.waitForTimeout(150);
    expect(await horizontalOverflow(dialog), `${label}: no horizontal scroll or spill`).toEqual([]);
  }
}

test('T6 (AC7): at the full 820x640 dialog size no tab scrolls sideways and every nav item is reachable', async () => {
  await withApp(async ({ app, win }) => {
    await setContentSize(app, 1400, 900);
    const dialog = await openSettings(win);
    // Poll: the dialog scales in on open, so an early box is mid-animation.
    await expect.poll(async () => Math.round((await dialog.boundingBox())!.width), { message: 'dialog width' }).toBe(820);
    await expect.poll(async () => Math.round((await dialog.boundingBox())!.height), { message: 'dialog height' }).toBe(640);
    await assertEveryTabFits(win, dialog);
  });
});

test('T7 (AC7): in a 900x600 window the dialog is capped at 92% and still fits every tab', async () => {
  await withApp(async ({ app, win }) => {
    await setContentSize(app, 900, 600);
    await expect.poll(() => win.evaluate(() => [window.innerWidth, window.innerHeight]), { timeout: 5000 }).toEqual([900, 600]);
    const dialog = await openSettings(win);
    const box = (await dialog.boundingBox())!;
    const inner = await win.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    expect(box.height, 'height capped at 92%').toBeLessThanOrEqual(inner.h * 0.92 + 1);
    expect(box.height, 'height is shrunk below 640 (the cap is what applies)').toBeLessThan(640);
    expect(box.width, 'width capped at 92%').toBeLessThanOrEqual(inner.w * 0.92 + 1);
    await assertEveryTabFits(win, dialog);
  });
});

/* ───────────────────── T8: unique test ids and font hints (AC8) ───────────────────── */

test('T8 (AC8): no test id repeats in the Settings DOM on any tab, and the font hint has one id per copy', async () => {
  await withApp(async ({ win }) => {
    const dialog = await openSettings(win);
    for (const label of TAB_LABELS) {
      await openSettingsTab(win, label);
      const ids = await dialog.evaluate((d) => [...d.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid') ?? ''));
      const dupes = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
      expect(dupes, `${label}: duplicated test ids`).toEqual([]);
      expect(ids.length, `${label}: the tab exposes test ids at all (guards a vacuous scan)`).toBeGreaterThan(0);

      const hints = await dialog.getByText(SETTINGS_TAB_COPY.fontHint, { exact: true }).count();
      const wantsHint = label === 'Appearance' || label === 'Terminal';
      expect(hints, `${label}: font hint copies`).toBe(wantsHint ? 1 : 0);
      const hintIds = ids.filter((id) => id === SETTINGS_TAB_TESTIDS.fontHintAppearance || id === SETTINGS_TAB_TESTIDS.fontHintTerminal);
      expect(hintIds, `${label}: font hint test ids`).toEqual(
        label === 'Appearance' ? [SETTINGS_TAB_TESTIDS.fontHintAppearance]
          : label === 'Terminal' ? [SETTINGS_TAB_TESTIDS.fontHintTerminal]
            : [],
      );
    }
    expect(SETTINGS_TAB_TESTIDS.fontHintAppearance).not.toBe(SETTINGS_TAB_TESTIDS.fontHintTerminal);

    // The two font controls keep their own distinct ids.
    await openSettingsTab(win, 'Appearance');
    await expect(dialog.getByTestId(FONT_TEST_IDS.uiInput)).toHaveCount(1);
    await expect(dialog.getByTestId(FONT_TEST_IDS.terminalInput)).toHaveCount(0);
    await openSettingsTab(win, 'Terminal');
    await expect(dialog.getByTestId(FONT_TEST_IDS.terminalInput)).toHaveCount(1);
    await expect(dialog.getByTestId(FONT_TEST_IDS.uiInput)).toHaveCount(0);
  });
});
