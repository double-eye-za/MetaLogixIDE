/**
 * "While you were away": a Claude notice raised for a shell the user is not looking at is kept in an
 * inbox (status bar bell + panel + tab marker + taskbar signals) until the user looks at that shell.
 *
 * Uses the shared Claude harness (`launch` isolates HOME *and* USERPROFILE, so the app never opens a
 * real profile). Notices are posted straight to the hook receiver with the shell's own credentials, the
 * way claude-notifications.spec.ts does. "Unfocused" is a minimized main window, which clears
 * `getFocusedWindow()` deterministically. Screenshots go to `METAIDE_SHOT_DIR` when set.
 */
import { test, expect, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  launch, projectId, openProject, sendLine, waitForShell, installNotificationSpy, notifications,
  sendAndWaitForPromptHook, hookCredentials, postRawHook, closeApp,
} from './helpers/claude-harness';

const SHOT_DIR = process.env.METAIDE_SHOT_DIR ?? join(process.cwd(), 'test-results', 'missed-notices');

/** Records `flashFrame` and `setOverlayIcon` calls on every window so the taskbar signals can be asserted. */
async function installTaskbarSpy(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as { __e2eTaskbar: string[] };
    g.__e2eTaskbar = [];
    const proto = BrowserWindow.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const flash = proto.flashFrame!;
    proto.flashFrame = function (this: unknown, on: unknown) { g.__e2eTaskbar.push(`flash:${String(on)}`); return flash.call(this, on); };
    const overlay = proto.setOverlayIcon;
    if (overlay) {
      proto.setOverlayIcon = function (this: unknown, img: unknown, desc: unknown) {
        g.__e2eTaskbar.push(`overlay:${img ? 'img' : 'none'}:${String(desc)}`);
        return overlay.call(this, img, desc);
      };
    }
  });
}

const taskbarCalls = (app: ElectronApplication): Promise<string[]> =>
  app.evaluate(() => (globalThis as unknown as { __e2eTaskbar: string[] }).__e2eTaskbar.slice());

async function focusMain(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('popout=1'));
    if (!main) throw new Error('main window unavailable');
    if (main.isMinimized()) main.restore();
    electronApp.focus({ steal: true });
    main.show();
    main.focus();
  });
  await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('popout=1'))?.isFocused() ?? false,
  ), { timeout: 3000 }).toBe(true);
}

