// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/renderer/api', () => ({ api: { on: () => () => {}, invoke: async () => ({ projects: [] }) } }));

import { buildImportStatus, formatBytes } from '@renderer/components/ProjectTransferDialog';
import type { Project } from '@shared/types';

const project: Project = {
  id: 1, rootId: 1, path: '/r/demo', name: 'demo',
  metaprojectProjectId: null, linkedChatChannelId: null, lastOpenedAt: null,
  pinned: false, hidden: false, firstLaunchedAt: null, config: {},
};

describe('buildImportStatus', () => {
  it('describes a clone with .metaide files restored', () => {
    const s = buildImportStatus({ project, action: 'clone', writtenFiles: ['.metaide/chat.jsonl'], skippedFiles: [], cloned: true, patchApplied: false, patchSkipped: false });
    expect(s).toContain('Imported "demo"');
    expect(s).toContain('cloned from git');
    expect(s).toContain('1 .metaide file restored');
  });

  it('describes a reuse with skipped files', () => {
    const s = buildImportStatus({ project, action: 'reuse', writtenFiles: ['.metaide/a', '.metaide/b'], skippedFiles: [{ relPath: '../evil' }], cloned: false, patchApplied: false, patchSkipped: false });
    expect(s).toContain('reused existing folder');
    expect(s).toContain('2 .metaide files restored');
    expect(s).toContain('1 skipped');
  });

  it('notes patch applied vs skipped', () => {
    const applied = buildImportStatus({ project, action: 'mkdir', writtenFiles: [], skippedFiles: [], cloned: false, patchApplied: true, patchSkipped: false });
    expect(applied).toContain('uncommitted patch applied');
    const skipped = buildImportStatus({ project, action: 'reuse', writtenFiles: [], skippedFiles: [], cloned: false, patchApplied: false, patchSkipped: true });
    expect(skipped).toContain('patch not applied');
  });
});

describe('formatBytes', () => {
  it('formats under 1KB in bytes', () => expect(formatBytes(512)).toBe('512 B'));
  it('formats under 1MB in KB', () => expect(formatBytes(2048)).toBe('2.0 KB'));
  it('formats over 1MB in MB', () => expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB'));
});
