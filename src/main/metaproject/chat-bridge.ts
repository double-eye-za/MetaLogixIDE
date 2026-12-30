/**
 * Bridge: metaproject chat channel → local `.metaide/chat.jsonl` agent bus.
 *
 * Phase B @-tasking (per docs/superpowers/specs/2026-12-25-ide-chat-collab-design.md):
 * when a human posts a message to a metaproject project channel and that message
 * contains an `@agent` mention, we also append the same body to the project's
 * local chat.jsonl. The existing injector in `src/main/chat/inject.ts` then
 * delivers the body into the mentioned agent's PTY on this machine.
 *
 * The bridge is one-way (metaproject → agent bus). The reverse path — agent
 * replies flowing back into the metaproject channel — is a separate chunk.
 *
 * Mentions of `@human` and `@all` are not bridged: the human reads messages
 * in the metaproject channel directly, and broadcasts would duplicate every
 * channel post into every project agent on the machine.
 */
import type { ChatMention } from '@shared/chat';
import { parseMentions } from '@shared/chat-mention';
import type { ChatService } from '@main/chat/service';

export interface MetaprojectChatBridgeInput {
  /** metaproject projectId — matches the local project in the repo. */
  projectId: number;
  /** The raw message body the user typed. */
  body: string;
  /**
   * metaproject channel the message is going to. Not injected into the agent;
   * carried on `from.label` so the agent's log shows "metaproject#<name>".
   */
  channelLabel?: string;
  /**
   * Local chat id of the metaproject message if the composer has one. Used as
   * `reply_in` on the bridged entry so the agent's thread lines up when the
   * reverse path is wired.
   */
  replyIn?: string;
}

export interface MetaprojectChatBridgeDeps {
  chat: ChatService;
}

export interface MetaprojectChatBridgeResult {
  /** `bridged` when the entry hit the bus, `no-agent-mentions` when there was
   *  nothing to bridge, `no-project` when the chat service refused the id. */
  outcome: 'bridged' | 'no-agent-mentions' | 'no-project';
  mentions: ChatMention[];
}

/**
 * Agents are any non-human, non-broadcast mentions. The grammar already gives
 * us lowercase canonical shapes, so the filter is a simple set exclusion.
 */
function agentMentions(all: ChatMention[]): ChatMention[] {
  return all.filter(m => {
    const agent = m.agent?.toLowerCase();
    return !!agent && agent !== 'human' && agent !== 'all';
  });
}

export async function bridgeMetaprojectMessageToAgentBus(
  deps: MetaprojectChatBridgeDeps,
  input: MetaprojectChatBridgeInput,
): Promise<MetaprojectChatBridgeResult> {
  const mentions = agentMentions(parseMentions(input.body));
  if (mentions.length === 0) {
    return { outcome: 'no-agent-mentions', mentions };
  }
  try {
    await deps.chat.append({
      projectId: input.projectId,
      from: {
        agent: 'human',
        shell: 0,
        label: input.channelLabel ? `metaproject#${input.channelLabel}` : 'metaproject',
      },
      to: mentions,
      body: input.body,
      ...(input.replyIn !== undefined ? { reply_in: input.replyIn } : {}),
    });
    return { outcome: 'bridged', mentions };
  } catch {
    return { outcome: 'no-project', mentions };
  }
}
