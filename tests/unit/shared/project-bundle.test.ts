import { describe, it, expect } from 'vitest';
import {
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  encodeBundle,
  decodeBundle,
  isBundleBuffer,
  sanitizeConfigForBundle,
  type ProjectBundle,
} from '@shared/project-bundle';
import type { ProjectConfig } from '@shared/types';

const baseBundle: ProjectBundle = {
  format: BUNDLE_FORMAT,
  version: BUNDLE_VERSION,
  createdAt: '2026-12-24T10:00:00.000Z',
  mode: 'state',
  name: 'demo-project',
  config: { notes: 'hello' },
  gitRemote: { url: 'git@github.com:acme/demo.git', head: 'main' },
  metaideFiles: [
    { relPath: '.metaide/chat.jsonl', contentBase64: Buffer.from('line1\n').toString('base64') },
  ],
  uncommittedPatch: null,
  origin: { hostname: 'laptop.local', platform: 'darwin' },
};

describe('encodeBundle / decodeBundle', () => {
  it('round-trips a bundle through gzip', async () => {
    const buf = await encodeBundle(baseBundle);
    const decoded = await decodeBundle(buf);
    expect(decoded).toEqual(baseBundle);
  });

  it('rejects a buffer that is not a valid bundle', async () => {
    await expect(decodeBundle(Buffer.from('not gzipped json'))).rejects.toThrow();
  });

  it('rejects a bundle with the wrong format tag', async () => {
    const buf = await encodeBundle({ ...baseBundle, format: 'something-else' as never });
    await expect(decodeBundle(buf)).rejects.toThrow(/format/i);
  });

  it('rejects a bundle with an unsupported version', async () => {
    const buf = await encodeBundle({ ...baseBundle, version: 999 as never });
    await expect(decodeBundle(buf)).rejects.toThrow(/version/i);
  });
});

describe('isBundleBuffer', () => {
  it('returns true for a gzip-magic buffer of adequate size', () => {
    const buf = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
    expect(isBundleBuffer(buf)).toBe(true);
  });

  it('returns false for a small or non-gzip buffer', () => {
    expect(isBundleBuffer(Buffer.from([0x00]))).toBe(false);
    expect(isBundleBuffer(Buffer.from('hello world'))).toBe(false);
  });
});

describe('sanitizeConfigForBundle', () => {
  it('drops absolute cwdOverride paths', () => {
    const input: ProjectConfig = { cwdOverride: '/Users/alice/projects/x', notes: 'keep' };
    const out = sanitizeConfigForBundle(input);
    expect(out.cwdOverride).toBeNull();
    expect(out.notes).toBe('keep');
  });

  it('drops env entries that look like secrets', () => {
    const input: ProjectConfig = {
      env: { PATH: '/usr/bin', OPENAI_API_KEY: 'sk-xxx', AWS_SECRET: 'yyy', PROJECT_MODE: 'dev' },
    };
    const out = sanitizeConfigForBundle(input);
    expect(out.env).toEqual({ PATH: '/usr/bin', PROJECT_MODE: 'dev' });
  });

  it('keeps notes, model, launchCmd, cliProfiles, defaultCliName, agentChat', () => {
    const input: ProjectConfig = {
      notes: 'n',
      model: 'opus',
      launchCmd: null,
      cliProfiles: [{ name: 'c', command: 'claude', firstArgv: [], subsequentArgv: [] } as never],
      defaultCliName: 'c',
      agentChat: 'on',
    };
    const out = sanitizeConfigForBundle(input);
    expect(out).toMatchObject({
      notes: 'n', model: 'opus', launchCmd: null, defaultCliName: 'c', agentChat: 'on',
    });
    expect(out.cliProfiles).toHaveLength(1);
  });

  it('drops metaproject link fields — those are host-local pointers', () => {
    const input: ProjectConfig = {
      linkedMetaprojectProjectId: 'proj-123',
      notes: 'ok',
    };
    const out = sanitizeConfigForBundle(input);
    expect(out.linkedMetaprojectProjectId).toBeUndefined();
    expect(out.notes).toBe('ok');
  });
});
