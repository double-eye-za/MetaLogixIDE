/**
 * The old-block removal offer: which projects are checked and when, what is broadcast, how the
 * Remove and Keep choices are handled, and which projects and files can never be touched.
 */
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@shared/types';

const electron = vi.hoisted(() => ({ handlers: [] as ((e: unknown, win: unknown) => void)[] }));
vi.mock('electron', () => ({
  app: { on: (event: string, cb: (e: unknown, win: unknown) => void) => { if (event === 'browser-window-created') electron.handlers.push(cb); } },
}));

import { LEGACY_BLOCKS } from '@main/agent-bus/legacy-blocks';
import type { LegacyBlockFs } from '@main/agent-bus/legacy-block';
import {
  installLegacyBlockOffer, removeLegacyBlock, declineLegacyBlock, type LegacyOfferServices,
} from '@main/agent-bus/legacy-offer';

const V4 = LEGACY_BLOCKS[3]!.text;

function project(id: number, path: string, extra: Partial<Project> = {}): Project {
  return {
    id, rootId: 1, path, name: `p${id}`, metaprojectProjectId: null, linkedChatChannelId: null, lastOpenedAt: null,
    pinned: false, hidden: false, firstLaunchedAt: null, config: {}, ...extra,
  } as Project;
}

interface Harness {
  services: LegacyOfferServices;
  pty: EventEmitter;
  settings: Map<string, unknown>;
  fs: LegacyBlockFs & { files: Map<string, Buffer>; reads: string[]; writes: string[] };
  offers: unknown[];
  ready: () => void;
}

