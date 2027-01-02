import { closeSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openNoFollow } from '@main/open-no-follow';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

// 'win32' takes the way without the flag, and that one has to hold on every system.
it.each([process.platform, 'win32'] as const)('reads a file and refuses a link to it (%s)', (platform) => {
  const dir = mkdtempSync(join(tmpdir(), 'no-follow-'));
  made.push(dir);
  writeFileSync(join(dir, 'real'), 'words');
  symlinkSync(join(dir, 'real'), join(dir, 'link'));
  const fd = openNoFollow(join(dir, 'real'), platform);
  expect(readFileSync(fd, 'utf8')).toBe('words');
  closeSync(fd);
  expect(() => openNoFollow(join(dir, 'link'), platform)).toThrow(expect.objectContaining({ code: 'ELOOP' }));
  expect(() => openNoFollow(join(dir, 'none'), platform)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
});
