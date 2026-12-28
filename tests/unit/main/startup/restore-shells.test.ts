import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@main/domain/metaide-conf', () => ({ readMetaIdeEnv: vi.fn(() => ({})) }));
vi.mock('@main/domain/spawn-env', () => ({
  resolveSpawnEnv: vi.fn(({ appEnv }: { appEnv: Record<string, string> }) => ({ env: { FROM_APP: appEnv.FOO ?? '' }, lookup: {} })),
}));

const { restoreShellsAtBoot } = await import('@main/startup/restore-shells');
type RestoreDeps = Parameters<typeof restoreShellsAtBoot>[0];

interface FakeShellRow {
  projectId: number;
  shellIndex: number;
  launchArgv: string[];
  model: null;
  startedAt: string;
  lastActiveAt: string;
  pinned: boolean;
}

interface FakeProject { id: number; path: string; config: Record<string, never> }

function makeDeps(opts: {
  readonly setting: boolean;
  readonly keepAliveCap?: number;
  readonly rows: FakeShellRow[];
  readonly knownProjects: Map<number, FakeProject>;
  readonly spawnError?: (projectId: number, shellIndex: number) => Error | null;
  readonly alive?: Set<string>;
}) {
  const settingsGet = vi.fn((key: string) => {
    if (key === 'restore_shells_on_launch') return opts.setting;
    if (key === 'keep_alive_cap') return opts.keepAliveCap ?? 5;
    if (key === 'app_env') return { FOO: 'bar' };
    throw new Error(`unexpected settings.get(${key})`);
  }) as unknown as RestoreDeps['settings']['get'];
  const settings = { get: settingsGet };
  const projects = { get: vi.fn((id: number) => (opts.knownProjects.get(id) ?? null) as unknown as RestoreDeps['projects']['get'] extends (id: number) => infer R ? R : never) };
  const removed: Array<{ projectId: number; shellIndex: number }> = [];
  const upserted: Array<unknown> = [];
  const shells = {
    list: vi.fn(() => [...opts.rows]),
    remove: vi.fn((projectId: number, shellIndex: number) => { removed.push({ projectId, shellIndex }); }),
    upsert: vi.fn((row: unknown) => { upserted.push(row); }),
  };
  const spawned: Array<{ projectId: number; shellIndex: number; argv: string[]; env: Record<string, string>; cwd: string; variant: string }> = [];
  const ptyManager = {
    spawn: vi.fn(async (projectId: number, shellIndex: number, launch: { argv: string[]; env: Record<string, string>; cwd: string; variant: string }) => {
      const err = opts.spawnError?.(projectId, shellIndex);
      if (err) throw err;
      spawned.push({ projectId, shellIndex, argv: launch.argv, env: launch.env, cwd: launch.cwd, variant: launch.variant });
      return { pid: 10000 + shellIndex };
    }),
    isAlive: vi.fn((projectId: number, shellIndex: number) => opts.alive?.has(`${projectId}:${shellIndex}`) ?? false),
  };
  const onRestored = vi.fn();
  return {
    deps: {
      settings,
      projects,
      shells,
      ptyManager,
      homeDir: '/home/me',
      inheritedEnv: process.env,
      onRestored,
    },
    spawned,
    removed,
    onRestored,
  };
}

function row(projectId: number, shellIndex: number, argv: string[] = ['claude']): FakeShellRow {
  return { projectId, shellIndex, launchArgv: argv, model: null, startedAt: '2026-01-01 00:00:00', lastActiveAt: '2026-01-01 00:00:00', pinned: false };
}

