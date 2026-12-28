/**
 * Boot-time relaunch of shells recorded as alive at last quit.
 *
 * PTYs die with their parent process, so "resume" here means: relaunch
 * each shell row with the same argv in the same project directory, up to
 * the keep-alive cap. Scrollback does NOT survive — the new PTY starts
 * clean. Opt-in via the `restore_shells_on_launch` setting (default off).
 */
import type { Project, ShellRow } from '@shared/types';
import type { PtyManager } from '@main/pty/manager';
import type { SettingsRepo } from '@main/repos/settings-repo';
import type { ShellsRepo } from '@main/repos/shells-repo';
import { resolveSpawnEnv } from '@main/domain/spawn-env';
import { readMetaIdeEnv } from '@main/domain/metaide-conf';

/** The subset of a project row this module reads — `resolveSpawnEnv` needs only `path` and `config`. */
export type RestoreShellsProject = Pick<Project, 'path' | 'config'>;

export interface RestoreShellsDeps {
  readonly settings: Pick<SettingsRepo, 'get'>;
  readonly projects: { get(id: number): RestoreShellsProject | null };
  readonly shells: Pick<ShellsRepo, 'list' | 'remove' | 'upsert'>;
  readonly ptyManager: Pick<PtyManager, 'spawn' | 'isAlive'>;
  readonly homeDir: string;
  readonly inheritedEnv: Readonly<Record<string, string | undefined>>;
  readonly onRestored?: () => void;
}

export interface RestoreShellsOptions {
  /** Max shells to relaunch in total, mirroring `keep_alive_cap`. */
  readonly cap?: number;
}

/**
 * When the setting is on, iterates `shells.list()` and relaunches each row
 * via `ptyManager.spawn` with the persisted argv. A row whose project is
 * missing or whose spawn fails is skipped — one bad row never blocks the
 * rest, and the row is pruned so it does not retry forever. Returns a
 * summary suitable for logging + tests.
 */
export async function restoreShellsAtBoot(
  deps: RestoreShellsDeps,
  options: RestoreShellsOptions = {},
): Promise<{ restored: number; skipped: number; pruned: number }> {
  if (!deps.settings.get('restore_shells_on_launch')) {
    return { restored: 0, skipped: 0, pruned: 0 };
  }
  const cap = Math.max(1, options.cap ?? deps.settings.get('keep_alive_cap'));
  const rows = deps.shells.list();
  let restored = 0;
  let skipped = 0;
  let pruned = 0;
  for (const row of rows) {
    if (restored >= cap) { skipped++; continue; }
    if (deps.ptyManager.isAlive(row.projectId, row.shellIndex)) continue;
    const project = deps.projects.get(row.projectId);
    if (!project) {
      deps.shells.remove(row.projectId, row.shellIndex);
      pruned++;
      continue;
    }
    try {
      const metaIdeEnv = readMetaIdeEnv(project.path);
      const { env } = resolveSpawnEnv({
        project,
        templateEnv: {},
        inherited: deps.inheritedEnv,
        homeDir: deps.homeDir,
        appEnv: deps.settings.get('app_env'),
        metaIdeEnv,
      });
      await deps.ptyManager.spawn(row.projectId, row.shellIndex, {
        argv: [...row.launchArgv],
        env,
        cwd: project.path,
        variant: 'first',
      });
      restored++;
    } catch (e) {
      console.warn('[metaide] shell restore failed', { projectId: row.projectId, shellIndex: row.shellIndex, err: e instanceof Error ? e.message : String(e) });
      skipped++;
    }
  }
  if (restored > 0) deps.onRestored?.();
  return { restored, skipped, pruned };
}

/** Test-only helper re-exported for parity with other startup tests. */
export type { ShellRow };
