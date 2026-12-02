/**
 * Validator and rotation coverage for the agent-intent watcher. Same
 * defensiveness contract as the chat outbox: a malformed line is
 * silently dropped so a chatty agent writing nonsense can't crash
 * main or poison the status badge.
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { __test__, maybeRotateIntent, INTENT_MAX_BYTES, INTENT_RELPATH, startIntentWatcher, type IntentChangedPayload } from '@main/chat/intent-watcher';
import { INTENT_TEXT_MAX } from '@shared/intent';

const { validateIntentLine } = __test__;

describe('intent validateIntentLine', () => {
  it('accepts a minimal well-formed line', () => {
    expect(validateIntentLine({ from: { agent: 'claude', shell: 0 }, text: 'writing tests' })).toEqual({
      from: { agent: 'claude', shell: 0 },
      text: 'writing tests',
    });
  });

  it('trims whitespace around text so a stray newline survives', () => {
    const res = validateIntentLine({ from: { agent: 'codex', shell: 2 }, text: '  on it  ' });
    expect(res?.text).toBe('on it');
  });

  it('rejects missing from', () => {
    expect(validateIntentLine({ text: 'hi' })).toBeNull();
  });

  it('rejects non-string agent', () => {
    expect(validateIntentLine({ from: { agent: 7, shell: 0 }, text: 'hi' })).toBeNull();
  });

  it('rejects non-number shell', () => {
    expect(validateIntentLine({ from: { agent: 'claude', shell: '0' }, text: 'hi' })).toBeNull();
  });

  it('rejects empty text (whitespace only) — a blank badge is noise', () => {
    expect(validateIntentLine({ from: { agent: 'claude', shell: 0 }, text: '   ' })).toBeNull();
  });

  it('rejects missing text', () => {
    expect(validateIntentLine({ from: { agent: 'claude', shell: 0 } })).toBeNull();
  });

  it('rejects non-object input (null, string, array, number)', () => {
    expect(validateIntentLine(null)).toBeNull();
    expect(validateIntentLine('hi')).toBeNull();
    expect(validateIntentLine([])).toBeNull();
    expect(validateIntentLine(42)).toBeNull();
  });
});

describe('maybeRotateIntent', () => {
  it('leaves a small file alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'intent-rot-'));
    const path = join(dir, 'intent-outbox.jsonl');
    writeFileSync(path, 'small');
    expect(maybeRotateIntent(path, 1024)).toBe(false);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(`${path}.old`)).toBe(false);
  });

  it('is a no-op when the file does not exist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'intent-rot-'));
    expect(maybeRotateIntent(join(dir, 'intent-outbox.jsonl'))).toBe(false);
  });

  it('moves an oversized file to .old and leaves the path free for a fresh one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'intent-rot-'));
    const path = join(dir, 'intent-outbox.jsonl');
    writeFileSync(path, 'x'.repeat(2048));
    expect(maybeRotateIntent(path, 1024)).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.old`)).toBe(true);
    expect(statSync(`${path}.old`).size).toBe(2048);
  });

  it('a second rotation overwrites the prior .old so disk usage stays bounded', () => {
    const dir = mkdtempSync(join(tmpdir(), 'intent-rot-'));
    const path = join(dir, 'intent-outbox.jsonl');
    writeFileSync(path, 'x'.repeat(2048));
    maybeRotateIntent(path, 1024);
    writeFileSync(path, 'y'.repeat(4096));
    expect(maybeRotateIntent(path, 1024)).toBe(true);
    expect(statSync(`${path}.old`).size).toBe(4096);
  });

  it('uses the 1 MiB default cap', () => {
    expect(INTENT_MAX_BYTES).toBe(1 << 20);
  });
});

describe('IntentWatcher.set (agent-bus set_status path)', () => {
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'intent-set-'));
    const changed: IntentChangedPayload[] = [];
    const watcher = startIntentWatcher({ projects: [{ id: 7, path: dir }], onChanged: (p) => changed.push(p) });
    return { dir, changed, watcher };
  };

  it('sets the badge and fires onChanged with the update', () => {
    const { changed, watcher } = setup();
    expect(watcher.set(7, { agent: 'claude', shell: 2, text: 'writing tests' })).toBe('set');
    expect(changed).toEqual([{ projectId: 7, update: { agent: 'claude', shell: 2, text: 'writing tests', ts: expect.any(String) } }]);
    expect(watcher.list(7)).toEqual([changed[0]!.update]);
    watcher.stop();
  });

  it('latest wins per agent and shell; other shells are kept apart', () => {
    const { watcher } = setup();
    watcher.set(7, { agent: 'claude', shell: 0, text: 'first' });
    watcher.set(7, { agent: 'claude', shell: 1, text: 'other shell' });
    watcher.set(7, { agent: 'claude', shell: 0, text: 'second' });
    expect(watcher.list(7).map((u) => `${u.shell}:${u.text}`).sort()).toEqual(['0:second', '1:other shell']);
    watcher.stop();
  });

  it('dedupes an identical text from the same shell', () => {
    const { changed, watcher } = setup();
    watcher.set(7, { agent: 'codex', shell: 0, text: 'same' });
    expect(watcher.set(7, { agent: 'codex', shell: 0, text: '  same  ' })).toBe('unchanged');
    expect(changed).toHaveLength(1);
    watcher.stop();
  });

  it('trims and truncates to INTENT_TEXT_MAX like the outbox path', () => {
    const { changed, watcher } = setup();
    watcher.set(7, { agent: 'claude', shell: 0, text: `  ${'x'.repeat(INTENT_TEXT_MAX + 20)}  ` });
    expect(changed[0]!.update.text).toBe('x'.repeat(INTENT_TEXT_MAX));
    watcher.stop();
  });

  it('refuses whitespace-only text without firing', () => {
    const { changed, watcher } = setup();
    expect(watcher.set(7, { agent: 'claude', shell: 0, text: '   ' })).toBe('empty');
    expect(changed).toEqual([]);
    watcher.stop();
  });

  it('reports an unknown project without firing', () => {
    const { changed, watcher } = setup();
    expect(watcher.set(99, { agent: 'claude', shell: 0, text: 'hi' })).toBe('unknown-project');
    expect(changed).toEqual([]);
    watcher.stop();
  });

  it('shares dedupe with the outbox path: a set after the same outbox line is unchanged', async () => {
    const { dir, changed, watcher } = setup();
    writeFileSync(join(dir, INTENT_RELPATH), '{"from":{"agent":"claude","shell":0},"text":"from outbox"}\n');
    await vi.waitFor(() => expect(changed).toHaveLength(1), { timeout: 3000 });
    expect(watcher.set(7, { agent: 'claude', shell: 0, text: 'from outbox' })).toBe('unchanged');
    expect(changed).toHaveLength(1);
    watcher.stop();
  });

  it('a throwing onChanged does not break set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'intent-set-'));
    const watcher = startIntentWatcher({ projects: [{ id: 7, path: dir }], onChanged: () => { throw new Error('boom'); } });
    expect(watcher.set(7, { agent: 'claude', shell: 0, text: 'ok' })).toBe('set');
    expect(watcher.list(7)).toHaveLength(1);
    watcher.stop();
  });
});
