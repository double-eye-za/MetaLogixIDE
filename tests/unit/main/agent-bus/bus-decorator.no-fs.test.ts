/**
 * The decorator runs on every spawn, so it must touch no filesystem: every `node:fs` and
 * `node:fs/promises` export is wrapped in a spy and none may be called while decorating.
 */
import { describe, expect, it, vi } from 'vitest';
import { busPaths } from '@main/agent-bus/contract';

const fsCalls: string[] = [];

function spied<T extends Record<string, unknown>>(name: string, actual: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(actual)) {
    out[key] = typeof value === 'function'
      ? (...args: unknown[]) => { fsCalls.push(`${name}.${key}`); return (value as (...a: unknown[]) => unknown)(...args); }
      : value;
  }
  return out as T;
}

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...spied('fs', actual), default: spied('fs', actual) };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...spied('fs/promises', actual), default: spied('fs/promises', actual) };
});

describe('bus decorator performs no fs calls', () => {
  it('for agent, shell and other launches', async () => {
    const { createBusDecorator } = await import('@main/agent-bus/bus-decorator');
    const paths = busPaths('/home/u');
    const decorate = createBusDecorator({
      handle: () => ({
        paths,
        baseUrl: () => 'http://127.0.0.1:1/mcp',
        issue: () => ({ token: 't', shellId: 's' }),
        skipFilePath: () => `${paths.runDir}/s.skip`,
        stop: async () => {},
      }),
      shellIntegrationEnabled: () => true,
      rewriteShell: (launch) => launch,
      platform: 'linux',
    });
    fsCalls.length = 0;
    for (const argv of [['claude'], ['codex'], ['opencode'], ['/bin/zsh', '-l'], ['vim']]) {
      decorate(1, 0, { argv, env: {}, cwd: '/p', variant: 'first' });
    }
    expect(fsCalls).toEqual([]);
  });
});
