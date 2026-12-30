/**
 * Phase B hand-over announcement — picks the channel to post into and formats the body.
 * Pure logic + one send-message IPC call; the caller supplies the invoker so this stays
 * trivially testable and framework-free.
 */
import type { IpcContract } from '@shared/ipc-contract';

export interface HandOverChannelSummary {
  readonly id: number;
  readonly project_id: number | null;
  readonly name: string;
}

export interface PickHandOverChannelInput {
  readonly branch: string;
  readonly remoteProjectId: number | null;
  readonly channels: readonly HandOverChannelSummary[];
}

/**
 * Pick a channel to drop the hand-over notice into. Prefers a channel in the
 * same project whose name matches the branch; otherwise falls back to the
 * first channel in that project. Returns null when no reasonable choice
 * exists (not linked, no channels, or only cross-project channels).
 */
export function pickHandOverChannel(input: PickHandOverChannelInput): HandOverChannelSummary | null {
  if (input.remoteProjectId == null) return null;
  const projectChannels = input.channels.filter(c => c.project_id === input.remoteProjectId);
  if (projectChannels.length === 0) return null;
  const branchLower = input.branch.toLowerCase();
  const exact = projectChannels.find(c => c.name.toLowerCase() === branchLower);
  if (exact) return exact;
  const slashMatch = projectChannels.find(c => c.name.toLowerCase().endsWith('/' + branchLower));
  if (slashMatch) return slashMatch;
  return projectChannels[0] ?? null;
}

export function formatHandOverBody(input: { self: string; branch: string; peer: string }): string {
  return `${input.self} handed \`${input.branch}\` to ${input.peer}`;
}

export interface AnnounceHandOverDeps {
  invoke: <C extends keyof IpcContract>(channel: C, req: IpcContract[C]['request']) => Promise<IpcContract[C]['response']>;
}

export interface AnnounceHandOverInput {
  readonly epoch: number;
  readonly remoteProjectId: number | null;
  readonly channels: readonly HandOverChannelSummary[];
  readonly branch: string;
  readonly self: string;
  readonly peer: string;
}

/** Posts the announcement into the picked channel; returns the channel + body or null when there is no channel to post to. */
export async function announceHandOver(deps: AnnounceHandOverDeps, input: AnnounceHandOverInput): Promise<{ channel: HandOverChannelSummary; body: string } | null> {
  const channel = pickHandOverChannel({ branch: input.branch, remoteProjectId: input.remoteProjectId, channels: input.channels });
  if (!channel) return null;
  const body = formatHandOverBody({ self: input.self, branch: input.branch, peer: input.peer });
  await deps.invoke('metaproject:send-message', {
    epoch: input.epoch,
    projectId: input.remoteProjectId!,
    channelId: channel.id,
    message: body,
  });
  return { channel, body };
}
