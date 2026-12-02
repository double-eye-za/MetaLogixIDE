import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { busFiles, writeBusFiles, type BusFs } from '@main/agent-bus/files';
import { busPaths, type BusFile, type BusPaths } from '@main/agent-bus/contract';

const paths = busPaths('/home/u');

interface Entry { kind: 'dir' | 'file'; mode: number; content?: string }

/** In-memory fs recording every call; `failOn` makes one operation reject. */
function memFs(failOn?: (op: string, path: string) => boolean) {
  const tree = new Map<string, Entry>();
  const ops: string[] = [];
  const guard = (op: string, path: string): void => {
    ops.push(`${op} ${path}`);
    if (failOn?.(op, path)) throw new Error(`${op} failed`);
  };
  const fs: BusFs = {
    mkdir: async (path, opts) => {
      guard('mkdir', path);
      for (let p = path; !tree.has(p) && p !== dirname(p); p = dirname(p)) tree.set(p, { kind: 'dir', mode: opts.mode });
    },
    chmod: async (path, mode) => {
      guard('chmod', path);
      const e = tree.get(path);
      if (!e) throw new Error(`ENOENT ${path}`);
      e.mode = mode;
    },
    writeFile: async (path, data, opts) => {
      guard('writeFile', path);
      if (opts.flag === 'wx' && tree.has(path)) throw new Error(`EEXIST ${path}`);
      if (tree.get(dirname(path))?.kind !== 'dir') throw new Error(`ENOENT ${dirname(path)}`);
      tree.set(path, { kind: 'file', mode: opts.mode, content: data });
    },
    rename: async (from, to) => {
      guard('rename', `${from} -> ${to}`);
      const e = tree.get(from);
      if (!e) throw new Error(`ENOENT ${from}`);
      tree.delete(from);
      tree.set(to, e);
    },
    rm: async (path) => {
      guard('rm', path);
      tree.delete(path);
    },
  };
  const files = (): Map<string, Entry> => new Map([...tree].filter(([, e]) => e.kind === 'file'));
  return { fs, tree, ops, files };
}

const SHELL_FILES = (p: BusPaths): BusFile[] => [
  { path: join(p.zshDir, '.zshrc'), content: 'zshrc', mode: 0o600 },
  { path: p.bashInit, content: 'bash', mode: 0o600 },
];

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep);
}

describe('busFiles — what gets written', () => {
  it('the Claude plugin, the opencode config and the shell files, all under the root', () => {
    const files = busFiles(paths, 'linux', SHELL_FILES);
    expect(files.map((f) => f.path).sort()).toEqual([
      join(paths.claudePlugin, '.claude-plugin', 'plugin.json'),
      join(paths.claudePlugin, '.mcp.json'),
      join(paths.claudePlugin, 'hooks', 'hooks.json'),
      paths.opencodeConfig,
      paths.bashInit,
      join(paths.zshDir, '.zshrc'),
    ].sort());
    for (const f of files) expect(inside(paths.root, f.path)).toBe(true);
  });

  it('uses A4 shellIntegrationFiles by default', async () => {
    const { shellIntegrationFiles } = await import('@main/agent-bus/shell-integration/files');
    const marker = (p: BusPaths): BusFile[] => [{ path: join(p.shellDir, 'marker'), content: '', mode: 0o600 }];
    expect(busFiles(paths, 'linux')).toEqual(busFiles(paths, 'linux', shellIntegrationFiles));
    expect(busFiles(paths, 'linux')).not.toEqual(busFiles(paths, 'linux', marker));
  });

  it('passes the platform to the Claude hook', () => {
    const hooks = busFiles(paths, 'win32', () => []).find((f) => f.path.endsWith('hooks.json'))!;
    expect(hooks.content).toContain('powershell');
  });
});

