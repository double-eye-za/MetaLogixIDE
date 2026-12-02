/**
 * Guards the "metaIDE no longer writes the chat block or nudges agents" rule: no source, test or
 * script in the repo may reference the old stanza writer, the nudge helpers, or the re-onboard IPC.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../../..');
const SELF = relative(ROOT, __filename);
const SCANNED_DIRS = ['src', 'tests', 'scripts'];
const FORBIDDEN = ['ensureAgentStanza', 'nudgeAgentShell', 'buildOnboardingNudge', 'chat:onboard-agent', 'chat/onboard'];

function* walk(dir: string): Generator<string> {
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.(c|m)?(t|j)sx?$/.test(name)) yield full;
  }
}

describe('old chat-block writer is gone', () => {
  it('no module references the stanza writer, the nudge or the re-onboard channel', () => {
    const hits: string[] = [];
    for (const dir of SCANNED_DIRS) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = relative(ROOT, file);
        if (rel === SELF) continue;
        const text = readFileSync(file, 'utf8');
        for (const word of FORBIDDEN) if (text.includes(word)) hits.push(`${rel}: ${word}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('scans the tree it claims to scan', () => {
    const files = [...walk(join(ROOT, 'src'))].map((f) => relative(ROOT, f));
    expect(files).toContain(join('src', 'main', 'index.ts'));
    expect(files).toContain(join('src', 'renderer', 'components', 'AgentChatTab.tsx'));
  });
});
