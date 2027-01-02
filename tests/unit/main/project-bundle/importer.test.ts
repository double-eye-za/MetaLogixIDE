import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  planImport,
  applyImport,
  type ImportDeps,
  type ImportPlanInput,
} from '@main/project-bundle/importer';
import {
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  type ProjectBundle,
} from '@shared/project-bundle';

function makeBundle(overrides: Partial<ProjectBundle> = {}): ProjectBundle {
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    createdAt: '2026-12-24T00:00:00.000Z',
    mode: 'state',
    name: 'demo',
    config: { notes: 'hello' },
    gitRemote: { url: 'git@github.com:a/b.git', head: 'main' },
    metaideFiles: [
      { relPath: '.metaide/chat.jsonl', contentBase64: Buffer.from('a\n').toString('base64') },
    ],
    uncommittedPatch: null,
    ...overrides,
  };
}

describe('planImport', () => {
  it('suggests cloning when a git remote is present and target does not exist', () => {
    const bundle = makeBundle();
    const plan = planImport({ bundle, rootPath: '/root', existsSync: () => false } as ImportPlanInput);
    expect(plan.action).toBe('clone');
    expect(plan.targetPath).toBe(join('/root', 'demo'));
    expect(plan.gitRemoteUrl).toBe('git@github.com:a/b.git');
  });

  it('suggests reuse when the target already exists (user handles it)', () => {
    const bundle = makeBundle();
    const plan = planImport({ bundle, rootPath: '/root', existsSync: () => true } as ImportPlanInput);
    expect(plan.action).toBe('reuse');
    expect(plan.targetPath).toBe(join('/root', 'demo'));
  });

  it('suggests mkdir when there is no git remote and target does not exist', () => {
    const bundle = makeBundle({ gitRemote: null });
    const plan = planImport({ bundle, rootPath: '/root', existsSync: () => false } as ImportPlanInput);
    expect(plan.action).toBe('mkdir');
    expect(plan.targetPath).toBe(join('/root', 'demo'));
  });
});

describe('applyImport', () => {
  it('writes .metaide files into the target path', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'metaide-import-'));
    const bundle = makeBundle({ gitRemote: null });
    const deps: ImportDeps = {
      runClone: vi.fn().mockResolvedValue({ status: 0 }),
      applyPatch: vi.fn().mockResolvedValue({ status: 0 }),
    };
    const result = await applyImport({
      bundle,
      targetPath: tmp,
      action: 'mkdir',
      deps,
    });
    expect(result.writtenFiles).toContain('.metaide/chat.jsonl');
    expect(existsSync(join(tmp, '.metaide/chat.jsonl'))).toBe(true);
    expect(readFileSync(join(tmp, '.metaide/chat.jsonl'), 'utf8')).toBe('a\n');
  });

  it('refuses to write files with .. or absolute paths', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'metaide-import-'));
    const bundle = makeBundle({
      gitRemote: null,
      metaideFiles: [
        { relPath: '../evil', contentBase64: Buffer.from('x').toString('base64') },
        { relPath: '/etc/passwd', contentBase64: Buffer.from('x').toString('base64') },
        { relPath: '.metaide/good', contentBase64: Buffer.from('x').toString('base64') },
      ],
    });
    const deps: ImportDeps = {
      runClone: vi.fn(),
      applyPatch: vi.fn(),
    };
    const result = await applyImport({ bundle, targetPath: tmp, action: 'mkdir', deps });
    expect(result.writtenFiles).toEqual(['.metaide/good']);
    expect(result.skippedFiles).toHaveLength(2);
    expect(existsSync(join(tmp, '../evil'))).toBe(false);
  });

  it('clones git remote when action=clone', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'metaide-import-'));
    const bundle = makeBundle();
    const deps: ImportDeps = {
      runClone: vi.fn().mockResolvedValue({ status: 0 }),
      applyPatch: vi.fn(),
    };
    await applyImport({ bundle, targetPath: join(tmp, 'sub'), action: 'clone', deps });
    expect(deps.runClone).toHaveBeenCalledWith('git@github.com:a/b.git', join(tmp, 'sub'));
  });

  it('applies uncommitted patch when provided', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'metaide-import-'));
    const bundle = makeBundle({ mode: 'full', uncommittedPatch: 'diff ...' });
    const deps: ImportDeps = {
      runClone: vi.fn().mockResolvedValue({ status: 0 }),
      applyPatch: vi.fn().mockResolvedValue({ status: 0 }),
    };
    await applyImport({ bundle, targetPath: tmp, action: 'mkdir', deps });
    expect(deps.applyPatch).toHaveBeenCalledWith(tmp, 'diff ...');
  });

  it('skips patch application when action is reuse (user may have local changes already)', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'metaide-import-'));
    const bundle = makeBundle({ mode: 'full', uncommittedPatch: 'diff ...' });
    const deps: ImportDeps = {
      runClone: vi.fn(),
      applyPatch: vi.fn(),
    };
    const result = await applyImport({ bundle, targetPath: tmp, action: 'reuse', deps });
    expect(deps.applyPatch).not.toHaveBeenCalled();
    expect(result.patchSkipped).toBe(true);
  });
});
