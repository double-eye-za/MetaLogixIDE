/**
 * Replay-test harness over the real agent-bus MCP handler (src/main/agent-bus/mcp-handler.ts): the real tool
 * schemas and instructions, with each tool's `run` replaced by a recorder so the replay asserts protocol
 * behaviour and what reaches the tool, not chat or feedback side effects.
 */
import { createBusMcpHandler, type BusMcpHandler } from '@main/agent-bus/mcp-handler';
import { createBusTools, type BusRequestContext, type BusTool } from '@main/agent-bus/tools';
import { TOOL_NAMES } from '@main/agent-bus/contract';
import { BUS_INSTRUCTIONS } from '@main/agent-bus/instructions';

export { BUS_INSTRUCTIONS };
export type { NodeRequestLike, NodeResponseLike } from '@main/agent-bus/mcp-handler';

/** The four tools the bus exposes, in registration order. */
export const BUS_TOOL_NAMES = TOOL_NAMES;

/** One tool invocation as seen by the recorder. */
export interface ToolCallRecord {
  tool: string;
  args: unknown;
  ctx: BusRequestContext;
}

const unusedDeps = {
  chat: () => undefined,
  intent: () => undefined,
  limiter: () => undefined,
  runtime: () => ({ appVersion: '0.0.0', metaprojectOrigin: null }),
};

/** Builds the real handler with recording tools; `onCall` returns each tool's text result. */
export function buildBusMcpHandler(onCall: (record: ToolCallRecord) => string): BusMcpHandler {
  const tools: BusTool[] = createBusTools(unusedDeps).map((tool) => ({
    ...tool,
    run: async (ctx, args) => ({ text: onCall({ tool: tool.name, args, ctx }) }),
  }));
  return createBusMcpHandler({
    tools,
    instructions: BUS_INSTRUCTIONS,
    version: '0.0.0-test',
    maxBodyBytes: 64 * 1024,
  });
}
