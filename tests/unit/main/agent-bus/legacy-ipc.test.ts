/**
 * The `agent-bus:legacy-remove` and `agent-bus:legacy-decline` IPC handlers against a real project
 * folder: the renderer's Remove and Keep buttons land here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => tmpdir(), on: () => {}, whenReady: () => Promise.resolve(), isReady: () => true },
  dialog: {}, nativeImage: {}, nativeTheme: {}, shell: {},
}));

import { handlers } from '@main/ipc/register';
import type { Services } from '@main/services';
import { LEGACY_BLOCKS } from '@main/agent-bus/legacy-blocks';

let dir: string;
let declined: string[];
let services: Services;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'legacy-ipc-'));
  declined = [];
  services = {
    projects: { get: (id: number) => (id === 4 ? { id, path: dir, name: 'p', hidden: false } : null), list: () => [] },
    settings: {
      get: (k: string) => (k === 'agent_bus_legacy_declined' ? declined : undefined),
      set: (k: string, v: string[]) => { if (k === 'agent_bus_legacy_declined') declined = v; },
    },
  } as unknown as Services;
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('agent-bus:legacy-remove', () => {
  it('removes an unedited block and keeps the text before it', async () => {
    writeFileSync(join(dir, 'AGENTS.md'), `# rules\n\n${LEGACY_BLOCKS[2]!.text}`);
    expect(await handlers['agent-bus:legacy-remove'](services, { projectId: 4, file: 'AGENTS.md' })).toEqual({ removed: true });
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('# rules\n\n');
  });

  it('leaves an edited block alone and says why', async () => {
    const text = `${LEGACY_BLOCKS[3]!.text}\nmine\n`;
    writeFileSync(join(dir, 'CLAUDE.md'), text);
    expect(await handlers['agent-bus:legacy-remove'](services, { projectId: 4, file: 'CLAUDE.md' })).toEqual({ removed: false, reason: 'edited' });
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe(text);
  });

  it('rejects a file name that would leave the project folder', async () => {
    await expect(handlers['agent-bus:legacy-remove'](services, { projectId: 4, file: '../CLAUDE.md' as 'CLAUDE.md' })).rejects.toThrow();
  });
});

describe('agent-bus:legacy-decline', () => {
  it('stores the project path', async () => {
    expect(await handlers['agent-bus:legacy-decline'](services, { projectId: 4 })).toEqual({ ok: true });
    expect(declined).toEqual([dir]);
  });

  it('rejects an unknown project', async () => {
    await expect(handlers['agent-bus:legacy-decline'](services, { projectId: 5 })).rejects.toThrow();
    expect(declined).toEqual([]);
  });
});