describe('writeBusFiles — in-memory fs', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('writes every file with its content and mode 0600 at exactly the expected paths', async () => {
    const m = memFs();
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: SHELL_FILES });
    const expected = busFiles(paths, 'linux', SHELL_FILES);
    expect([...m.files().keys()].sort()).toEqual(expected.map((f) => f.path).sort());
    for (const f of expected) expect(m.files().get(f.path)).toEqual({ kind: 'file', mode: 0o600, content: f.content });
  });

  it('every touched path is inside the root (no write, chmod or mkdir outside)', async () => {
    const m = memFs();
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: SHELL_FILES });
    for (const op of m.ops) {
      for (const p of op.replace(/^\w+ /, '').split(' -> ')) {
        expect(p === paths.root || inside(paths.root, p), op).toBe(true);
      }
    }
  });

  it('creates the run dir; every dir from the root down is chmod 0700', async () => {
    const m = memFs();
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: SHELL_FILES });
    const dirs = [...m.tree].filter(([p, e]) => e.kind === 'dir' && (p === paths.root || inside(paths.root, p)));
    expect(dirs.map(([p]) => p)).toContain(paths.runDir);
    for (const [p, e] of dirs) expect(e.mode, p).toBe(0o700);
    expect(m.ops).toContain(`chmod ${paths.root}`);
    expect(m.ops).toContain(`chmod ${paths.runDir}`);
    expect(m.ops).toContain(`chmod ${join(paths.claudePlugin, 'hooks')}`);
  });

  it('chmods an existing directory that had looser permissions', async () => {
    const m = memFs();
    m.tree.set(paths.root, { kind: 'dir', mode: 0o755 });
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: SHELL_FILES });
    expect(m.tree.get(paths.root)!.mode).toBe(0o700);
  });

  it('writes atomically: a tmp file in the same dir, exclusive create, then rename over the target', async () => {
    const m = memFs();
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: () => [] });
    const writes = m.ops.filter((o) => o.startsWith('writeFile '));
    const renames = m.ops.filter((o) => o.startsWith('rename '));
    expect(writes).toHaveLength(4);
    for (const w of writes) {
      const tmp = w.slice('writeFile '.length);
      const target = busFiles(paths, 'linux', () => []).find((f) => tmp.startsWith(`${f.path}.`) && tmp.endsWith('.tmp'));
      expect(target, tmp).toBeDefined();
      expect(dirname(tmp)).toBe(dirname(target!.path));
      expect(renames).toContain(`rename ${tmp} -> ${target!.path}`);
      expect(m.ops.indexOf(w)).toBeLessThan(m.ops.indexOf(`rename ${tmp} -> ${target!.path}`));
    }
  });

  it('is idempotent: a second run over existing files gives the same tree and leaves no tmp file', async () => {
    const m = memFs();
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: SHELL_FILES });
    const first = structuredClone([...m.tree]);
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: SHELL_FILES });
    expect([...m.tree]).toEqual(first);
    expect([...m.tree.keys()].filter((p) => p.endsWith('.tmp'))).toEqual([]);
  });

  it('replaces a stale file with the current content', async () => {
    const m = memFs();
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: () => [] });
    m.tree.set(paths.opencodeConfig, { kind: 'file', mode: 0o644, content: 'old' });
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: () => [] });
    expect(m.tree.get(paths.opencodeConfig)).toMatchObject({ mode: 0o600 });
    expect(m.tree.get(paths.opencodeConfig)!.content).not.toBe('old');
  });

  it('a failed rename removes its tmp file and rejects', async () => {
    const m = memFs((op, p) => op === 'rename' && p.endsWith(`-> ${paths.opencodeConfig}`));
    await expect(writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: () => [] })).rejects.toThrow('rename failed');
    expect([...m.tree.keys()].filter((p) => p.endsWith('.tmp'))).toEqual([]);
  });

  it.each([
    ['outside the root', (p: BusPaths) => join(p.root, '..', 'escape')],
    ['a sibling with the root as prefix', (p: BusPaths) => `${p.root}-evil/x`],
    ['the user home', () => '/home/u/.zshrc'],
    ['the root itself', (p: BusPaths) => p.root],
    ['a Claude config path', () => '/home/u/.claude/settings.json'],
  ])('refuses a file %s before writing anything', async (_label, pathOf) => {
    const m = memFs();
    const hostile = (p: BusPaths): BusFile[] => [{ path: pathOf(p), content: 'x', mode: 0o600 }];
    await expect(writeBusFiles(paths, { platform: 'linux', fs: m.fs, shellFiles: hostile })).rejects.toThrow(/outside/);
    expect(m.ops).toEqual([]);
  });

  it('no token in any written content', async () => {
    vi.stubEnv('METAIDE_BUS_TOKEN', 'SENTINEL-TOKEN-abc123');
    const m = memFs();
    await writeBusFiles(paths, { platform: 'linux', fs: m.fs });
    for (const [p, e] of m.files()) {
      expect(e.content, p).not.toContain('SENTINEL-TOKEN');
      expect(e.content, p).not.toMatch(/Bearer (?![$]\{|\{env:)/);
    }
  });
});

describe('writeBusFiles — real fs (temp HOME)', () => {
  let home = '';
  afterEach(() => { if (home) rmSync(home, { recursive: true, force: true }); });

  it.skipIf(process.platform === 'win32')('writes 0600 files in 0700 dirs and is idempotent', async () => {
    home = mkdtempSync(join(tmpdir(), 'a2-bus-files-'));
    const p = busPaths(home);
    await writeBusFiles(p, { platform: 'linux', shellFiles: SHELL_FILES });
    await writeBusFiles(p, { platform: 'linux', shellFiles: SHELL_FILES });
    expect(statSync(p.root).mode & 0o777).toBe(0o700);
    expect(statSync(p.runDir).mode & 0o777).toBe(0o700);
    expect(statSync(p.opencodeConfig).mode & 0o777).toBe(0o600);
    expect(statSync(join(p.claudePlugin, '.mcp.json')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(p.claudePlugin, '.mcp.json'), 'utf8'))).toHaveProperty('metaide');
    expect(readdirSync(p.root).sort()).toEqual(['claude-plugin', 'opencode.json', 'run', 'shell']);
    expect(readdirSync(join(home, '.metaide'))).toEqual(['agent-bus']);
  });
});