function harness(projects: Project[], files: Record<string, string> = {}, declined: string[] = []): Harness {
  const pty = new EventEmitter();
  const settings = new Map<string, unknown>([['agent_bus_legacy_declined', declined]]);
  const map = new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]));
  const reads: string[] = [];
  const writes: string[] = [];
  const fs = {
    files: map, reads, writes,
    read: async (p: string) => { reads.push(p); return map.get(p) ?? null; },
    write: async (p: string, d: Uint8Array) => { writes.push(p); map.set(p, Buffer.from(d)); },
  };
  const services = {
    projects: { get: (id: number) => projects.find((p) => p.id === id) ?? null, list: () => projects },
    settings: {
      get: (k: string) => settings.get(k),
      set: (k: string, v: unknown) => { settings.set(k, v); },
    },
    ptyManager: pty,
  } as unknown as LegacyOfferServices;
  const offers: unknown[] = [];
  let readyCb: () => void = () => { throw new Error('renderer-ready hook not installed'); };
  installLegacyBlockOffer({
    services, fs,
    broadcast: (channel, payload) => { offers.push({ channel, ...payload }); },
    onRendererReady: (cb) => { readyCb = cb; return () => { readyCb = () => {}; }; },
  });
  return { services, pty, settings, fs, offers, ready: () => readyCb() };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('installLegacyBlockOffer', () => {
  it('offers nothing before a renderer is ready to show it', async () => {
    const h = harness([project(1, '/a')], { '/a/CLAUDE.md': V4 });
    await flush();
    expect(h.offers).toEqual([]);
    expect(h.fs.reads).toEqual([]);
  });

  it('checks the startup list once a renderer is ready: CLAUDE.md then AGENTS.md, naming each file', async () => {
    const h = harness(
      [project(1, '/a'), project(2, '/b'), project(3, '/c')],
      { '/a/CLAUDE.md': `# a\n\n${V4}`, '/a/AGENTS.md': `${V4}extra\n`, '/b/AGENTS.md': V4, '/c/CLAUDE.md': '# nothing\n' },
    );
    h.ready();
    await flush();
    expect(h.offers).toEqual([
      { channel: 'agent-bus:legacy-offer', projectId: 1, file: 'CLAUDE.md', removable: true },
      { channel: 'agent-bus:legacy-offer', projectId: 1, file: 'AGENTS.md', removable: false },
      { channel: 'agent-bus:legacy-offer', projectId: 2, file: 'AGENTS.md', removable: true },
    ]);
    expect(h.fs.writes).toEqual([]);
  });

  it('reads only CLAUDE.md and AGENTS.md directly inside each project folder', async () => {
    const h = harness([project(1, '/a'), project(2, '/b/../etc')]);
    h.ready();
    await flush();
    expect(h.fs.reads.sort()).toEqual([join('/a', 'AGENTS.md'), join('/a', 'CLAUDE.md'), join('/b/../etc', 'AGENTS.md'), join('/b/../etc', 'CLAUDE.md')].sort());
  });

  it('skips hidden projects', async () => {
    const h = harness([project(1, '/a', { hidden: true })], { '/a/CLAUDE.md': V4 });
    h.ready();
    await flush();
    expect(h.offers).toEqual([]);
    expect(h.fs.reads).toEqual([]);
  });

  it.each(LEGACY_BLOCKS.map((b) => b.version))('never offers a declined project, whatever the version (v%i)', async (version) => {
    const block = LEGACY_BLOCKS[version - 1]!.text;
    const h = harness([project(1, '/a'), project(2, '/b')], { '/a/CLAUDE.md': block, '/b/AGENTS.md': block }, ['/a']);
    h.ready();
    h.pty.emit('spawn', { projectId: 1, shellIndex: 0 });
    await flush();
    expect(h.offers).toEqual([{ channel: 'agent-bus:legacy-offer', projectId: 2, file: 'AGENTS.md', removable: true }]);
    expect(h.fs.reads.some((p) => p.startsWith('/a/'))).toBe(false);
  });

  it('checks again on every renderer load, so a dismissed offer returns after a reload', async () => {
    const h = harness([project(1, '/a')], { '/a/CLAUDE.md': V4 });
    h.ready();
    await flush();
    h.ready();
    await flush();
    expect(h.offers).toHaveLength(2);
  });

  it('checks a project opened after startup when its first shell starts, once per session', async () => {
    const projects = [project(1, '/a')];
    const h = harness(projects, { '/a/CLAUDE.md': V4, '/n/AGENTS.md': V4 });
    h.ready();
    await flush();
    projects.push(project(9, '/n'));
    h.pty.emit('spawn', { projectId: 9, shellIndex: 0 });
    h.pty.emit('spawn', { projectId: 9, shellIndex: 1 });
    h.pty.emit('spawn', { projectId: 1, shellIndex: 2 });
    await flush();
    expect(h.offers).toEqual([
      { channel: 'agent-bus:legacy-offer', projectId: 1, file: 'CLAUDE.md', removable: true },
      { channel: 'agent-bus:legacy-offer', projectId: 9, file: 'AGENTS.md', removable: true },
    ]);
  });

  it('skips remote projects: a shell for a project not in the local list reads nothing', async () => {
    const h = harness([project(1, '/a')]);
    h.pty.emit('spawn', { projectId: 77, shellIndex: 0 });
    await flush();
    expect(h.fs.reads).toEqual([]);
    expect(h.offers).toEqual([]);
  });

  it('keeps going when one project cannot be read', async () => {
    const h = harness([project(1, '/a'), project(2, '/b')], { '/b/CLAUDE.md': V4 });
    const read = h.fs.read;
    h.fs.read = async (p) => { if (p.startsWith('/a/')) throw new Error('EIO'); return read(p); };
    h.ready();
    await flush();
    expect(h.offers).toEqual([{ channel: 'agent-bus:legacy-offer', projectId: 2, file: 'CLAUDE.md', removable: true }]);
  });

  it('stop() detaches from shell starts and renderer loads', async () => {
    const pty = new EventEmitter();
    let readyCb: (() => void) | null = null;
    const offers: unknown[] = [];
    const handle = installLegacyBlockOffer({
      services: { projects: { get: () => project(1, '/a'), list: () => [project(1, '/a')] }, settings: { get: () => [], set: () => {} }, ptyManager: pty } as unknown as LegacyOfferServices,
      fs: { read: async () => Buffer.from(V4), write: async () => {} },
      broadcast: (_c, p) => { offers.push(p); },
      onRendererReady: (cb) => { readyCb = cb; return () => { readyCb = null; }; },
    });
    handle.stop();
    pty.emit('spawn', { projectId: 1, shellIndex: 0 });
    await flush();
    expect(readyCb).toBeNull();
    expect(pty.listenerCount('spawn')).toBe(0);
    expect(offers).toEqual([]);
  });
});

