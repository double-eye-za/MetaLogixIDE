/** Builds the native application menu from the pure per-platform template in `menu-template.ts`. */
import { BrowserWindow, Menu } from 'electron';
import type { BaseWindow } from 'electron';
import { buildMenuTemplate } from './menu-template';

/** Target window for a menu action — the clicked one when it's a BrowserWindow, else the main window. */
function targetWebContents(win: BaseWindow | undefined, fallback: BrowserWindow | null) {
  if (win && 'webContents' in win) return (win as unknown as BrowserWindow).webContents;
  return fallback?.webContents ?? null;
}

/** The app menu for the running platform; `mainWindow` is the fallback event target. */
export function buildAppMenu(mainWindow: BrowserWindow | null): Menu {
  return Menu.buildFromTemplate(buildMenuTemplate(process.platform === 'darwin', {
    onSendProjectToPeer: (win) => {
      const wc = targetWebContents(win, mainWindow);
      wc?.send('menu:send-project-to-peer', {});
    },
  }));
}
