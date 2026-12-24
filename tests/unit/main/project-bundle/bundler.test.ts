import { describe, it, expect } from 'vitest';
import { bundleProject, type BundleDeps } from '@main/project-bundle/bundler';
import { BUNDLE_FORMAT, BUNDLE_VERSION } from '@shared/project-bundle';
import type { Project } from '@shared/types';

const baseProject: Project = {
  id: 1,
  rootId: 7,
  path: '/Users/a/code/demo',
  name: 'demo',
  metaprojectProjectId: 'host-local-123',
  linkedChatChannelId: null,
  lastOpenedAt: null,
  pinned: false,
  hidden: false,
  firstLaunchedAt: null,
  config: {
    notes: 'carry me',
    env: { OPENAI_API_KEY: 'sk-nope', PATH: '/usr/bin' },
    linkedMetaprojectProjectId: 'host-local-123',
  },
};

function makeDeps(files: Record<string, string>, remote?: { url?: string; head?: string }, patch?: string): BundleDeps {
  return {
    readMetaideFiles: async () => Object.entries(files).map(([relPath, content]) => ({
      relPath, contentBase64: Buffer.from(content).toString('base64'),
    })),
    gitRemote: async () => remote && remote.url ? { url: remote.url, head: remote.head ?? 'main' } : null,
    gitUncommittedPatch: async () => patch ?? null,
    hostname: () => 'test-host',
    platform: () => 'darwin',
    now: () => new Date('2026-12-24T00:00:00.000Z'),
  };
}

describe('bundleProject', () => {
  it('builds a minimal bundle with sanitized config and no file payloads', async () => {
    const deps = makeDeps({ '.metaide/chat.jsonl': 'x\n' }, { url: 'git@github.com:a/b.git' });
    const bundle = await bundleProject({ project: baseProject, mode: 'minimal', deps });
    expect(bundle.format).toBe(BUNDLE_FORMAT);
    expect(bundle.version).toBe(BUNDLE_VERSION);
    expect(bundle.mode).toBe('minimal');
    expect(bundle.name).toBe('demo');
    expect(bundle.config.env).toEqual({ PATH: '/usr/bin' }); // secrets stripped
    expect(bundle.config.linkedMetaprojectProjectId).toBeUndefined();
    expect(bundle.metaideFiles).toEqual([]); // minimal carries no .metaide state
    expect(bundle.gitRemote?.url).toBe('git@github.com:a/b.git');
    expect(bundle.uncommittedPatch).toBeNull();
    expect(bundle.origin?.hostname).toBe('test-host');
  });

  it('state mode includes .metaide files but no uncommitted patch', async () => {
    const deps = makeDeps(
      { '.metaide/chat.jsonl': 'a\n', '.metaide/activity.jsonl': 'b\n' },
      { url: 'git@github.com:a/b.git' },
      'dirty patch body',
    );
    const bundle = await bundleProject({ project: baseProject, mode: 'state', deps });
    expect(bundle.metaideFiles).toHaveLength(2);
    const chat = bundle.metaideFiles.find(f => f.relPath === '.metaide/chat.jsonl');
    expect(chat).toBeTruthy();
    expect(Buffer.from(chat!.contentBase64, 'base64').toString()).toBe('a\n');
    expect(bundle.uncommittedPatch).toBeNull();
  });

  it('full mode includes .metaide files AND uncommitted patch', async () => {
    const deps = makeDeps(
      { '.metaide/chat.jsonl': 'a\n' },
      { url: 'git@github.com:a/b.git' },
      'diff --git ...\n+line',
    );
    const bundle = await bundleProject({ project: baseProject, mode: 'full', deps });
    expect(bundle.metaideFiles).toHaveLength(1);
    expect(bundle.uncommittedPatch).toBe('diff --git ...\n+line');
  });

  it('handles a project with no git remote', async () => {
    const deps = makeDeps({}, undefined);
    const bundle = await bundleProject({ project: baseProject, mode: 'minimal', deps });
    expect(bundle.gitRemote).toBeNull();
  });
});
