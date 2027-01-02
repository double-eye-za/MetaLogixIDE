import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '@renderer/api';
import { useOptionalMetaprojectSession } from '@renderer/metaproject/session';
import { useChatUnread } from '@renderer/metaproject/chat-unread';
import { useChatPins } from '@renderer/metaproject/chat-pins';
import { useHandedOverBranches, type HandedOverBranch } from '@renderer/metaproject/handed-over-branches';
import { useAgentIntent, type IntentView } from '@renderer/hooks/useAgentIntent';
import type { FoundTicket, MetaprojectAssignment, MetaprojectSessionSnapshot } from '@shared/metaproject-contract';
import type { Load } from '@renderer/metaproject/useAssignment';
import { TicketBranchStart } from '@renderer/metaproject/TicketBranchStart';
import { TicketLine } from '@renderer/metaproject/TicketLine';
import { linkedFolder, ticketKeyOf, useTickets, type LinkedFolder } from '@renderer/metaproject/useTickets';
import type { Project } from '@shared/types';
import type { BranchOption } from '@shared/worktree-types';

interface Props {
  projectId: number | null;
  assignment: Load<MetaprojectAssignment>;
  /** Fired when the user clicks a channel row; the host switches to the Chat view and activates this channel. */
  onOpenChannel: (channelId: number) => void;
  /** Opens a folder as a project. With it, a branch can be started from a ticket. */
  onOpenProject?: (project: Project) => unknown;
  /** Shows the ticket of a branch in the board panel. Absent: the branches come without their tickets. */
  onOpenTicket?: (found: FoundTicket) => void;
  /** Phase B hand-over: host opens the project-transfer dialog with the current project selected and this branch name remembered for the success toast. */
  onHandOverBranch?: (branchName: string) => void;
}

interface GitStatus { branch: string | null; ahead: number; behind: number; dirty: boolean }
interface Channel { id: number; project_id: number | null; name: string; is_private: boolean }

/**
 * Branches + channels surface — the first concrete step of the chat + collaboration rework
 * (`docs/superpowers/specs/2026-12-25-ide-chat-collab-design.md`). Shows every local branch in
 * the selected project (current branch highlighted, in-worktree branches flagged), followed by
 * every chat channel visible to the signed-in user, grouped by scope. Click a channel to jump to
 * the Chat tab with that channel active. On a server without chat the branches have the panel to
 * themselves.
 */
export function BranchesPanel({ projectId, assignment, onOpenChannel, onOpenProject, onOpenTicket, onHandOverBranch }: Props) {
  const linked = linkedFolder(assignment);
  const session = useOptionalMetaprojectSession();
  const actor = session?.snapshot?.phase === 'signed-in' ? session.snapshot.actor : null;
  const chat = hasChat(session?.snapshot, linked);
  const youInitials = actor ? initialsOf(actor.display_name || actor.username) : '';
  const youLabel = actor ? (actor.display_name || actor.username) : 'You';
  return <div className="h-full flex flex-col text-sm overflow-hidden">
    <BranchesSection key={projectId} projectId={projectId} folder={linked} alone={!chat} youInitials={youInitials} youLabel={youLabel} onOpenProject={onOpenProject} onOpenTicket={onOpenTicket} onHandOverBranch={onHandOverBranch} />
    {chat && <ChannelsSection remoteProjectId={linked?.remoteId ?? null} onOpenChannel={onOpenChannel} />}
    {chat && <DmsSection remoteProjectId={linked?.remoteId ?? null} />}
  </div>;
}

/** The signed-in server says whether it has chat. Before that, a text id gives away the server that has none. */
function hasChat(snapshot: MetaprojectSessionSnapshot | null | undefined, folder: LinkedFolder | null): boolean {
  return snapshot?.phase === 'signed-in' ? snapshot.chat !== false : !folder?.remoteUid;
}

