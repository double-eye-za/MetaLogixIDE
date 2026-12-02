/**
 * The MCP `instructions` text every agent receives: at most 15 lines, and it must teach the injected chat
 * line format, replying with send_chat to the sender, set_status and read_chat, the Claude tool-search hint,
 * and the writing-style rule.
 */
import { describe, expect, it } from 'vitest';
import { BUS_INSTRUCTIONS, SEND_CHAT_STYLE } from '@main/agent-bus/instructions';

describe('BUS_INSTRUCTIONS', () => {
  it('is at most 15 lines and not empty', () => {
    const lines = BUS_INSTRUCTIONS.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(lines.length).toBeGreaterThanOrEqual(5);
    expect(lines.every((l) => l.trim().length > 0)).toBe(true);
  });

  it('explains the injected [metaide-chat from=… reply=…] line', () => {
    expect(BUS_INSTRUCTIONS).toContain('[metaide-chat from=');
    expect(BUS_INSTRUCTIONS).toContain('reply=');
  });

  it('tells the agent to answer with send_chat to the from family', () => {
    expect(BUS_INSTRUCTIONS).toMatch(/send_chat[^\n]*from/);
  });

  it('names set_status, read_chat and report_issue', () => {
    for (const tool of ['set_status', 'read_chat', 'report_issue'])
      expect(BUS_INSTRUCTIONS).toContain(tool);
  });

  it('carries the Claude tool-search hint for "metaide"', () => {
    expect(BUS_INSTRUCTIONS).toMatch(/tool ?search/i);
    expect(BUS_INSTRUCTIONS).toContain('"metaide"');
  });

  it('carries the writing-style rule, also exported for the send_chat description', () => {
    expect(SEND_CHAT_STYLE).toMatch(/plain language/i);
    expect(SEND_CHAT_STYLE).toMatch(/10th-grade/);
    expect(BUS_INSTRUCTIONS).toContain(SEND_CHAT_STYLE);
  });
});
