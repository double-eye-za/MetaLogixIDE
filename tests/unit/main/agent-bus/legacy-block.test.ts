/**
 * Classifying and removing an old chat block: exact match only, line endings ignored for the
 * comparison but never rewritten, the prefix kept byte for byte, and only CLAUDE.md / AGENTS.md
 * directly under the project folder ever touched.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_BLOCKS } from '@main/agent-bus/legacy-blocks';
import {
  classifyLegacyBlock, stripLegacyBlock, inspectLegacyFile, removeLegacyBlockFile, nodeLegacyFs,
  isLegacyFile, MAX_LEGACY_FILE_BYTES, type LegacyBlockFs,
} from '@main/agent-bus/legacy-block';

const v = (n: number): string => LEGACY_BLOCKS[n - 1]!.text;
const PREFIX = '# Notes\r\nCafé ☕ rules — keep\n\n';

/** In-memory filesystem that records every path it was asked about. */
function memFs(files: Record<string, Buffer | string> = {}): LegacyBlockFs & { files: Map<string, Buffer>; touched: string[]; writes: string[] } {
  const map = new Map(Object.entries(files).map(([k, val]) => [k, Buffer.isBuffer(val) ? val : Buffer.from(val)]));
  const touched: string[] = [];
  const writes: string[] = [];
  return {
    files: map, touched, writes,
    read: async (path) => { touched.push(path); return map.get(path) ?? null; },
    write: async (path, data) => { touched.push(path); writes.push(path); map.set(path, Buffer.from(data)); },
  };
}

describe('classifyLegacyBlock', () => {
  it('reports none when there is no marker line', () => {
    expect(classifyLegacyBlock(Buffer.from('# Project\nmetaide-chat-bus@v4 mentioned inline\n'))).toEqual({ kind: 'none' });
    expect(classifyLegacyBlock(Buffer.alloc(0))).toEqual({ kind: 'none' });
  });

  it('only treats a whole line as the marker', () => {
    expect(classifyLegacyBlock(Buffer.from('see `# metaide-chat-bus@v4` above\n'))).toEqual({ kind: 'none' });
    expect(classifyLegacyBlock(Buffer.from('## metaide-chat-bus@v4\n'))).toEqual({ kind: 'none' });
  });

  it.each([1, 2, 3, 4])('accepts an exact v%i block and keeps the prefix byte for byte', (n) => {
    const file = Buffer.concat([Buffer.from(PREFIX), Buffer.from(v(n))]);
    expect(classifyLegacyBlock(file)).toEqual({ kind: 'removable', versions: [n], prefixBytes: Buffer.byteLength(PREFIX) });
    expect(stripLegacyBlock(file)?.equals(Buffer.from(PREFIX))).toBe(true);
  });

  it('keeps a prefix that is not valid UTF-8 untouched', () => {
    const prefix = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0xc3, 0x0a, 0x0a]);
    const file = Buffer.concat([prefix, Buffer.from(v(4))]);
    expect(stripLegacyBlock(file)?.equals(prefix)).toBe(true);
  });

  it('matches a block with CRLF line endings but writes the CRLF prefix back unchanged', () => {
    const crlf = (s: string): string => s.replace(/\n/g, '\r\n');
    const prefix = crlf('# Title\nline\n\n');
    const file = Buffer.from(prefix + crlf(v(3)));
    expect(classifyLegacyBlock(file)).toMatchObject({ kind: 'removable', versions: [3] });
    expect(stripLegacyBlock(file)?.toString('utf8')).toBe(prefix);
  });

  it('does not treat a lone carriage return as a line ending', () => {
    expect(classifyLegacyBlock(Buffer.from(v(4).replace(/\n/g, '\r')))).toEqual({ kind: 'none' });
    expect(classifyLegacyBlock(Buffer.from(v(4).replace('\n## Status', '\r## Status')))).toEqual({ kind: 'edited' });
  });

  it.each([
    ['a single changed character', (s: string) => s.replace('Keep it short', 'Keep it shorT')],
    ['a deleted character', (s: string) => s.replace('ONE JSON', 'ONE JSN')],
    ['a missing final newline', (s: string) => s.slice(0, -1)],
    ['an extra final newline', (s: string) => `${s}\n`],
    ['trailing content after the block', (s: string) => `${s}\n## My own section\n`],
    ['trailing spaces on the last line', (s: string) => `${s.slice(0, -1)}  \n`],
    ['a truncated block', (s: string) => s.slice(0, s.length / 2)],
  ])('refuses %s as edited', (_label, edit) => {
    const file = Buffer.from(PREFIX + edit(v(4)));
    expect(classifyLegacyBlock(file)).toEqual({ kind: 'edited' });
    expect(stripLegacyBlock(file)).toBeNull();
  });

  it('refuses a marker of one version followed by the body of another', () => {
    const forged = v(4).replace('# metaide-chat-bus@v4', '# metaide-chat-bus@v3');
    expect(classifyLegacyBlock(Buffer.from(forged))).toEqual({ kind: 'edited' });
  });

  it('starts at the first marker line, so an earlier stray marker makes the block edited', () => {
    expect(classifyLegacyBlock(Buffer.from(`# metaide-chat-bus@v9\nmine\n\n${v(4)}`))).toEqual({ kind: 'edited' });
  });

  it('finds a marker line with trailing spaces but still requires the exact block', () => {
    expect(classifyLegacyBlock(Buffer.from(v(2).replace('@v2\n', '@v2 \n')))).toEqual({ kind: 'edited' });
  });

  it('accepts a file that is only the block and empties it', () => {
    expect(stripLegacyBlock(Buffer.from(v(1)))?.length).toBe(0);
  });
});

