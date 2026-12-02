/**
 * The text the agent bus serves as MCP `instructions` to every agent (both protocol eras). At most 15 lines:
 * how chat lines arrive, how to answer, the other tools, Claude's tool-search hint and the writing-style rule.
 * `SEND_CHAT_STYLE` is repeated in the `send_chat` tool description.
 */

/** The writing-style rule for anything an agent posts to the chat. */
export const SEND_CHAT_STYLE =
  'Style: lead with what a human would notice; plain language, about a 10th-grade reading level; one or two sentences.';

/** MCP server instructions for the metaIDE agent bus. */
export const BUS_INSTRUCTIONS = [
  'You are running inside metaIDE, which connects you to the user and to other agents in this project.',
  'A message for you arrives on your input as a line like:',
  '  [metaide-chat from=@claude@mymac reply=<id>] <body>',
  'The sender is in from= (e.g. @human, @codex). To answer, call send_chat with to=[{"agent":"<from family>"}]',
  'and reply_in=<id> when reply= is not "-". Use {"agent":"human"} to talk to the user.',
  'Call set_status with a short label (about six words) whenever your current task shifts.',
  'Call read_chat to catch up on recent messages; call report_issue only for real metaIDE bugs or ideas.',
  'In Claude Code these tools may be deferred: use tool search with "metaide" to find them.',
  SEND_CHAT_STYLE,
].join('\n');
