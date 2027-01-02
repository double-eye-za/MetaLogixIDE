import { existsSync as nodeExistsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { runGit } from '@main/git/run-git';
import type { ProjectBundle } from '@shared/project-bundle';

export type ImportAction = 'clone' | 'reuse' | 'mkdir';

export interface ImportPlan {
  action: ImportAction;
  targetPath: string;
  gitRemoteUrl: string | null;
}

export interface ImportPlanInput {
  bundle: ProjectBundle;
  rootPath: string;
  existsSync?: (path: string) => boolean;
}

export function planImport(input: ImportPlanInput): ImportPlan {
  const exists = input.existsSync ?? nodeExistsSync;
  const targetPath = join(input.rootPath, input.bundle.name);
  const gitRemoteUrl = input.bundle.gitRemote?.url ?? null;
  if (exists(targetPath)) return { action: 'reuse', targetPath, gitRemoteUrl };
  if (gitRemoteUrl) return { action: 'clone', targetPath, gitRemoteUrl };
  return { action: 'mkdir', targetPath, gitRemoteUrl };
}

export interface ImportDeps {
  runClone: (url: string, targetPath: string) => Promise<{ status: number | null }>;
  applyPatch: (targetPath: string, patch: string) => Promise<{ status: number | null }>;
}

export interface ApplyImportInput {
  bundle: ProjectBundle;
  targetPath: string;
  action: ImportAction;
  deps: ImportDeps;
}

export interface ApplyImportResult {
  writtenFiles: string[];
  skippedFiles: { relPath: string; reason: string }[];
  cloned: boolean;
  patchApplied: boolean;
  patchSkipped: boolean;
}

export const defaultImportDeps: ImportDeps = {
  runClone: async (url, target) => {
    const parent = dirname(target);
    mkdirSync(parent, { recursive: true });
    const r = await runGit(parent, ['clone', '--', url, target], { maxBuffer: 10 << 20, timeout: 300_000 });
    return { status: r.status };
  },
  applyPatch: async (target, patch) => {
    // `git apply` consumes patch from stdin, but runGit doesn't support stdin
    // right now. Write the patch to a tempfile under `.metaide/` and apply it.
    const patchPath = join(target, '.metaide', 'imported-uncommitted.patch');
    mkdirSync(dirname(patchPath), { recursive: true });
    writeFileSync(patchPath, patch, 'utf8');
    const r = await runGit(target, ['apply', '--whitespace=nowarn', patchPath], { maxBuffer: 1 << 20, timeout: 60_000 });
    return { status: r.status };
  },
};

export async function applyImport(input: ApplyImportInput): Promise<ApplyImportResult> {
  const { bundle, targetPath, action, deps } = input;
  let cloned = false;
  if (action === 'clone') {
    const url = bundle.gitRemote?.url;
    if (!url) throw new Error('clone requested but bundle has no git remote');
    const r = await deps.runClone(url, targetPath);
    if (r.status !== 0) throw new Error(`git clone failed (status ${String(r.status)})`);
    cloned = true;
  } else if (action === 'mkdir') {
    mkdirSync(targetPath, { recursive: true });
  }
  // action === 'reuse': target already exists, user owns it.

  const writtenFiles: string[] = [];
  const skippedFiles: { relPath: string; reason: string }[] = [];
  const targetAbs = resolve(targetPath);
  for (const f of bundle.metaideFiles) {
    if (!isSafeRelPath(f.relPath)) {
      skippedFiles.push({ relPath: f.relPath, reason: 'unsafe path' });
      continue;
    }
    const abs = resolve(targetAbs, f.relPath);
    if (!abs.startsWith(targetAbs + sep) && abs !== targetAbs) {
      skippedFiles.push({ relPath: f.relPath, reason: 'escapes target' });
      continue;
    }
    try {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, Buffer.from(f.contentBase64, 'base64'));
      writtenFiles.push(f.relPath);
    } catch (e) {
      skippedFiles.push({ relPath: f.relPath, reason: (e as Error).message });
    }
  }

  let patchApplied = false;
  let patchSkipped = false;
  if (bundle.uncommittedPatch) {
    if (action === 'reuse') {
      patchSkipped = true;
    } else {
      const r = await deps.applyPatch(targetPath, bundle.uncommittedPatch);
      patchApplied = r.status === 0;
      if (!patchApplied) patchSkipped = true;
    }
  }

  return { writtenFiles, skippedFiles, cloned, patchApplied, patchSkipped };
}

function isSafeRelPath(p: string): boolean {
  if (isAbsolute(p)) return false;
  if (p.split(/\\|\//).some(seg => seg === '..')) return false;
  if (p.startsWith('.metaide/') === false && p !== '.metaide') return false;
  return true;
}
