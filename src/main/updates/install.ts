/** Connects the update service to GitHub Releases, to the running app and to its clock. */
import { app } from 'electron';
import log from 'electron-log/main';
import electronUpdater from 'electron-updater';
import type { Services } from '@main/services';
import type { UpdateState } from '@shared/updates-contract';
import { createUpdateService, type UpdateService, type UpdateSource } from './update-service';

/** The start is busy enough with shells and projects. */
const FIRST_LOOK_MS = 30_000;
const NEXT_LOOK_MS = 4 * 60 * 60 * 1000;

/**
 * Where a new version can take the place of this one without a person.
 * macOS only accepts that from signed apps, and ours are not. The portable program has no fixed place,
 * and a .deb belongs to the package manager of the system.
 */
export function canInstall(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  if (platform === 'win32') return !env.PORTABLE_EXECUTABLE_FILE;
  return platform === 'linux' && !!env.APPIMAGE;
}

function githubReleases(): UpdateSource {
  const { autoUpdater } = electronUpdater;
  autoUpdater.logger = log;
  // Nothing is fetched before somebody asks. What was fetched is installed on quitting, when no shell is left to lose.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  // Without a listener the emitter would throw. Each call below reports its own failure.
  autoUpdater.on('error', () => undefined);
  return {
    async check() {
      const found = await autoUpdater.checkForUpdates();
      return found?.isUpdateAvailable ? found.updateInfo.version : null;
    },
    async download(onPercent) {
      const progress = ({ percent }: { percent: number }): void => onPercent(percent);
      autoUpdater.on('download-progress', progress);
      try { await autoUpdater.downloadUpdate(); }
      finally { autoUpdater.off('download-progress', progress); }
    },
    restart: () => autoUpdater.quitAndInstall(true, true),
  };
}

export function installUpdates(services: Pick<Services, 'settings' | 'ptyManager'>, publish: (state: UpdateState) => void): UpdateService {
  const updates = createUpdateService({
    current: app.getVersion(),
    source: app.isPackaged ? githubReleases() : null,
    installs: canInstall(process.platform, process.env),
    automatic: () => services.settings.get('updates_check_automatically'),
    liveShells: () => services.ptyManager.liveShells().length,
    publish,
    log: (message, error) => log.warn(`[updates] ${message}`, error),
  });
  if (app.isPackaged && process.env.METAIDE_TEST_MODE !== '1') {
    setTimeout(() => void updates.checkQuietly(), FIRST_LOOK_MS).unref();
    setInterval(() => void updates.checkQuietly(), NEXT_LOOK_MS).unref();
  }
  return updates;
}
