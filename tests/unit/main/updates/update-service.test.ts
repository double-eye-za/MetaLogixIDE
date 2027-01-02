import { describe, expect, it, vi } from 'vitest';
import { createUpdateService, type UpdateSource } from '@main/updates/update-service';
import { UPDATE_COPY, type UpdateState } from '@shared/updates-contract';

function rig(over: { source?: Partial<UpdateSource> | null; installs?: boolean; automatic?: boolean; live?: number } = {}) {
  const seen: UpdateState[] = [];
  const log = vi.fn();
  const source = over.source === null ? null : { check: vi.fn(async () => '0.4.0'), download: vi.fn(async () => undefined), restart: vi.fn(), ...over.source };
  let live = over.live ?? 0;
  const updates = createUpdateService({
    current: '0.3.7', source, installs: over.installs ?? true, automatic: () => over.automatic ?? true, liveShells: () => live,
    publish: (state) => { seen.push(state); }, log,
  });
  return { updates, seen, log, source, phases: () => seen.map((state) => state.phase), setLive: (count: number) => { live = count; } };
}

describe('looking for a newer version', () => {
  it('finds one, and says so when there is none', async () => {
    const found = rig();
    await expect(found.updates.check()).resolves.toMatchObject({ phase: 'available', next: '0.4.0', current: '0.3.7' });
    expect(found.phases()).toEqual(['checking', 'available']);
    const none = rig({ source: { check: async () => null } });
    await expect(none.updates.check()).resolves.toMatchObject({ phase: 'latest', next: null });
  });

  it('reports a failure only to whoever asked', async () => {
    const check = vi.fn(async (): Promise<string | null> => { throw new Error('offline'); });
    const r = rig({ source: { check } });
    await r.updates.checkQuietly();
    expect(r.updates.get().phase).toBe('idle');
    await expect(r.updates.check()).resolves.toMatchObject({ phase: 'failed', next: null });
    expect(r.log).toHaveBeenCalledTimes(2);
  });

  it('keeps a version it found when a later quiet look fails', async () => {
    const check = vi.fn<UpdateSource['check']>().mockResolvedValueOnce('0.4.0').mockRejectedValue(new Error('offline'));
    const r = rig({ source: { check } });
    await r.updates.checkQuietly();
    await r.updates.checkQuietly();
    expect(r.updates.get()).toMatchObject({ phase: 'available', next: '0.4.0' });
  });

  it('asks once when two looks meet, never when it is turned off, and never from source', async () => {
    const r = rig();
    await Promise.all([r.updates.check(), r.updates.check()]);
    expect(r.source?.check).toHaveBeenCalledOnce();
    const off = rig({ automatic: false });
    await off.updates.checkQuietly();
    expect(off.source?.check).not.toHaveBeenCalled();
    const dev = rig({ source: null });
    await expect(dev.updates.check()).resolves.toMatchObject({ phase: 'off' });
    expect(dev.seen).toEqual([]);
  });
});

describe('getting it', () => {
  it('counts whole percents and is ready at the end', async () => {
    const download: UpdateSource['download'] = async (onPercent) => { for (const at of [0.2, 41.3, 41.9, 100]) onPercent(at); };
    const r = rig({ source: { download } });
    await r.updates.check();
    await expect(r.updates.download()).resolves.toMatchObject({ phase: 'ready', next: '0.4.0' });
    expect(r.seen.filter((state) => state.phase === 'downloading').map((state) => state.percent)).toEqual([0, 41, 100]);
  });

  it('can be tried again after it broke off', async () => {
    const download = vi.fn<UpdateSource['download']>().mockRejectedValueOnce(new Error('cut')).mockResolvedValue(undefined);
    const r = rig({ source: { download } });
    await r.updates.check();
    await expect(r.updates.download()).resolves.toMatchObject({ phase: 'failed', next: '0.4.0' });
    await expect(r.updates.download()).resolves.toMatchObject({ phase: 'ready' });
  });

  it('is not thrown away by a look in the meantime', async () => {
    let finish: () => void = () => undefined;
    const r = rig({ source: { download: () => new Promise<void>((done) => { finish = done; }) } });
    await r.updates.check();
    const running = r.updates.download();
    await r.updates.check();
    expect(r.updates.get().phase).toBe('downloading');
    finish();
    await running;
    await r.updates.check();
    expect(r.updates.get().phase).toBe('ready');
    expect(r.source?.check).toHaveBeenCalledOnce();
  });

  it('fetches nothing where it could not be installed, and nothing before a version was found', async () => {
    const byHand = rig({ installs: false });
    await byHand.updates.check();
    await byHand.updates.download();
    expect(byHand.source?.download).not.toHaveBeenCalled();
    const early = rig();
    await early.updates.download();
    expect(early.source?.download).not.toHaveBeenCalled();
  });
});

describe('restarting', () => {
  it('ends running shells only after somebody agreed', async () => {
    const r = rig({ live: 3 });
    expect(r.updates.install(true)).toEqual({ ok: false, liveShells: 3 });
    await r.updates.check();
    await r.updates.download();
    expect(r.updates.install(false)).toEqual({ ok: false, liveShells: 3 });
    expect(r.source?.restart).not.toHaveBeenCalled();
    expect(r.updates.install(true)).toEqual({ ok: true });
    expect(r.source?.restart).toHaveBeenCalledOnce();
  });

  it('asks nothing when no shell runs', async () => {
    const r = rig();
    await r.updates.check();
    await r.updates.download();
    expect(r.updates.install(false)).toEqual({ ok: true });
  });
});

it('has words for every state', () => {
  const state: UpdateState = { phase: 'idle', current: '0.3.7', next: '0.4.0', percent: 12, installs: true };
  const words = (['off', 'idle', 'checking', 'latest', 'available', 'downloading', 'ready', 'failed'] as const).map((phase) => UPDATE_COPY.state({ ...state, phase }));
  expect(new Set(words).size).toBe(8);
  expect(words.join(' ')).not.toMatch(/undefined|null/);
  expect(UPDATE_COPY.warning(1)).toBe('1 shell is running. A restart ends it, with everything inside.');
  expect(UPDATE_COPY.warning(3)).toContain('3 shells are running. A restart ends them');
});
