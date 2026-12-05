/**
 * Shared Settings navigation for e2e specs (plan S9): open the dialog, switch tabs by their nav
 * label (tolerating the ", unsaved changes" suffix), and find a labelled section region.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export function settingsDialog(win: Page): Locator {
  return win.getByRole('dialog', { name: 'Settings' });
}

export function settingsNav(win: Page): Locator {
  return settingsDialog(win).getByRole('navigation', { name: 'Settings sections' });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Opens Settings from the activity bar and waits for the dialog. */
export async function openSettings(win: Page): Promise<Locator> {
  await win.getByTestId('settings-open').click();
  const dialog = settingsDialog(win);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The nav button for `label`, under either accessible name (plain or with the unsaved marker). */
export function settingsTabButton(win: Page, label: string): Locator {
  return settingsNav(win).getByRole('button', { name: new RegExp(`^${escapeRegExp(label)}(, unsaved changes)?$`) });
}

/** Opens Settings if needed, then switches to the tab named `label` and waits for it to be current. */
export async function openSettingsTab(win: Page, label: string): Promise<Locator> {
  const dialog = settingsDialog(win);
  if (!(await dialog.isVisible())) await openSettings(win);
  const button = settingsTabButton(win, label);
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
  return dialog;
}

/** A section region inside the Settings dialog, by its heading. */
export function settingsRegion(win: Page, name: string): Locator {
  return settingsDialog(win).getByRole('region', { name });
}
