import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { busPaths } from '@main/agent-bus/contract';
import { shellIntegrationFiles } from '@main/agent-bus/shell-integration/files';
import { bashInitFile } from '@main/agent-bus/shell-integration/bash';
import { zshStartupFile } from '@main/agent-bus/shell-integration/zsh';

describe('shellIntegrationFiles', () => {
  const paths = busPaths('/home/u s');
  const files = shellIntegrationFiles(paths);

  it('lists the four zsh startup files and the bash init file', () => {
    expect(files.map((f) => f.path)).toEqual([
      join(paths.zshDir, '.zshenv'),
      join(paths.zshDir, '.zprofile'),
      join(paths.zshDir, '.zshrc'),
      join(paths.zshDir, '.zlogin'),
      paths.bashInit,
    ]);
  });

  it('writes every file owner-only', () => {
    for (const f of files) expect(f.mode).toBe(0o600);
  });

  it('keeps every file under the shell directory', () => {
    for (const f of files) expect(f.path.startsWith(`${paths.shellDir}/`)).toBe(true);
  });

  it('carries the generated content', () => {
    expect(files[0]?.content).toBe(zshStartupFile('.zshenv'));
    expect(files[2]?.content).toBe(zshStartupFile('.zshrc'));
    expect(files[3]?.content).toBe(zshStartupFile('.zlogin'));
    expect(files[4]?.content).toBe(bashInitFile());
  });

  it('is static: no path or home directory is interpolated into any script', () => {
    const other = shellIntegrationFiles(busPaths('/elsewhere'));
    expect(other.map((f) => f.content)).toEqual(files.map((f) => f.content));
    for (const f of files) expect(f.content).not.toContain('/home/u s');
  });
});