test.describe('While you were away', () => {
  test('unseen notices collect in a bell, panel and tab marker, and clear when you open them', async () => {
    mkdirSync(SHOT_DIR, { recursive: true });
    const h = await launch(['proja', 'projb', 'projc']);
    try {
      const { win, app } = h;
      await installNotificationSpy(app);
      await installTaskbarSpy(app);

      // projc and projb each get a ready Claude shell; proja gets two so one stays out of view.
      await openProject(win, 'projc');
      const projC = await projectId(win, 'projc');
      await waitForShell(win, projC, 0, 'mock-claude ready');
      await sendAndWaitForPromptHook(win, projC, 0, 'hello');
      await openProject(win, 'projb');
      const projB = await projectId(win, 'projb');
      await waitForShell(win, projB, 0, 'mock-claude ready');
      await openProject(win, 'proja');
      const projA = await projectId(win, 'proja');
      await waitForShell(win, projA, 0, 'mock-claude ready');
      await win.getByTestId('tabbar-new-shell').click();
      await win.locator('[data-new-shell-menu]').locator('button', { hasText: 'Claude' }).first().click();
      const second = { shellIndex: 1 };
      await waitForShell(win, projA, second.shellIndex, 'mock-claude ready');
      const credsA1 = await hookCredentials(win, projA, second.shellIndex);
      const credsB = await hookCredentials(win, projB, 0);

      // Look at proja's first tab, with the window focused, so the second tab is "not viewed".
      await win.locator('[data-shell-index="0"]').first().click();
      await focusMain(app);
      await expect(win.getByTestId('missed-bell')).toHaveCount(0);

      // Needs-input for projb arrives while the window is minimized: nobody saw the pop-up.
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.minimize(); });
      await postRawHook(credsB, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Allow deploying to staging?' });
      await expect.poll(() => notifications(app), { timeout: 3000 }).toHaveLength(1);
      expect((await taskbarCalls(app)), 'taskbar flashes for an unseen notice').toContain('flash:true');
      // "Needs input" pop-ups stay up until dismissed (honoured on Windows and Linux).
      if (process.platform !== 'darwin') {
        const timeout = await app.evaluate(() => (globalThis as unknown as { __e2eNotifications: Array<{ instance: { timeoutType?: string } }> })
          .__e2eNotifications[0]!.instance.timeoutType);
        expect(timeout).toBe('never');
      }

      // Finished for projc, and needs-input on proja's second tab.
      await sendLine(win, projC, 0, '/hook-stop');
      await expect.poll(() => notifications(app), { timeout: 3000 }).toHaveLength(2);
      await focusMain(app);
      await postRawHook(credsA1, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Wants to run: npm test' });
      await expect.poll(() => notifications(app), { timeout: 3000 }).toHaveLength(3);

      // The bell counts all three, the window flashing stops on focus, and Windows gets a count overlay.
      const bell = win.getByTestId('missed-bell');
      await expect(bell).toHaveAttribute('data-count', '3');
      await expect(win.getByTestId('missed-bell-count')).toHaveText('3');
      expect(await taskbarCalls(app)).toContain('flash:false');
      if (process.platform === 'win32') {
        await expect.poll(() => taskbarCalls(app)).toContain('overlay:img:3 missed notices');
      }
      // The toolbar still holds the bell at a narrow window width.
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(900, 700); });
      await expect.poll(async () => {
        const box = await bell.boundingBox();
        return !!box && box.x >= 0 && box.x + box.width <= 900;
      }).toBe(true);
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900); });
      await win.locator('.workspace-project-actions').screenshot({ path: join(SHOT_DIR, 'toolbar-bell-count.png') });

      // The tab for the second proja shell carries the unseen marker; the viewed tab does not.
      const tab = win.locator(`[data-shell-index="${second.shellIndex}"]`).first();
      await expect(tab.getByTestId('unseen-pip')).toBeVisible();
      await expect(win.locator('[data-shell-index="0"]').first().getByTestId('unseen-pip')).toHaveCount(0);
      await tab.locator('xpath=..').screenshot({ path: join(SHOT_DIR, 'tab-unseen-marker.png') });

      // The panel lists each notice with project, tab, headline, body and age.
      await bell.click();
      const panel = win.getByTestId('missed-panel');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText('While you were away · 3');
      const rows = panel.getByTestId('missed-row');
      await expect(rows).toHaveCount(3);
      await expect(rows.filter({ hasText: 'projb' })).toContainText('Claude needs permission');
      await expect(rows.filter({ hasText: 'projb' })).toContainText('Allow deploying to staging?');
      await expect(rows.filter({ hasText: 'projc' })).toContainText('Claude finished');
      await expect(rows.filter({ hasText: 'proja' })).toContainText('Wants to run: npm test');
      await expect(rows.first()).toContainText(/just now|min ago/);
      await expect(rows.filter({ hasText: 'projb' })).toHaveAttribute('data-kind', 'needs-input');
      await expect(rows.filter({ hasText: 'projc' })).toHaveAttribute('data-kind', 'finished');
      await win.screenshot({ path: join(SHOT_DIR, 'panel-open-top.png') });

      // Clicking a row goes to that shell and clears its entry.
      await rows.filter({ hasText: 'projb' }).getByRole('button', { name: /Open shell/ }).click();
      await expect.poll(() => win.title(), { timeout: 5000 }).toBe('projb — MetaLogix IDE');
      await expect(bell).toHaveAttribute('data-count', '2');
      await expect(panel).toHaveCount(0);

      // Dismiss one from the panel, then Clear all.
      await bell.click();
      await win.getByTestId('missed-dismiss').first().click();
      await expect(bell).toHaveAttribute('data-count', '1');
      await win.getByTestId('missed-clear-all').click();
      await expect(bell).toHaveCount(0);
      await expect(win.getByTestId('unseen-pip')).toHaveCount(0);
      expect(await taskbarCalls(app)).toContain('overlay:none:');
    } finally {
      await closeApp(h.app);
      h.cleanup();
    }
  });
});
