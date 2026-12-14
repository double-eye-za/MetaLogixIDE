import { describe, it, expect } from 'vitest';
import {
  finishedHeadline, firstReplyLine, formatDuration, lastReplyText, needsInputHeadline, noticePlace, oneLine, toolRequest,
} from '@main/notifications/notification-content';
import { shellTabOf } from '@main/notifications/shell-tab';

describe('notification wording', () => {
  it('names the tab only when the project has several open', () => {
    expect(noticePlace('RoadCover', null)).toBe('RoadCover');
    expect(noticePlace('RoadCover', { position: 1, count: 1, label: 'Claude' })).toBe('RoadCover');
    expect(noticePlace('RoadCover', { position: 2, count: 3, label: 'Claude' })).toBe('RoadCover (tab 2)');
  });

  it.each([[0, '0s'], [42_000, '42s'], [252_000, '4m 12s'], [3_900_000, '1h 5m']])('formatDuration(%d) = %s', (ms, out) => {
    expect(formatDuration(ms)).toBe(out);
  });

  it('headlines say what Claude needs or that it finished', () => {
    expect(needsInputHeadline('permission_prompt')).toBe('Claude needs permission');
    expect(needsInputHeadline('elicitation_dialog')).toBe('Claude has a question');
    expect(needsInputHeadline('agent_needs_input')).toBe('Claude needs your input');
    expect(finishedHeadline(null)).toBeNull();
    expect(finishedHeadline(252_000)).toBe('4m 12s');
  });

  it.each([
    ['Bash', 'npm test -- --watch', 'Wants to run: npm test -- --watch'],
    ['Edit', 'D:\\Work\\app\\src\\login.ts', 'Wants to edit: …/src/login.ts'],
    ['Write', '/home/x/proj/README.md', 'Wants to write: …/proj/README.md'],
    ['WebFetch', 'https://example.com/a', 'Wants to open: https://example.com/a'],
    ['WebSearch', 'electron toast', 'Wants to search the web for: electron toast'],
    ['mcp__github__create_issue', null, 'Wants to use github: create issue'],
    ['Bash', null, 'Wants to run a command'],
  ])('toolRequest(%s, %s)', (tool, target, out) => {
    expect(toolRequest(tool, target)).toBe(out);
  });

  it('has no tool request without a tool', () => {
    expect(toolRequest(null, 'x')).toBeNull();
  });

  it('oneLine collapses whitespace, strips control characters and cuts with an ellipsis', () => {
    expect(oneLine('a\n\tb\x07c')).toBe('a b c');
    expect(oneLine('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`);
  });

  it('firstReplyLine skips blank lines and code, and drops Markdown', () => {
    expect(firstReplyLine('\n```ts\nconst a = 1;\n```\n## **Fixed** the `login` redirect\nMore detail')).toBe('Fixed the login redirect');
    expect(firstReplyLine('- See [the docs](https://x.y) for more')).toBe('See the docs for more');
    expect(firstReplyLine('   \n---\n')).toBeNull();
  });

  it('lastReplyText reads the last main-thread text reply from a transcript tail', () => {
    const reply = (text: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] }, ...extra });
    const toolOnly = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
    const tail = ['cut-off line"text"assistant', reply('First answer'), reply('Second answer'), reply('subagent', { isSidechain: true }), toolOnly, ''].join('\n');
    expect(lastReplyText(tail)).toBe('Second answer');
    expect(lastReplyText(toolOnly)).toBeNull();
  });
});

describe('session names in notification places', () => {
  it('shows the session name even when the project has one tab', () => {
    expect(noticePlace('RoadCover', { position: 1, count: 1, label: 'Claude', sessionName: 'Fix PR conflicts' })).toBe('RoadCover (Fix PR conflicts)');
  });
  it('shows the session name instead of the tab number with several tabs', () => {
    expect(noticePlace('RoadCover', { position: 2, count: 3, label: 'Claude', sessionName: 'Fix PR conflicts' })).toBe('RoadCover (Fix PR conflicts)');
  });
  it('falls back to the tab number when the name is missing or blank', () => {
    expect(noticePlace('RoadCover', { position: 2, count: 3, label: 'Claude', sessionName: null })).toBe('RoadCover (tab 2)');
    expect(noticePlace('RoadCover', { position: 2, count: 3, label: 'Claude', sessionName: '  ' })).toBe('RoadCover (tab 2)');
    expect(noticePlace('RoadCover', { position: 1, count: 1, label: 'Claude', sessionName: null })).toBe('RoadCover');
  });
  it('truncates long names', () => {
    const out = noticePlace('RoadCover', { position: 1, count: 1, label: 'Claude', sessionName: 'x'.repeat(100) });
    expect(out).toBe(`RoadCover (${'x'.repeat(59)}…)`);
  });
  it('shellTabOf passes the session name through', () => {
    const live = [{ projectId: 1, shellIndex: 0 }, { projectId: 1, shellIndex: 3 }];
    const tab = shellTabOf({ projectId: 1, shellIndex: 3 }, live, () => ['claude'], (p, i) => (p === 1 && i === 3 ? 'Fix PR conflicts' : null));
    expect(tab?.sessionName).toBe('Fix PR conflicts');
    expect(shellTabOf({ projectId: 1, shellIndex: 0 }, live, () => ['claude'], () => null)?.sessionName).toBeNull();
  });
});

describe('shellTabOf', () => {
  const live = [{ projectId: 1, shellIndex: 3 }, { projectId: 2, shellIndex: 0 }, { projectId: 1, shellIndex: 0 }];
  const argv = (_p: number, i: number) => (i === 3 ? ['C:\\Users\\x\\bin\\claude.cmd', '--continue'] : ['bash']);

  it('gives the 1-based position among the project\u2019s open tabs and a clean label', () => {
    expect(shellTabOf({ projectId: 1, shellIndex: 3 }, live, argv)).toEqual({ position: 2, count: 2, label: 'Claude', sessionName: null });
    expect(shellTabOf({ projectId: 1, shellIndex: 0 }, live, argv)).toEqual({ position: 1, count: 2, label: 'Terminal', sessionName: null });
  });

  it('is null for a shell that is not open', () => {
    expect(shellTabOf({ projectId: 1, shellIndex: 9 }, live, argv)).toBeNull();
  });
});
