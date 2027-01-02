import { expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({ app: { isPackaged: false, getVersion: () => '0.3.7' }, shell: { openExternal: vi.fn(async () => undefined) } }));
const updater = vi.hoisted(() => ({ on: vi.fn(), off: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn(), autoDownload: true, autoInstallOnAppQuit: false, logger: null }));
vi.mock('electron', () => electron);
vi.mock('electron-updater', () => ({ default: { autoUpdater: updater } }));

import { canInstall, installUpdates } from '@main/updates/install';
import { updateHandlers } from '@main/updates/handlers';
import type { Services } from '@main/services';

const services = (live = 0) => ({ settings: { get: () => true }, ptyManager: { liveShells: () => Array.from({ length: live }) }, updates: null }) as unknown as Services;

it('replaces itself only where that works without a signature or a package manager', () => {
  expect(canInstall('win32', {})).toBe(true);
  expect(canInstall('win32', { PORTABLE_EXECUTABLE_FILE: 'E:\\ide.exe' })).toBe(false);
  expect(canInstall('linux', { APPIMAGE: '/opt/ide.AppImage' })).toBe(true);
  expect(canInstall('linux', {})).toBe(false);
  expect(canInstall('darwin', {})).toBe(false);
});

it('leaves the network alone when it runs from its source', async () => {
  const updates = installUpdates(services(), vi.fn());
  await expect(updates.check()).resolves.toMatchObject({ phase: 'off' });
  expect(updater.checkForUpdates).not.toHaveBeenCalled();
});

it('fetches only when asked, installs on quitting and opens the page of the version it found', async () => {
  electron.app.isPackaged = true;
  vi.stubEnv('METAIDE_TEST_MODE', '1');
  try {
    const s = services();
    s.updates = installUpdates(s, vi.fn());
    updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false, updateInfo: { version: '0.3.7' } });
    await expect(s.updates.check()).resolves.toMatchObject({ phase: 'latest' });
    await updateHandlers['updates:open-page'](s, undefined as never);
    expect(electron.shell.openExternal).toHaveBeenLastCalledWith('https://github.com/double-eye-za/MetaLogixIDE/releases/latest');
    updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '0.4.0' } });
    await expect(s.updates.check()).resolves.toMatchObject({ phase: 'available', next: '0.4.0' });
    await updateHandlers['updates:open-page'](s, undefined as never);
    expect(electron.shell.openExternal).toHaveBeenLastCalledWith('https://github.com/double-eye-za/MetaLogixIDE/releases/tag/v0.4.0');
    expect(updater).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: true });
    updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '../../evil' } });
    await s.updates.check();
    await updateHandlers['updates:open-page'](s, undefined as never);
    expect(electron.shell.openExternal).toHaveBeenLastCalledWith('https://github.com/double-eye-za/MetaLogixIDE/releases/latest');
  } finally { electron.app.isPackaged = false; vi.unstubAllEnvs(); }
});