describe('restoreShellsAtBoot', () => {
  beforeEach(() => vi.clearAllMocks());

  it('no-ops when the setting is off', async () => {
    const { deps, spawned } = makeDeps({ setting: false, rows: [row(1, 0)], knownProjects: new Map([[1, { id: 1, path: '/p1', config: {} }]]) });
    const summary = await restoreShellsAtBoot(deps);
    expect(summary).toEqual({ restored: 0, skipped: 0, pruned: 0 });
    expect(spawned).toHaveLength(0);
    expect(deps.onRestored).not.toHaveBeenCalled();
  });

  it('relaunches each persisted shell with its stored argv and env overlay', async () => {
    const projects = new Map([
      [1, { id: 1, path: '/p1', config: {} }],
      [2, { id: 2, path: '/p2', config: {} }],
    ]);
    const { deps, spawned, onRestored } = makeDeps({
      setting: true,
      rows: [row(1, 0, ['claude']), row(2, 0, ['codex', '--no-alt-screen'])],
      knownProjects: projects,
    });
    const summary = await restoreShellsAtBoot(deps);
    expect(summary).toEqual({ restored: 2, skipped: 0, pruned: 0 });
    expect(spawned).toEqual([
      { projectId: 1, shellIndex: 0, argv: ['claude'], env: { FROM_APP: 'bar' }, cwd: '/p1', variant: 'first' },
      { projectId: 2, shellIndex: 0, argv: ['codex', '--no-alt-screen'], env: { FROM_APP: 'bar' }, cwd: '/p2', variant: 'first' },
    ]);
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  it('prunes rows whose project no longer exists', async () => {
    const { deps, spawned, removed } = makeDeps({
      setting: true,
      rows: [row(99, 0), row(1, 0)],
      knownProjects: new Map([[1, { id: 1, path: '/p1', config: {} }]]),
    });
    const summary = await restoreShellsAtBoot(deps);
    expect(summary).toEqual({ restored: 1, skipped: 0, pruned: 1 });
    expect(removed).toEqual([{ projectId: 99, shellIndex: 0 }]);
    expect(spawned.map((s) => s.projectId)).toEqual([1]);
  });

  it('skips rows that already have a live PTY (reentry)', async () => {
    const { deps, spawned } = makeDeps({
      setting: true,
      rows: [row(1, 0)],
      knownProjects: new Map([[1, { id: 1, path: '/p1', config: {} }]]),
      alive: new Set(['1:0']),
    });
    const summary = await restoreShellsAtBoot(deps);
    expect(summary.restored).toBe(0);
    expect(spawned).toHaveLength(0);
  });

  it('caps restoration at keep_alive_cap and counts the overflow as skipped', async () => {
    const projects = new Map(Array.from({ length: 6 }, (_, i) => [i + 1, { id: i + 1, path: `/p${i + 1}`, config: {} }]));
    const rows = Array.from({ length: 6 }, (_, i) => row(i + 1, 0));
    const { deps, spawned } = makeDeps({ setting: true, keepAliveCap: 3, rows, knownProjects: projects });
    const summary = await restoreShellsAtBoot(deps);
    expect(summary).toEqual({ restored: 3, skipped: 3, pruned: 0 });
    expect(spawned).toHaveLength(3);
    expect(spawned.map((s) => s.projectId)).toEqual([1, 2, 3]);
  });

  it('swallows a per-row spawn failure and continues', async () => {
    const projects = new Map([
      [1, { id: 1, path: '/p1', config: {} }],
      [2, { id: 2, path: '/p2', config: {} }],
    ]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { deps, spawned } = makeDeps({
      setting: true,
      rows: [row(1, 0), row(2, 0)],
      knownProjects: projects,
      spawnError: (projectId) => (projectId === 1 ? new Error('bad launch') : null),
    });
    const summary = await restoreShellsAtBoot(deps);
    expect(summary).toEqual({ restored: 1, skipped: 1, pruned: 0 });
    expect(spawned.map((s) => s.projectId)).toEqual([2]);
    warn.mockRestore();
  });

  it('does not fire onRestored when nothing was restored', async () => {
    const { deps, onRestored } = makeDeps({
      setting: true,
      rows: [row(99, 0)],
      knownProjects: new Map(),
    });
    await restoreShellsAtBoot(deps);
    expect(onRestored).not.toHaveBeenCalled();
  });
});
