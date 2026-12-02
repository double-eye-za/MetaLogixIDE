/**
 * Agent bus — old-block removal offer (plan §7 E2E `agent-bus-legacy`).
 *
 * ACs: a project whose CLAUDE.md / AGENTS.md holds a `# metaide-chat-bus@vN` block gets an offer naming the
 * file; Remove deletes only an unedited block (CRLF tolerated) and keeps everything before it byte for
 * byte; an edited block (or one followed by other content) is left alone with "remove it by hand"; Keep is
 * remembered per project across restarts, even for another block version; "Not now" remembers nothing;
 * projects without a marker never see the offer.
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEGACY_BLOCKS } from '../../src/main/agent-bus/legacy-blocks';
import { dirtyPaths, launchBus, relaunch, type BusApp } from './helpers/agent-bus-harness';

test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

const V4 = LEGACY_BLOCKS.find((b) => b.version === 4)!.text;
const V2 = LEGACY_BLOCKS.find((b) => b.version === 2)!.text;
// a prefix with non-ASCII, a CR inside a line and no trailing newline before the marker's own line
const PREFIX = '# Project rules\n\nUse tabs. Ünïcödé — “quotes”.\r stray CR stays.\n\n';
const EDITED = V4.replace('Keep it short', 'Keep it SHORT');

const FILES: Record<string, Record<string, string>> = {
  removable: { 'CLAUDE.md': PREFIX + V4 },
  crlf: { 'AGENTS.md': (PREFIX + V4).replace(/\n/g, '\r\n') },
  edited: { 'CLAUDE.md': PREFIX + EDITED },
  trailing: { 'AGENTS.md': `${PREFIX + V4}\n## Added later by hand\n` },
  keep: { 'CLAUDE.md': PREFIX + V4 },
  nomarker: { 'CLAUDE.md': '# rules\nmetaide-chat-bus is mentioned but not as a marker line\n', 'AGENTS.md': '# agents\n' },
};

let h: BusApp;

const prompt = (win: Page) => win.getByTestId('legacy-block-prompt');

/** Handles every offer the app shows, one at a time; returns `project:file` in order of appearance. */
async function drain(win: Page, act: (project: string, file: string, byHand: boolean) => Promise<'remove' | 'keep' | 'notnow'>): Promise<string[]> {
  const seen: string[] = [];
  const names = Object.keys(FILES);
  for (let i = 0; i < 12; i++) {
    if (!(await prompt(win).isVisible().catch(() => false))) {
      await win.waitForTimeout(1500);
      if (!(await prompt(win).isVisible().catch(() => false))) break;
    }
    let project = '';
    await expect.poll(async () => {
      const text = (await prompt(win).textContent()) ?? '';
      project = names.find((n) => text.startsWith(`${n}: `)) ?? '';
      return project;
    }, { timeout: 10_000, message: `offer names its project: ${(await prompt(win).textContent().catch(() => '?')) ?? ''}` }).not.toBe('');
    const text = (await prompt(win).textContent())!;
    const file = /(CLAUDE\.md|AGENTS\.md) still has the old metaIDE chat block/.exec(text)![1]!;
    const byHand = /Remove it by hand/.test(text);
    expect(await prompt(win).getByRole('button', { name: 'Remove', exact: true }).count(), `${project}: Remove button iff removable`).toBe(byHand ? 0 : 1);
    seen.push(`${project}:${file}`);
    const action = await act(project, file, byHand);
    if (action === 'remove') await prompt(win).getByRole('button', { name: 'Remove', exact: true }).click();
    else if (action === 'keep') await prompt(win).getByRole('button', { name: 'Keep', exact: true }).click();
    else await prompt(win).getByRole('button', { name: 'Not now' }).click();
    // the prompt moves on to the next offer (or closes)
    await expect.poll(async () => ((await prompt(win).textContent({ timeout: 1000 }).catch(() => '')) ?? '').startsWith(`${project}: `) ? 'same' : 'next', { timeout: 10_000, message: `offer for ${project} goes away after ${action}` }).toBe('next');
  }
  return seen;
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  // seed self-check: the edit really changes the block, and the prefix has no marker of its own
  if (EDITED === V4 || !V4.startsWith('# metaide-chat-bus@v4\n') || PREFIX.includes('metaide-chat-bus@')) throw new Error('legacy fixture is not what the spec assumes');
  h = await launchBus({ projects: Object.keys(FILES), projectFiles: FILES, warm: true, firstLaunch: 'plain' });
});

test.afterAll(async () => { await h?.close(); });

test('offers name the file; Remove strips only an unedited block; edited or followed blocks are left for the user', async () => {
  const seen = await drain(h.win, async (project, _file, byHand) => {
    if (project === 'edited' || project === 'trailing') {
      expect(byHand, `${project} must be by hand`).toBe(true);
      await expect(prompt(h.win)).toContainText('Remove it by hand');
      return 'notnow';
    }
    if (project === 'keep') return 'keep';
    expect(byHand, `${project} is removable`).toBe(false);
    return 'remove';
  });
  test.info().annotations.push({ type: 'offers', description: JSON.stringify(seen) });
  expect([...seen].sort()).toEqual(['crlf:AGENTS.md', 'edited:CLAUDE.md', 'keep:CLAUDE.md', 'removable:CLAUDE.md', 'trailing:AGENTS.md']);
  // no marker → no offer (positive control: five other projects were offered in the same session)
  expect(seen.some((s) => s.startsWith('nomarker:'))).toBe(false);

  // removed: everything before the marker kept byte for byte, file kept
  await expect.poll(() => readFileSync(join(h.dir('removable'), 'CLAUDE.md'), 'utf8')).toBe(PREFIX);
  await expect.poll(() => readFileSync(join(h.dir('crlf'), 'AGENTS.md'), 'utf8')).toBe(PREFIX.replace(/\n/g, '\r\n'));
  expect(dirtyPaths(h.dir('removable')).filter((p) => !p.startsWith('.metaide/'))).toEqual(['CLAUDE.md']);
  // left alone
  expect(readFileSync(join(h.dir('edited'), 'CLAUDE.md'), 'utf8')).toBe(PREFIX + EDITED);
  expect(readFileSync(join(h.dir('trailing'), 'AGENTS.md'), 'utf8')).toBe(FILES.trailing!['AGENTS.md']);
  expect(readFileSync(join(h.dir('keep'), 'CLAUDE.md'), 'utf8')).toBe(PREFIX + V4);
  for (const p of ['edited', 'trailing', 'keep', 'nomarker']) expect(dirtyPaths(h.dir(p)).filter((x) => !x.startsWith('.metaide/')), p).toEqual([]);
});

test('Keep is remembered across a restart, even for another block version; Not now is not', async () => {
  // the declined project now carries a different block version
  writeFileSync(join(h.dir('keep'), 'CLAUDE.md'), PREFIX + V2);
  // a block left in a once-removed project's other file shows up again
  writeFileSync(join(h.dir('removable'), 'AGENTS.md'), V4);
  h = await relaunch(h);
  const seen = await drain(h.win, async () => 'notnow');
  test.info().annotations.push({ type: 'offers-after-restart', description: JSON.stringify(seen) });
  expect(seen.some((s) => s.startsWith('keep:'))).toBe(false);
  // positive controls: Not now and new markers are offered again
  expect([...seen].sort()).toEqual(['edited:CLAUDE.md', 'removable:AGENTS.md', 'trailing:AGENTS.md']);
  expect(readFileSync(join(h.dir('keep'), 'CLAUDE.md'), 'utf8')).toBe(PREFIX + V2);
});