describe('isLegacyFile', () => {
  it('admits only the two file names', () => {
    expect(isLegacyFile('CLAUDE.md')).toBe(true);
    expect(isLegacyFile('AGENTS.md')).toBe(true);
    for (const bad of ['claude.md', '../CLAUDE.md', 'sub/CLAUDE.md', '/etc/passwd', 'README.md', '', null, 7, undefined]) {
      expect(isLegacyFile(bad)).toBe(false);
    }
  });
});

describe('inspectLegacyFile / removeLegacyBlockFile', () => {
  const root = '/work/proj';

  it('reads exactly <project>/<file>', async () => {
    const fs = memFs({ [join(root, 'AGENTS.md')]: v(4) });
    expect(await inspectLegacyFile(fs, root, 'AGENTS.md')).toMatchObject({ kind: 'removable' });
    expect(await inspectLegacyFile(fs, root, 'CLAUDE.md')).toEqual({ kind: 'none' });
    expect(fs.touched).toEqual([join(root, 'AGENTS.md'), join(root, 'CLAUDE.md')]);
  });

  it('removes the block, writing only the prefix bytes back to the same path', async () => {
    const path = join(root, 'CLAUDE.md');
    const fs = memFs({ [path]: PREFIX + v(2) });
    expect(await removeLegacyBlockFile(fs, root, 'CLAUDE.md')).toEqual({ removed: true });
    expect(fs.writes).toEqual([path]);
    expect(fs.files.get(path)?.equals(Buffer.from(PREFIX))).toBe(true);
  });

  it('re-classifies at removal time and writes nothing for an edited block', async () => {
    const path = join(root, 'CLAUDE.md');
    const fs = memFs({ [path]: PREFIX + v(4) + 'extra\n' });
    expect(await removeLegacyBlockFile(fs, root, 'CLAUDE.md')).toEqual({ removed: false, reason: 'edited' });
    expect(fs.writes).toEqual([]);
  });

  it('reports missing when the file or the marker is gone, writing nothing', async () => {
    const fs = memFs({ [join(root, 'CLAUDE.md')]: PREFIX });
    expect(await removeLegacyBlockFile(fs, root, 'CLAUDE.md')).toEqual({ removed: false, reason: 'missing' });
    expect(await removeLegacyBlockFile(fs, root, 'AGENTS.md')).toEqual({ removed: false, reason: 'missing' });
    expect(fs.writes).toEqual([]);
  });

  it('refuses any other file name before touching the filesystem', async () => {
    const fs = memFs();
    for (const bad of ['../CLAUDE.md', '../../etc/passwd', 'CLAUDE.md/../x', 'README.md']) {
      await expect(removeLegacyBlockFile(fs, root, bad as 'CLAUDE.md')).rejects.toThrow(/file/i);
      await expect(inspectLegacyFile(fs, root, bad as 'CLAUDE.md')).rejects.toThrow(/file/i);
    }
    expect(fs.touched).toEqual([]);
  });
});

describe('nodeLegacyFs', () => {
  it('reads, writes in place and returns null for a missing or oversized file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
    try {
      const target = join(dir, 'CLAUDE.md');
      expect(await nodeLegacyFs.read(target)).toBeNull();
      writeFileSync(target, PREFIX + v(4));
      expect((await nodeLegacyFs.read(target))?.toString('utf8')).toBe(PREFIX + v(4));
      expect(await removeLegacyBlockFile(nodeLegacyFs, dir, 'CLAUDE.md')).toEqual({ removed: true });
      expect(readFileSync(target).equals(Buffer.from(PREFIX))).toBe(true);
      writeFileSync(target, Buffer.alloc(MAX_LEGACY_FILE_BYTES + 1, 0x61));
      expect(await nodeLegacyFs.read(target)).toBeNull();
      mkdirSync(join(dir, 'AGENTS.md'));
      expect(await nodeLegacyFs.read(join(dir, 'AGENTS.md'))).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps an emptied file on disk and keeps a CLAUDE.md -> AGENTS.md symlink a symlink', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
    try {
      writeFileSync(join(dir, 'AGENTS.md'), v(4));
      symlinkSync('AGENTS.md', join(dir, 'CLAUDE.md'));
      expect(await removeLegacyBlockFile(nodeLegacyFs, dir, 'CLAUDE.md')).toEqual({ removed: true });
      expect(existsSync(join(dir, 'AGENTS.md'))).toBe(true);
      expect(readFileSync(join(dir, 'AGENTS.md')).length).toBe(0);
      expect(await removeLegacyBlockFile(nodeLegacyFs, dir, 'AGENTS.md')).toEqual({ removed: false, reason: 'missing' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
