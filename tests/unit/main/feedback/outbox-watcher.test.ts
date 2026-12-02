/**
 * Feedback outbox watcher: the extracted `buildAgentReport` (caps, shell clamping, main-side context), the
 * watcher's unchanged outbox behaviour, and the single shared rate-limiter budget across the outbox path and
 * the agent bus's report_issue path (2 + 1, then a 4th by either path is refused).
 */
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEEDBACK_LIMITS, FEEDBACK_OUTBOX_RELPATH } from '@shared/feedback';
import {
  buildAgentReport,
  startFeedbackWatcher,
  type FeedbackWatcher,
} from '@main/feedback/outbox-watcher';
import { createRateLimiter } from '@main/feedback/rate-limit';
import { submitReport } from '@main/feedback/reporter';

const RUNTIME = { appVersion: '9.9.9', metaprojectOrigin: null };

describe('buildAgentReport', () => {
  it('builds an agent-sourced report with main-side context', () => {
    const report = buildAgentReport(
      { type: 'bug', title: 'Badge wraps', description: 'details', agent: 'codex', shell: 3 },
      RUNTIME,
    );
    expect(report).toEqual({
      type: 'bug',
      title: 'Badge wraps',
      description: 'details',
      source: { kind: 'agent', agent: 'codex', shellIndex: 3 },
      context: {
        appVersion: '9.9.9',
        osPlatform: process.platform,
        osRelease: expect.any(String),
        terminalEngine: 'unknown',
        composedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      },
    });
  });

  it('caps title and description at the shared limits', () => {
    const report = buildAgentReport(
      {
        type: 'idea',
        title: 't'.repeat(FEEDBACK_LIMITS.titleMax + 5),
        description: 'd'.repeat(FEEDBACK_LIMITS.descriptionMax + 5),
        agent: 'claude',
        shell: 0,
      },
      RUNTIME,
    );
    expect(report.title).toHaveLength(FEEDBACK_LIMITS.titleMax);
    expect(report.description).toHaveLength(FEEDBACK_LIMITS.descriptionMax);
  });

  it('defaults a missing description to empty and clamps the shell to a non-negative integer', () => {
    expect(
      buildAgentReport({ type: 'bug', title: 'x', agent: 'claude', shell: -4 }, RUNTIME).source,
    ).toEqual({ kind: 'agent', agent: 'claude', shellIndex: 0 });
    expect(
      buildAgentReport({ type: 'bug', title: 'x', agent: 'claude', shell: 2.9 }, RUNTIME).source,
    ).toMatchObject({ shellIndex: 2 });
    expect(
      buildAgentReport({ type: 'bug', title: 'x', agent: 'claude' }, RUNTIME).description,
    ).toBe('');
    expect(
      buildAgentReport({ type: 'bug', title: 'x', agent: 'claude' }, RUNTIME).source,
    ).toMatchObject({ shellIndex: 0 });
  });
});

describe('startFeedbackWatcher with a shared limiter', () => {
  let watcher: FeedbackWatcher | null = null;
  afterEach(() => {
    watcher?.stop();
    watcher = null;
  });

  const line = (title: string) =>
    `${JSON.stringify({ type: 'bug', title, from: { agent: 'claude', shell: 1 } })}\n`;

  it('submits an outbox line through the injected limiter (unchanged behaviour)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-'));
    const limiter = createRateLimiter();
    const submitted = vi.fn();
    watcher = startFeedbackWatcher({
      projects: [{ id: 4, path: dir }],
      runtime: () => RUNTIME,
      limiter,
      onSubmitted: submitted,
    });
    appendFileSync(join(dir, FEEDBACK_OUTBOX_RELPATH), line('first bug'));
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(submitted.mock.calls[0]![0]).toMatchObject({
      projectId: 4,
      submitted: { ticket: { name: expect.stringContaining('first bug') } },
    });
    expect(limiter.check({ kind: 'agent', agent: 'claude' })).toEqual({
      ok: true,
      retryAfterMs: 0,
    });
  });

  it('skips a malformed or wrong-type line without submitting', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-'));
    const submitted = vi.fn();
    watcher = startFeedbackWatcher({
      projects: [{ id: 4, path: dir }],
      runtime: () => RUNTIME,
      limiter: createRateLimiter(),
      onSubmitted: submitted,
    });
    appendFileSync(
      join(dir, FEEDBACK_OUTBOX_RELPATH),
      `not json\n${JSON.stringify({ type: 'rant', title: 'x', from: { agent: 'claude' } })}\n${line('valid')}`,
    );
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(submitted.mock.calls[0]![0].submitted.ticket.name).toContain('valid');
  });

  it('2 outbox reports + 1 tool report exhaust the budget; a 4th by either path is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-'));
    const limiter = createRateLimiter();
    const submitted = vi.fn();
    const rejected = vi.fn();
    watcher = startFeedbackWatcher({
      projects: [{ id: 4, path: dir }],
      runtime: () => RUNTIME,
      limiter,
      onSubmitted: submitted,
      onRejected: rejected,
    });
    appendFileSync(join(dir, FEEDBACK_OUTBOX_RELPATH), line('one') + line('two'));
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledTimes(2), { timeout: 3000 });

    const viaTool = submitReport(
      buildAgentReport({ type: 'idea', title: 'three', agent: 'claude', shell: 0 }, RUNTIME),
      { limiter },
    );
    expect(viaTool.ok).toBe(true);

    const fourthViaTool = submitReport(
      buildAgentReport({ type: 'idea', title: 'four', agent: 'claude', shell: 0 }, RUNTIME),
      { limiter },
    );
    expect(fourthViaTool.ok).toBe(false);

    appendFileSync(join(dir, FEEDBACK_OUTBOX_RELPATH), line('four by outbox'));
    await vi.waitFor(() => expect(rejected).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(submitted).toHaveBeenCalledTimes(2);
  });
});
