import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../../..');

describe('theme third-party notices ship with the app (AC28, D18)', () => {
  const notice = readFileSync(resolve(root, 'resources/themes/THIRD-PARTY-NOTICES.txt'), 'utf8');

  it('credits tokyonight.nvim under Apache-2.0 with the licence text', () => {
    expect(notice).toContain('tokyonight.nvim');
    expect(notice).toContain('Apache License, Version 2.0');
    expect(notice).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
  });

  it('credits Nord under MIT', () => {
    expect(notice).toMatch(/Nord[\s\S]*MIT License/);
  });

  it('is included in the packaged files', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { build: { files: string[] } };
    expect(pkg.build.files).toContain('resources/themes/**/*');
  });
});