describe('default renderer-ready hook', () => {
  beforeEach(() => { electron.handlers.length = 0; });

  it('checks the startup list each time any window finishes loading', async () => {
    const pty = new EventEmitter();
    const offers: unknown[] = [];
    const handle = installLegacyBlockOffer({
      services: { projects: { get: () => null, list: () => [project(1, '/a')] }, settings: { get: () => [], set: () => {} }, ptyManager: pty } as unknown as LegacyOfferServices,
      fs: { read: async (p) => (p === join('/a', 'CLAUDE.md') ? Buffer.from(V4) : null), write: async () => {} },
      broadcast: (_c, p) => { offers.push(p); },
    });
    expect(electron.handlers).toHaveLength(1);
    const contents = new EventEmitter();
    electron.handlers[0]!({}, { webContents: contents });
    expect(offers).toEqual([]);
    contents.emit('did-finish-load');
    await flush();
    expect(offers).toEqual([{ projectId: 1, file: 'CLAUDE.md', removable: true }]);
    handle.stop();
    contents.emit('did-finish-load');
    await flush();
    expect(offers).toHaveLength(1);
  });
});

describe('removeLegacyBlock (agent-bus:legacy-remove)', () => {
  it('re-classifies at click time: removes an exact block, keeping the prefix', async () => {
    const h = harness([project(1, '/a')], { '/a/CLAUDE.md': `# mine\n\n${V4}` });
    expect(await removeLegacyBlock(h.services, { projectId: 1, file: 'CLAUDE.md' }, h.fs)).toEqual({ removed: true });
    expect(h.fs.files.get('/a/CLAUDE.md')?.toString('utf8')).toBe('# mine\n\n');
  });

  it('refuses a block edited after the offer was made, writing nothing', async () => {
    const h = harness([project(1, '/a')], { '/a/CLAUDE.md': V4 });
    h.ready();
    await flush();
    expect(h.offers).toMatchObject([{ removable: true }]);
    h.fs.files.set('/a/CLAUDE.md', Buffer.from(`${V4}# my notes\n`));
    expect(await removeLegacyBlock(h.services, { projectId: 1, file: 'CLAUDE.md' }, h.fs)).toEqual({ removed: false, reason: 'edited' });
    expect(h.fs.writes).toEqual([]);
  });

  it('reports missing when the block was already removed', async () => {
    const h = harness([project(1, '/a')], { '/a/AGENTS.md': '# mine\n' });
    expect(await removeLegacyBlock(h.services, { projectId: 1, file: 'AGENTS.md' }, h.fs)).toEqual({ removed: false, reason: 'missing' });
  });

  it.each([
    ['a path outside the project', { projectId: 1, file: '../../etc/passwd' }, /file/i],
    ['another file name', { projectId: 1, file: 'README.md' }, /file/i],
    ['a nested path', { projectId: 1, file: 'docs/CLAUDE.md' }, /file/i],
    ['a project that is not local', { projectId: 99, file: 'CLAUDE.md' }, /project/i],
    ['a non-numeric project id', { projectId: '1', file: 'CLAUDE.md' }, /project/i],
  ])('refuses %s without touching the filesystem', async (_label, req, error) => {
    const h = harness([project(1, '/a')], { '/a/CLAUDE.md': V4 });
    await expect(removeLegacyBlock(h.services, req as never, h.fs)).rejects.toThrow(error);
    expect(h.fs.reads).toEqual([]);
    expect(h.fs.writes).toEqual([]);
  });
});

describe('declineLegacyBlock (agent-bus:legacy-decline)', () => {
  it('persists the project path so later checks skip it', async () => {
    const h = harness([project(1, '/a'), project(2, '/b')], { '/a/CLAUDE.md': V4 }, ['/b']);
    expect(declineLegacyBlock(h.services, { projectId: 1 })).toEqual({ ok: true });
    expect(h.settings.get('agent_bus_legacy_declined')).toEqual(['/b', '/a']);
    h.ready();
    await flush();
    expect(h.offers).toEqual([]);
  });

  it('stores each path once', () => {
    const h = harness([project(1, '/a')], {}, ['/a']);
    declineLegacyBlock(h.services, { projectId: 1 });
    expect(h.settings.get('agent_bus_legacy_declined')).toEqual(['/a']);
  });

  it('refuses a project that is not local and stores nothing', () => {
    const h = harness([project(1, '/a')]);
    expect(() => declineLegacyBlock(h.services, { projectId: 5 })).toThrow(/project/i);
    expect(h.settings.get('agent_bus_legacy_declined')).toEqual([]);
  });

  it('tolerates a malformed stored list by replacing it with a clean one', () => {
    const h = harness([project(1, '/a')]);
    h.settings.set('agent_bus_legacy_declined', 'oops');
    declineLegacyBlock(h.services, { projectId: 1 });
    expect(h.settings.get('agent_bus_legacy_declined')).toEqual(['/a']);
  });
});
