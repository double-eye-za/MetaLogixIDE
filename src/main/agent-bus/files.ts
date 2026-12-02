/**
 * Writes every private bus file (Claude plugin, opencode config, shell-integration scripts) and the
 * run directory under `busPaths().root`, and nowhere else: a file path outside the root is refused
 * before anything is written. Files are written atomically (exclusive tmp file in the same
 * directory, then rename), mode 0600; every directory from the root down is chmod 0700. Running it
 * again rewrites the same content, so it is idempotent. No content holds a token: the generators
 * only reference the env variables. Called once by `installAgentBus` before the first spawn.
 */
import * as nodeFs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { BusFile, BusPaths } from './contract';
import { claudePluginFiles } from './integrations/claude-plugin';
import { opencodeConfigFile } from './integrations/opencode-config';
import { shellIntegrationFiles } from './shell-integration/files';

const DIR_MODE = 0o700;

/** The fs operations the writer needs; `node:fs/promises` by default, a fake in tests. */
export interface BusFs {
  mkdir(path: string, opts: { recursive: true; mode: number }): Promise<unknown>;
  chmod(path: string, mode: number): Promise<void>;
  writeFile(path: string, data: string, opts: { mode: number; flag: 'wx' }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, opts: { force: true }): Promise<void>;
}

/** Options for `writeBusFiles`; each defaults to the running process / the real generators. */
export interface WriteBusFilesOptions {
  platform?: NodeJS.Platform;
  fs?: BusFs;
  shellFiles?: (paths: BusPaths) => BusFile[];
}

/** Every file to write: the Claude plugin, the opencode config and `shellFiles(paths)` (A4's shell files by default). */
export function busFiles(
  paths: BusPaths,
  platform: NodeJS.Platform,
  shellFiles: (paths: BusPaths) => BusFile[] = shellIntegrationFiles,
): BusFile[] {
  return [...claudePluginFiles(paths.claudePlugin, platform), opencodeConfigFile(paths), ...shellFiles(paths)];
}

function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** The root and every directory between it and each file's parent (and the run dir), shallowest first. */
function directoriesOf(paths: BusPaths, files: BusFile[]): string[] {
  const dirs = new Set<string>([paths.root]);
  for (const start of [paths.runDir, ...files.map((f) => dirname(f.path))]) {
    for (let dir = start; isInside(paths.root, dir); dir = dirname(dir)) dirs.add(dir);
  }
  return [...dirs].sort((a, b) => a.length - b.length);
}

async function writeAtomically(fs: BusFs, file: BusFile): Promise<void> {
  const tmp = `${file.path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, file.content, { mode: file.mode, flag: 'wx' });
    await fs.chmod(tmp, file.mode);
    await fs.rename(tmp, file.path);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

/** Writes the bus files under `paths.root`; rejects (writing nothing) if any file would land outside it. */
export async function writeBusFiles(paths: BusPaths, opts: WriteBusFilesOptions = {}): Promise<void> {
  const fs = opts.fs ?? nodeFs;
  const files = busFiles(paths, opts.platform ?? process.platform, opts.shellFiles);
  const outside = files.filter((f) => !isInside(paths.root, f.path));
  if (outside.length > 0) {
    throw new Error(`agent-bus: refusing to write outside ${paths.root}: ${outside.map((f) => f.path).join(', ')}`);
  }
  for (const dir of directoriesOf(paths, files)) {
    await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
    await fs.chmod(dir, DIR_MODE);
  }
  for (const file of files) await writeAtomically(fs, file);
}
