import { readFile, readdir, stat } from 'node:fs/promises';
import { hostname as osHostname, platform as osPlatform } from 'node:os';
import { join, relative } from 'node:path';
import type { Project } from '@shared/types';
import {
  sanitizeConfigForBundle,
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  type BundleFile,
  type BundleGitRemote,
  type BundleMode,
  type ProjectBundle,
} from '@shared/project-bundle';
import { runGit } from '@main/git/run-git';

export interface BundleDeps {
  readMetaideFiles: (projectPath: string) => Promise<BundleFile[]>;
  gitRemote: (projectPath: string) => Promise<BundleGitRemote | null>;
  gitUncommittedPatch: (projectPath: string) => Promise<string | null>;
  hostname: () => string;
  platform: () => NodeJS.Platform;
  now: () => Date;
}

export const defaultBundleDeps: BundleDeps = {
  readMetaideFiles: defaultReadMetaideFiles,
  gitRemote: defaultGitRemote,
  gitUncommittedPatch: defaultGitUncommittedPatch,
  hostname: () => osHostname(),
  platform: () => osPlatform(),
  now: () => new Date(),
};

export async function bundleProject(opts: {
  project: Project;
  mode: BundleMode;
  deps?: Partial<BundleDeps>;
  exportedBy?: string;
}): Promise<ProjectBundle> {
  const deps: BundleDeps = { ...defaultBundleDeps, ...opts.deps };
  const includeFiles = opts.mode !== 'minimal';
  const includePatch = opts.mode === 'full';
  const [metaideFiles, gitRemote, uncommittedPatch] = await Promise.all([
    includeFiles ? deps.readMetaideFiles(opts.project.path) : Promise.resolve([] as BundleFile[]),
    deps.gitRemote(opts.project.path),
    includePatch ? deps.gitUncommittedPatch(opts.project.path) : Promise.resolve(null),
  ]);
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    createdAt: deps.now().toISOString(),
    mode: opts.mode,
    name: opts.project.name,
    config: sanitizeConfigForBundle(opts.project.config),
    gitRemote,
    metaideFiles,
    uncommittedPatch,
    origin: { hostname: deps.hostname(), platform: deps.platform(), exportedBy: opts.exportedBy },
  };
}

const MAX_METAIDE_BYTES = 50 * 1024 * 1024;

async function defaultReadMetaideFiles(projectPath: string): Promise<BundleFile[]> {
  const metaideDir = join(projectPath, '.metaide');
  let entries: string[];
  try {
    entries = (await readdir(metaideDir, { withFileTypes: true, recursive: true }) as unknown as { name: string; isFile(): boolean; parentPath?: string; path?: string }[])
      .filter(e => e.isFile())
      .map(e => join((e.parentPath ?? e.path ?? metaideDir), e.name));
  } catch {
    return [];
  }
  const out: BundleFile[] = [];
  let totalBytes = 0;
  for (const abs of entries) {
    try {
      const s = await stat(abs);
      if (!s.isFile()) continue;
      if (totalBytes + s.size > MAX_METAIDE_BYTES) continue;
      const buf = await readFile(abs);
      const rel = relative(projectPath, abs).split(/\\|\//).join('/');
      out.push({ relPath: rel, contentBase64: buf.toString('base64') });
      totalBytes += s.size;
    } catch {
      // skip unreadable entries
    }
  }
  return out;
}

async function defaultGitRemote(projectPath: string): Promise<BundleGitRemote | null> {
  const opts = { maxBuffer: 1 << 20, timeout: 10_000 };
  const urlR = await runGit(projectPath, ['config', '--get', 'remote.origin.url'], opts);
  const url = urlR.status === 0 ? urlR.stdout.toString('utf8').trim() : '';
  if (!url) return null;
  const headR = await runGit(projectPath, ['rev-parse', '--abbrev-ref', 'HEAD'], opts);
  const head = headR.status === 0 ? headR.stdout.toString('utf8').trim() || null : null;
  return { url, head };
}

async function defaultGitUncommittedPatch(projectPath: string): Promise<string | null> {
  const opts = { maxBuffer: 10 << 20, timeout: 20_000 };
  const r = await runGit(projectPath, ['diff', 'HEAD'], opts);
  if (r.status !== 0) return null;
  const s = r.stdout.toString('utf8');
  return s.length > 0 ? s : null;
}
