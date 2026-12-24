// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/renderer/api', () => ({ api: { on: () => () => {}, invoke: async () => ({ projects: [] }) } }));

import { buildSendStatus, formatBytes } from '@renderer/components/ProjectTransferDialog';

describe('buildSendStatus', () => {
  it('describes a clone', () => {
    const s = buildSendStatus({
      deviceName: 'Laptop', projectName: 'demo', bytes: 1024,
      action: 'clone', cloned: true, patchApplied: false, patchSkipped: false,
    });
    expect(s).toContain('Sent "demo" to Laptop');
    expect(s).toContain('cloned from git');
  });

  it('describes a reuse with uncommitted patch applied', () => {
    const s = buildSendStatus({
      deviceName: 'Studio', projectName: 'core', bytes: 5 * 1024 * 1024,
      action: 'reuse', cloned: false, patchApplied: true, patchSkipped: false,
    });
    expect(s).toContain('Sent "core" to Studio');
    expect(s).toContain('5.0 MB');
    expect(s).toContain('reused existing folder');
    expect(s).toContain('uncommitted patch applied');
  });

  it('notes skipped patch', () => {
    const s = buildSendStatus({
      deviceName: 'HomeMac', projectName: 'ide', bytes: 500,
      action: 'mkdir', cloned: false, patchApplied: false, patchSkipped: true,
    });
    expect(s).toContain('created folder');
    expect(s).toContain('patch not applied');
  });
});

describe('formatBytes', () => {
  it('formats under 1KB in bytes', () => expect(formatBytes(512)).toBe('512 B'));
  it('formats under 1MB in KB', () => expect(formatBytes(2048)).toBe('2.0 KB'));
  it('formats over 1MB in MB', () => expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB'));
});