function sortAgentIntents(map: Map<string, IntentView>): IntentView[] {
  const list = Array.from(map.values());
  list.sort((a, b) => {
    if (a.update.agent !== b.update.agent) return a.update.agent.localeCompare(b.update.agent);
    return a.update.shell - b.update.shell;
  });
  return list;
}

function agentDotClass(kind: IntentView['kind']): string {
  if (kind === 'fresh') return 'bg-emerald-400';
  if (kind === 'dim') return 'bg-amber-400';
  return 'bg-[--text-muted]/50';
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter((p) => /[A-Za-z]/.test(p));
  const first = parts[0];
  if (!first) return '';
  const last = parts[parts.length - 1];
  if (!last || parts.length === 1) return (first[0] ?? '').toUpperCase();
  return ((first[0] ?? '') + (last[0] ?? '')).toUpperCase();
}

function BranchesSection({ projectId, folder, alone, youInitials, youLabel, onOpenProject, onOpenTicket, onHandOverBranch }: { projectId: number | null; folder: LinkedFolder | null; alone: boolean; youInitials: string; youLabel: string; onOpenProject?: (project: Project) => unknown; onOpenTicket?: Props['onOpenTicket']; onHandOverBranch?: (branchName: string) => void }) {
  const handedOver = useHandedOverBranches(projectId);
  const resumeOwnership = handedOver.remove;
  const intents = useAgentIntent(projectId ?? -1);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const keyOf = useMemo(() => new Map(branches.map(({ name }) => [name, ticketKeyOf(name)])), [branches]);
  const { tickets, offered, refresh: refreshTickets } = useTickets(folder, branches.length ? [...keyOf.values()].filter((key) => key !== undefined) : null);
  const branchesOf = useMemo(() => {
    const all = new Map<string, BranchOption[]>();
    for (const branch of branches) {
      const id = tickets.get(keyOf.get(branch.name) ?? '')?.id;
      if (id !== undefined) all.set(id, [...(all.get(id) ?? []), branch]);
    }
    return all;
  }, [branches, tickets, keyOf]);

  useEffect(() => {
    if (projectId == null) { setLoading(false); setBranches([]); setStatus(null); setError(null); return; }
    let live = true;
    setLoading(true); setError(null);
    (async () => {
      try {
        const [branchesResult, statusResult] = await Promise.all([
          api.invoke('git:worktrees-branches', { projectId }),
          api.invoke('git:status', { projectId }),
        ]);
        if (!live) return;
        setBranches(branchesResult.branches);
        refreshTickets();
        setStatus(statusResult.isRepo ? { branch: statusResult.branch, ahead: statusResult.ahead, behind: statusResult.behind, dirty: statusResult.dirty } : null);
      } catch (err) {
        if (!live) return;
        setError(err instanceof Error && err.message ? err.message : 'Could not read git branches.');
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [projectId, refreshToken, refreshTickets]);

  if (projectId == null) return <div className="h-full flex items-center justify-center p-6 text-sm text-[--text-muted] text-center">Open a project to see its branches.</div>;
  const reload = () => setRefreshToken((n) => n + 1);
  const ticketLine = (asked: string | undefined): ReactNode => {
    const ticket = asked && tickets.get(asked);
    return folder && ticket && onOpenTicket ? <TicketLine folder={folder} found={{ asked, ticket }} onOpen={onOpenTicket} /> : null;
  };

  return <div className={`flex flex-col ${alone ? 'flex-1 min-h-0' : 'shrink-0 max-h-[55%] border-b border-[--border]'}`}>
    <div className="px-3 py-2 flex items-center justify-between gap-2">
      <span className="text-[10px] uppercase tracking-wider text-[--text-muted] font-semibold">Branches</span>
      <div className="flex items-center gap-1">
        {folder && offered && onOpenProject && <TicketBranchStart folder={folder} branches={branchesOf} onCreated={reload} onOpenProject={onOpenProject} />}
        <button type="button" aria-label="Refresh branches" title="Refresh" onClick={reload}
          className="min-h-6 min-w-6 rounded-md border border-[--border] bg-[--surface-active] hover:bg-[--panel-strong] text-[--text] text-xs px-2 focus-visible:ring-2 focus-visible:ring-[--accent]">↻</button>
      </div>
    </div>
    {loading && <div className="px-3 py-3 text-[--text-muted] flex items-center gap-2"><span className="mp-spinner" aria-hidden /><span>Loading…</span></div>}
    {error && <div role="alert" className="mx-3 my-2 px-3 py-1.5 rounded-md text-xs bg-[--danger]/10 text-[--danger] border border-[--danger]/30">{error}</div>}
    {!loading && !error && branches.length === 0 && <div className="px-3 py-3 text-[--text-muted]">No local branches yet.</div>}
    {!loading && !error && branches.length > 0 && <ul className="flex-1 overflow-y-auto py-1" role="list">
      {branches.map((b) => <BranchRow key={b.name} branch={b} ticket={ticketLine(keyOf.get(b.name))} status={status} youInitials={youInitials} youLabel={youLabel} onHandOverBranch={onHandOverBranch} handedOver={handedOver.byBranch.get(b.name) ?? null} onResumeOwnership={resumeOwnership} agentIntents={intents} />)}
    </ul>}
    {!loading && !error && status && <div className="px-3 py-2 text-[11px] text-[--text-muted]">
      {status.branch ? <>On <span className="font-mono text-[--text]">{status.branch}</span>{status.dirty ? ' · uncommitted changes' : ''}{status.ahead > 0 ? ` · ${status.ahead} ahead` : ''}{status.behind > 0 ? ` · ${status.behind} behind` : ''}</> : 'Detached HEAD'}
    </div>}
  </div>;
}

function BranchRow({ branch, ticket, status, youInitials, youLabel, onHandOverBranch, handedOver, onResumeOwnership, agentIntents }: { branch: BranchOption; ticket: ReactNode; status: GitStatus | null; youInitials: string; youLabel: string; onHandOverBranch?: (branchName: string) => void; handedOver: HandedOverBranch | null; onResumeOwnership: (branchName: string) => void; agentIntents: Map<string, IntentView> }) {
  const isCurrent = status?.branch === branch.name;
  const elsewhere = !isCurrent && branch.checkedOutAt !== null;
  const observer = handedOver !== null;
  const liveAgents = isCurrent ? sortAgentIntents(agentIntents) : [];
  return <li className={`group px-3 py-1.5 flex items-center gap-2 ${isCurrent ? 'bg-[--accent-soft]/30' : 'hover:bg-[--surface-hover]'}`}>
    <span aria-hidden className={`inline-block w-1.5 h-1.5 rounded-full ${observer ? 'bg-[--text-muted]/60' : isCurrent ? 'bg-[--accent]' : elsewhere ? 'bg-amber-400' : 'bg-[--text-muted]/40'}`} />
    <span className="flex-1 min-w-0">
      <span className={`block font-mono truncate ${isCurrent && !observer ? 'font-semibold text-[--text]' : observer ? 'text-[--text-muted]' : 'text-[--text]'}`} title={branch.name}>{branch.name}</span>
      {ticket}
    </span>
    {observer && handedOver && <span
      aria-label={`Observer — handed to ${handedOver.handedTo}`}
      title={`You handed this branch to ${handedOver.handedTo} on ${new Date(handedOver.handedAt).toLocaleString()}. Your copy is observer-only.`}
      className="text-[10px] px-1.5 py-[1px] rounded-full bg-[--surface-active] text-[--text-muted] border border-[--border] whitespace-nowrap">
      observer · {handedOver.handedTo}
    </span>}
    {isCurrent && !observer && <span aria-label="You" title={`You — ${youLabel}`}
      className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-[--accent]/20 text-[--accent-soft-text] text-[10px] font-semibold leading-none">{youInitials}</span>}
    {isCurrent && liveAgents.map((intent) => (
      <span key={intent.update.agent + '#' + intent.update.shell}
        aria-label={`${intent.update.agent} shell ${intent.update.shell}: ${intent.display}`}
        title={`${intent.update.agent} shell ${intent.update.shell} — ${intent.display}`}
        className={`inline-block w-1.5 h-1.5 rounded-full ${agentDotClass(intent.kind)}`}
      />
    ))}
    {elsewhere && !observer && <span className="text-[10px] text-[--text-muted]" title={`Checked out at ${branch.checkedOutAt}`}>in worktree</span>}
    {onHandOverBranch && !observer && (
      <button type="button"
        aria-label={`Hand over branch ${branch.name}`}
        title="Hand over this branch to a peer"
        onClick={(e) => { e.stopPropagation(); onHandOverBranch(branch.name); }}
        className="opacity-0 group-hover:opacity-70 hover:opacity-100 focus:opacity-100 min-h-6 min-w-6 rounded-md border border-[--border] bg-[--surface] text-[--text] text-[10px] px-1.5 leading-none focus-visible:ring-2 focus-visible:ring-[--accent]">
        Hand over
      </button>
    )}
    {observer && (
      <button type="button"
        aria-label={`Resume ownership of branch ${branch.name}`}
        title="Clear observer mode — your copy is active again"
        onClick={(e) => { e.stopPropagation(); onResumeOwnership(branch.name); }}
        className="opacity-0 group-hover:opacity-80 hover:opacity-100 focus:opacity-100 min-h-6 min-w-6 rounded-md border border-[--border] bg-[--surface] text-[--text] text-[10px] px-1.5 leading-none focus-visible:ring-2 focus-visible:ring-[--accent]">
        Resume
      </button>
    )}
  </li>;
}

function ChannelsSection({ remoteProjectId, onOpenChannel }: { remoteProjectId: number | null; onOpenChannel: (channelId: number) => void }) {
  const session = useOptionalMetaprojectSession();
  const { unread, markRead } = useChatUnread();
  const { pinned, order: pinOrder, toggle: togglePin } = useChatPins();
  const handlePick = (id: number) => { markRead(id); onOpenChannel(id); };
  const snapshot = session?.snapshot;
  const signedIn = snapshot?.phase === 'signed-in';
  const epoch = signedIn ? snapshot.epoch : null;
  const generation = session?.chatGeneration ?? 0;
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn || epoch === null) { setChannels([]); setLoading(false); setError(null); return; }
    let live = true;
    setLoading(true); setError(null);
    void api.invoke('metaproject:list-all-channels', { scope: 'all', epoch }).then(({ channels: next }) => {
      if (!live) return;
      setChannels(next);
    }).catch(() => {
      if (!live) return;
      setError('Could not load channels. Open Chat to retry.');
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [signedIn, epoch, generation]);

  const groups = useMemo(() => {
    const raw = groupChannels(channels, remoteProjectId);
    return raw.map((g) => ({ label: g.label, channels: sortChannels(g.channels, pinned, pinOrder, unread) }));
  }, [channels, remoteProjectId, pinned, pinOrder, unread]);

  return <div className="flex-1 min-h-0 flex flex-col">
    <div className="px-3 py-2 flex items-center justify-between gap-2">
      <span className="text-[10px] uppercase tracking-wider text-[--text-muted] font-semibold">Channels</span>
    </div>
    {!signedIn && <div className="px-3 py-2 text-[--text-muted] text-xs">Sign in to Metaproject to see channels.</div>}
    {signedIn && loading && <div className="px-3 py-2 text-[--text-muted] flex items-center gap-2"><span className="mp-spinner" aria-hidden /><span>Loading channels…</span></div>}
    {signedIn && error && <div role="alert" className="mx-3 my-1 px-3 py-1.5 rounded-md text-xs bg-[--danger]/10 text-[--danger] border border-[--danger]/30">{error}</div>}
    {signedIn && !loading && !error && groups.every((g) => g.channels.length === 0) && <div className="px-3 py-2 text-[--text-muted] text-xs">No channels yet. Open Chat and press + to create one.</div>}
    <div className="flex-1 overflow-y-auto">
      {groups.filter((g) => g.channels.length > 0).map((group) => <ChannelGroup key={group.label} label={group.label} channels={group.channels} onPick={handlePick} unread={unread} pinned={pinned} onTogglePin={togglePin} />)}
    </div>
  </div>;
}

function ChannelGroup({ label, channels, onPick, unread, pinned, onTogglePin }: { label: string; channels: Channel[]; onPick: (id: number) => void; unread: Record<number, number>; pinned: ReadonlySet<number>; onTogglePin: (id: number) => void }) {
  return <section className="py-1">
    <div className="px-3 py-1 text-[9px] uppercase tracking-wider text-[--text-muted]">{label}</div>
    <ul role="list">
      {channels.map((c) => {
        const count = unread[c.id] ?? 0;
        const isPinned = pinned.has(c.id);
        return <li key={c.id} className="group relative flex items-center hover:bg-[--surface-hover]">
          <button type="button" onClick={() => onPick(c.id)}
            className="flex-1 text-left px-3 py-1 flex items-center gap-2 focus-visible:ring-2 focus-visible:ring-[--accent] rounded-sm">
            <span aria-hidden className="text-[--text-muted] text-xs w-3">{c.is_private ? '🔒' : c.project_id === null ? '🌐' : '#'}</span>
            <span className={`font-mono truncate flex-1 ${count > 0 ? 'text-[--text] font-semibold' : 'text-[--text]'}`} title={c.name}>{c.name}</span>
            {count > 0 && <span aria-label={`${count} unread`}
              className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-[--accent] text-[--accent-contrast] text-[10px] font-semibold leading-none">{count > 99 ? '99+' : count}</span>}
          </button>
          <button type="button"
            onClick={(e) => { e.stopPropagation(); onTogglePin(c.id); }}
            aria-label={isPinned ? `Unpin ${c.name}` : `Pin ${c.name} to top`}
            aria-pressed={isPinned}
            title={isPinned ? 'Unpin' : 'Pin to top'}
            className={`mr-2 min-h-5 min-w-5 px-1 text-xs rounded hover:bg-[--surface-active] focus-visible:ring-2 focus-visible:ring-[--accent] ${isPinned ? 'text-[--accent] opacity-100' : 'text-[--text-muted] opacity-0 group-hover:opacity-70 focus-visible:opacity-100'}`}>
            {isPinned ? '★' : '☆'}
          </button>
        </li>;
      })}
    </ul>
  </section>;
}

/**
 * Sort within a group: pinned first (in the user's pin order), then by unread count desc, then by
 * the server-returned order. Promoting unread rows keeps the day's energy at the top of each
 * group; pin overrides unread for the user's few chosen "always on top" rooms.
 */
function sortChannels(channels: Channel[], pinned: ReadonlySet<number>, pinOrder: readonly number[], unread: Record<number, number>): Channel[] {
  const serverIndex = new Map(channels.map((c, i) => [c.id, i]));
  const pinIndex = new Map(pinOrder.map((id, i) => [id, i]));
  return [...channels].sort((a, b) => {
    const aPinned = pinned.has(a.id);
    const bPinned = pinned.has(b.id);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (aPinned && bPinned) return (pinIndex.get(a.id) ?? 0) - (pinIndex.get(b.id) ?? 0);
    const au = unread[a.id] ?? 0;
    const bu = unread[b.id] ?? 0;
    if (au !== bu) return bu - au;
    return (serverIndex.get(a.id) ?? 0) - (serverIndex.get(b.id) ?? 0);
  });
}

interface DmThread {
  id: number;
  project_id: number;
  is_group: boolean;
  title: string | null;
  participants: Array<{ id: number; username: string; avatar_url?: string | null }>;
  unread_count?: number;
}

function DmsSection({ remoteProjectId }: { remoteProjectId: number | null }) {
  const session = useOptionalMetaprojectSession();
  const snapshot = session?.snapshot;
  const signedIn = snapshot?.phase === 'signed-in';
  const epoch = signedIn ? snapshot.epoch : null;
  const myUserId = signedIn ? snapshot.actor.id : null;
  const generation = session?.chatGeneration ?? 0;
  const [dms, setDms] = useState<DmThread[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn || epoch === null || remoteProjectId === null) { setDms([]); setLoading(false); setError(null); return; }
    let live = true;
    setLoading(true); setError(null);
    void api.invoke('metaproject:list-dms', { projectId: remoteProjectId, epoch }).then((reply) => {
      if (!live) return;
      setDms(reply.dms);
    }).catch(() => {
      if (!live) return;
      setError('Could not load direct messages.');
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [signedIn, epoch, remoteProjectId, generation]);

  if (!signedIn || remoteProjectId === null) return null;
  return <div className="shrink-0 max-h-[40%] flex flex-col border-t border-[--border]">
    <div className="px-3 py-2 flex items-center gap-2">
      <span className="text-[10px] uppercase tracking-wider text-[--text-muted] font-semibold">Direct messages</span>
    </div>
    {loading && <div className="px-3 py-2 text-[--text-muted] flex items-center gap-2 text-xs"><span className="mp-spinner" aria-hidden /><span>Loading…</span></div>}
    {error && <div role="alert" className="mx-3 my-1 px-3 py-1.5 rounded-md text-xs bg-[--danger]/10 text-[--danger] border border-[--danger]/30">{error}</div>}
    {!loading && !error && dms.length === 0 && <div className="px-3 py-2 text-[--text-muted] text-xs">No DMs yet.</div>}
    {dms.length > 0 && <ul role="list" className="flex-1 overflow-y-auto pb-1">
      {dms.map((dm) => <DmRow key={dm.id} dm={dm} myUserId={myUserId} />)}
    </ul>}
  </div>;
}

function dmLabel(dm: DmThread, myUserId: number | null): string {
  if (dm.title) return dm.title;
  const others = dm.participants.filter((p) => p.id !== myUserId);
  if (others.length === 0) return 'You';
  return others.map((p) => p.username).join(', ');
}

function DmRow({ dm, myUserId }: { dm: DmThread; myUserId: number | null }) {
  const label = dmLabel(dm, myUserId);
  const count = dm.unread_count ?? 0;
  const icon = dm.is_group ? '👥' : '💬';
  return <li>
    <div aria-label={`DM thread with ${label}${count > 0 ? ` — ${count} unread` : ''}`}
      className="w-full text-left px-3 py-1 flex items-center gap-2 text-[--text]">
      <span aria-hidden className="text-[--text-muted] text-xs w-3">{icon}</span>
      <span className={`truncate flex-1 ${count > 0 ? 'font-semibold' : ''}`} title={label}>{label}</span>
      {count > 0 && <span aria-label={`${count} unread`}
        className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-[--accent] text-[--accent-contrast] text-[10px] font-semibold leading-none">{count > 99 ? '99+' : count}</span>}
    </div>
  </li>;
}

function groupChannels(channels: Channel[], remoteProjectId: number | null): Array<{ label: string; channels: Channel[] }> {
  const thisProject: Channel[] = [];
  const global: Channel[] = [];
  const other: Channel[] = [];
  for (const channel of channels) {
    if (channel.project_id === null) global.push(channel);
    else if (remoteProjectId !== null && channel.project_id === remoteProjectId) thisProject.push(channel);
    else other.push(channel);
  }
  return [
    { label: 'This project', channels: thisProject },
    { label: 'Global', channels: global },
    { label: 'Other projects', channels: other },
  ];
}
