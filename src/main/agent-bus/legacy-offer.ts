/**
 * Offers to remove an old `# metaide-chat-bus@vN` block from a local project's CLAUDE.md / AGENTS.md.
 * Every visible local project is checked each time a renderer finishes loading, and a project first
 * seen later is checked when its first shell starts; each block found is broadcast as
 * `agent-bus:legacy-offer`. Projects whose path is in `agent_bus_legacy_declined` are never read. The
 * Remove and Keep choices land in `removeLegacyBlock` and `declineLegacyBlock`; only projects from the
 * local repository are ever resolved, so remote projects are never touched.
 */
import { app } from 'electron';
import log from 'electron-log/main';
import type { Project } from '@shared/types';
import type { ProjectsRepo } from '../repos/projects-repo';
import type { SettingsRepo } from '../repos/settings-repo';
import {
  LEGACY_FILES, inspectLegacyFile, nodeLegacyFs, removeLegacyBlockFile,
  type LegacyBlockFs, type LegacyFile, type LegacyRemoveResult,
} from './legacy-block';

const DECLINED_KEY = 'agent_bus_legacy_declined';

/** Payload of the `agent-bus:legacy-offer` event. */
export interface LegacyOffer {
  projectId: number;
  file: LegacyFile;
  removable: boolean;
}

/** The slice of the app services the offer reads; the full `Services` satisfies it. */
export interface LegacyOfferServices {
  projects: Pick<ProjectsRepo, 'get' | 'list'>;
  settings: Pick<SettingsRepo, 'get' | 'set'>;
  ptyManager: { on(event: 'spawn', cb: (e: { projectId: number }) => void): unknown; off(event: 'spawn', cb: (e: { projectId: number }) => void): unknown };
}

/** Collaborators of the offer; `fs` and `onRendererReady` default to the real ones. */
export interface LegacyOfferDeps {
  services: LegacyOfferServices;
  broadcast: (channel: 'agent-bus:legacy-offer', payload: LegacyOffer) => void;
  fs?: LegacyBlockFs;
  /** Calls `cb` whenever a renderer has finished loading; returns an unsubscribe. */
  onRendererReady?: (cb: () => void) => () => void;
}

/** Returned by `installLegacyBlockOffer`; `stop` detaches every listener. */
export interface LegacyOfferHandle {
  stop(): void;
}

/** Fires `cb` on every `did-finish-load` of every window created after this call. */
export function onAnyRendererReady(cb: () => void): () => void {
  let active = true;
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('did-finish-load', () => { if (active) cb(); });
  });
  return () => { active = false; };
}

function declinedPaths(settings: LegacyOfferServices['settings']): string[] {
  const stored: unknown = settings.get(DECLINED_KEY);
  return Array.isArray(stored) ? stored.filter((p): p is string => typeof p === 'string') : [];
}

function localProject(services: LegacyOfferServices, projectId: unknown): Project {
  const project = typeof projectId === 'number' ? services.projects.get(projectId) : null;
  if (!project) throw new Error('legacy block: unknown local project');
  return project;
}

/** Starts watching for projects that carry an old block and broadcasts one offer per file found. */
export function installLegacyBlockOffer(deps: LegacyOfferDeps): LegacyOfferHandle {
  const { services, broadcast } = deps;
  const fs = deps.fs ?? nodeLegacyFs;
  const checked = new Set<number>();

  const check = async (project: Project): Promise<void> => {
    checked.add(project.id);
    if (declinedPaths(services.settings).includes(project.path)) return;
    try {
      for (const file of LEGACY_FILES) {
        const state = await inspectLegacyFile(fs, project.path, file);
        if (state.kind !== 'none') broadcast('agent-bus:legacy-offer', { projectId: project.id, file, removable: state.kind === 'removable' });
      }
    } catch (err) {
      log.warn('[agent-bus] old block check failed', { projectId: project.id, err: String(err) });
    }
  };

  const checkStartupList = async (): Promise<void> => {
    for (const project of services.projects.list()) if (!project.hidden) await check(project);
  };

  const onSpawn = ({ projectId }: { projectId: number }): void => {
    if (checked.has(projectId)) return;
    const project = services.projects.get(projectId);
    if (project) void check(project);
  };

  const stopReady = (deps.onRendererReady ?? onAnyRendererReady)(() => { void checkStartupList(); });
  services.ptyManager.on('spawn', onSpawn);
  return {
    stop() {
      stopReady();
      services.ptyManager.off('spawn', onSpawn);
    },
  };
}

/** `agent-bus:legacy-remove`: re-checks the file now and removes the block only if it is unedited. */
export async function removeLegacyBlock(
  services: LegacyOfferServices,
  req: { projectId: number; file: LegacyFile },
  fs: LegacyBlockFs = nodeLegacyFs,
): Promise<LegacyRemoveResult> {
  const project = localProject(services, req.projectId);
  const result = await removeLegacyBlockFile(fs, project.path, req.file);
  log.info('[agent-bus] old block removal', { projectId: project.id, file: req.file, ...result });
  return result;
}

/** `agent-bus:legacy-decline`: remembers the project path so it is never offered again. */
export function declineLegacyBlock(services: LegacyOfferServices, req: { projectId: number }): { ok: true } {
  const project = localProject(services, req.projectId);
  const declined = declinedPaths(services.settings);
  if (!declined.includes(project.path)) services.settings.set(DECLINED_KEY, [...declined, project.path]);
  return { ok: true as const };
}
