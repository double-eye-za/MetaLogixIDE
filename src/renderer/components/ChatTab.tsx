import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { MetaprojectAssignment } from '@shared/metaproject-contract';
import { AccountStatus, useMetaprojectSession, useSignInIntent } from '@renderer/metaproject/session';
import { AssignmentPanel } from '@renderer/metaproject/AssignmentPanel';
import { ModalFrame } from '@renderer/components/ModalFrame';
import { mpButton, mpInput, noChatCopy, persistenceCopy } from '@renderer/metaproject/messages';
import type { Load } from '@renderer/metaproject/useAssignment';
import { useChatComposer, useChatHistory, useChatState, useCurrentChat, useMessageEdit, type Attachment, type Channel, type ChatScope, type ChatSendScope, type Message as Msg, type SignedIn } from '@renderer/metaproject/chat-state';
import { useChatUnread } from '@renderer/metaproject/chat-unread';
import { SHORTCUT_COPY } from '@renderer/shortcut-copy';
import { api } from '@renderer/api';
import { toast } from '@renderer/hooks/useToasts';
import {
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  EmptyChannelIcon,
  FileIcon,
  FolderOpenIcon,
} from './chat-icons';

interface Props {
  projectId: number;
  assignment: Load<MetaprojectAssignment>;
  compact?: boolean;
  onDismiss?: () => void;
  /** Channel id another surface (e.g. BranchesPanel) asked us to open — activated once, then cleared via onChannelOpened. */
  openChannelId?: number | null;
  onChannelOpened?: () => void;
}

/** Keeps only the current account's Chat data mounted. An unlinked folder can still use global rooms. */
export function ChatTab({ projectId, assignment, compact = false, onDismiss, openChannelId = null, onChannelOpened }: Props) {
  const { snapshot } = useMetaprojectSession();
  const signIn = useSignInIntent(projectId);
  const [deferredProject, setDeferredProject] = useState<number | null>(null);
  const linked = assignment.kind === 'loaded' && assignment.value.kind === 'linked' ? assignment.value : null;
  if (snapshot?.phase !== 'signed-in' || deferredProject === projectId) return <div className="space-y-3 p-3 text-sm">
    {snapshot?.phase === 'signed-in' ? <button className={mpButton} onClick={() => setDeferredProject(null)}>Open Chat</button> :
      <AccountStatus onSignIn={() => signIn('Open Chat', () => setDeferredProject(null), () => setDeferredProject(projectId))} />}
    {onDismiss && <button className={mpButton} onClick={onDismiss}>Close Chat</button>}
  </div>;
  if (snapshot.chat === false) return <NoChat onDismiss={onDismiss} />;
  return <ActiveChat key={`${snapshot.epoch}:${projectId}:${linked?.revision ?? ''}`} status={snapshot} projectId={projectId} numericMpId={linked?.remoteId ?? null} compact={compact} openChannelId={openChannelId} onChannelOpened={onChannelOpened} />;
}

/** Not an error and nothing to retry: metaIDE asks again whenever it connects. */
function NoChat({ onDismiss }: { onDismiss?: () => void }) {
  return <div role="status" className="h-full flex flex-col items-center justify-center gap-2 px-6 text-center text-sm text-[--text-muted]">
    <div className="w-10 h-10 rounded-full bg-[--panel-strong] border border-[--border] flex items-center justify-center"><EmptyChannelIcon /></div>
    <p className="font-medium text-[--text]">{noChatCopy.title}</p>
    <p>{noChatCopy.agents}</p>
    {onDismiss && <button className={mpButton} onClick={onDismiss}>Close Chat</button>}
  </div>;
}

interface ActiveProps { status: SignedIn; projectId: number; numericMpId: number | null; compact: boolean; openChannelId?: number | null; onChannelOpened?: () => void }

function ActiveChat({ status, projectId, numericMpId, compact, openChannelId = null, onChannelOpened }: ActiveProps) {
  const rooms = useChatState(status, numericMpId);
  const { markRead } = useChatUnread();
  // When a sibling view (BranchesPanel today) asks us to open a specific channel, pick it up as soon as the channel is
  // present in the list, then tell the host to clear so re-entering Chat doesn't force-reactivate the same channel.
  useEffect(() => {
    if (openChannelId == null) return;
    const match = rooms.channels.find((c) => c.id === openChannelId);
    if (!match) return;
    rooms.setActive(match);
    onChannelOpened?.();
  }, [openChannelId, rooms, onChannelOpened]);
  // Keep the renderer-level unread store in sync when the user reads a channel inside Chat too.
  const activeId = rooms.active?.id;
  useEffect(() => { if (activeId !== undefined) markRead(activeId); }, [activeId, markRead]);
  return <div className="h-full flex flex-col min-h-0">
    {numericMpId === null && projectId > 0 && <AssignmentPanel projectId={projectId} compact />}
    <div className={`flex-1 min-h-0 ${compact ? 'flex flex-col' : 'flex'}`}>
      <ChatWorkspace rooms={rooms} status={status} numericMpId={numericMpId} compact={compact} />
    </div>
  </div>;
}

type Rooms = ReturnType<typeof useChatState>;
type WorkspaceProps = { rooms: Rooms; status: SignedIn; numericMpId: number | null; compact: boolean };

function ChatWorkspace({ rooms, status, numericMpId, compact }: WorkspaceProps) {
  const history = useChatHistory(rooms, status, maybeNotify);
  return <>
    <ChannelNavigation rooms={rooms} numericMpId={numericMpId} compact={compact} unreadByChannel={history.unread} status={status} />
    <ChatConversation key={rooms.active?.id} rooms={rooms} status={status} compact={compact} history={history} />
  </>;
}

type NavigationProps = Pick<WorkspaceProps, 'rooms' | 'numericMpId' | 'compact'> & { unreadByChannel: Record<number, number>; status: SignedIn };

function ChannelNavigation({ rooms, numericMpId, compact, unreadByChannel, status }: NavigationProps) {
  const { channels, active: activeChannel, setActive: setActiveChannel, loading: loadingChannels, error: channelError, projectNames, reload } = rooms;
  const [creatingChannel, setCreatingChannel] = useState(false);
  const { thisProject, global, other } = groupChannels(channels, numericMpId);
  const groups = [
    { label: 'This project', channels: thisProject }, { label: 'Global', channels: global },
    { label: 'Other projects', channels: other, projectNames },
  ].filter((group) => group.channels.length > 0);
  const empty = channels.length === 0;
  const dialog = creatingChannel ? <NewChannelDialog defaultProjectId={numericMpId} status={status} onClose={() => setCreatingChannel(false)} onCreated={(channel) => {
    setCreatingChannel(false);
    reload();
    setActiveChannel(channel);
  }} /> : null;
  if (!compact) return <>
    <aside className="w-52 shrink-0 overflow-y-auto border-r border-[--border] py-2 px-1 text-sm bg-[--panel]/40">
      <div className="px-3 py-1 flex items-center justify-between gap-2">
        <span className="text-[10px] uppercase tracking-wider text-[--text-muted] font-semibold">Channels</span>
        <button type="button" aria-label="New channel" title="New channel" onClick={() => setCreatingChannel(true)}
          className="min-h-6 min-w-6 rounded-md border border-[--border] bg-[--surface-active] hover:bg-[--panel-strong] text-[--text] text-sm leading-none focus-visible:ring-2 focus-visible:ring-[--accent]">+</button>
      </div>
      {empty && loadingChannels && <div className="px-3 py-2 text-[--text-muted] flex items-center gap-2">
        <span className="mp-spinner" aria-hidden /><span>Loading…</span>
      </div>}
      {empty && !loadingChannels && !channelError && <div className="px-3 py-2 text-[--text-muted]">No channels yet.</div>}
      {groups.map((group) => <ChannelGroup key={group.label} {...group} activeId={activeChannel?.id ?? null} onPick={setActiveChannel} unread={unreadByChannel} />)}
    </aside>
    {dialog}
  </>;
  return <>
    <div className="px-3 py-2 border-b border-[--border] bg-[--panel]/40 shrink-0 flex items-center gap-2">
      <select aria-label="Chat channel" value={activeChannel?.id ?? ''} disabled={empty || loadingChannels}
        onChange={(e) => { const channel = channels.find(({ id }) => id === Number(e.target.value)); if (channel) setActiveChannel(channel); }}
        className="flex-1 bg-[--panel-strong] border border-[--border] rounded-md px-2 py-1 text-sm outline-none focus:ring-1 focus:ring-[--accent]/60">
        {empty && loadingChannels && <option>Loading…</option>}
        {empty && !loadingChannels && !channelError && <option>No channels</option>}
        {groups.map(({ label, channels: options, projectNames: names }) => <optgroup key={label} label={label}>
          {options.map((channel) => <option key={channel.id} value={channel.id}>{channelOption(channel, unreadByChannel[channel.id] ?? 0, names)}</option>)}
        </optgroup>)}
      </select>
      <button type="button" aria-label="New channel" title="New channel" onClick={() => setCreatingChannel(true)}
        className="min-h-6 min-w-6 rounded-md border border-[--border] bg-[--surface-active] hover:bg-[--panel-strong] text-[--text] text-sm leading-none px-2 focus-visible:ring-2 focus-visible:ring-[--accent]">+</button>
    </div>
    {dialog}
  </>;
}

interface NewChannelDialogProps { defaultProjectId: number | null; status: SignedIn; onClose: () => void; onCreated: (channel: Channel) => void }

function NewChannelDialog({ defaultProjectId, status, onClose, onCreated }: NewChannelDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const description = String(data.get('description') ?? '').trim();
    const scope = String(data.get('scope') ?? 'project');
    const isPrivate = data.get('private') === 'on';
    if (!name) { setError('Pick a channel name first.'); return; }
    setBusy(true); setError(null);
    try {
      const { channel } = await api.invoke('metaproject:create-channel', {
        epoch: status.epoch,
        projectId: scope === 'project' ? defaultProjectId : null,
        name, description: description || undefined, isPrivate,
      });
      onCreated(channel);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not create channel.');
      setBusy(false);
    }
  };
  return <ModalFrame testId="new-channel" tier="blocking" motion="none" layerClassName="flex items-center justify-center p-4" onDismiss={onClose}>
    <form role="dialog" aria-modal="true" aria-label="Create a channel" onSubmit={submit}
      className="modal-sheet w-[380px] max-w-full space-y-3 p-5 text-[--text]">
      <h2 className="font-semibold">New channel</h2>
      <fieldset disabled={busy} className="space-y-3">
        <label className="block text-sm">Name<input className={mpInput} name="name" required maxLength={80} autoFocus placeholder="e.g. frontend" /></label>
        <label className="block text-sm">Description (optional)<input className={mpInput} name="description" maxLength={255} placeholder="What this channel is for" /></label>
        <div className="space-y-1 text-sm">
          <div className="text-[--text-muted] text-xs">Scope</div>
          <label className="flex items-center gap-2"><input type="radio" name="scope" value="project" defaultChecked disabled={defaultProjectId === null} /> This project{defaultProjectId === null ? ' (unavailable — folder not linked)' : ''}</label>
          <label className="flex items-center gap-2"><input type="radio" name="scope" value="global" defaultChecked={defaultProjectId === null} /> Global (visible to the whole workspace)</label>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="private" /> Private — only members can see it</label>
      </fieldset>
      {error && <p role="alert" className="text-sm text-[--danger]">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={mpButton} onClick={onClose}>Cancel</button>
        <button type="submit" className={mpButton} disabled={busy}>{busy ? 'Creating…' : 'Create'}</button>
      </div>
    </form>
  </ModalFrame>;
}

function channelOption(channel: Channel, unread: number, projectNames?: Record<number, string>) {
  const prefix = channel.is_private ? '🔒' : channel.project_id === null ? '🌐' : '#';
  const parent = projectNames && channel.project_id !== null ? projectNames[channel.project_id] ?? `proj ${channel.project_id}` : '';
  return `${prefix} ${channel.name}${parent ? ` — ${parent}` : ''}${unread > 0 ? ` (${unread})` : ''}`;
}

type ConversationProps = Pick<WorkspaceProps, 'rooms' | 'status' | 'compact'> & { history: ReturnType<typeof useChatHistory> };

function ChatConversation({ rooms, status, compact, history }: ConversationProps) {
  return <div className="flex-1 flex flex-col min-h-0">
    <ChatRoomHeader status={status} channel={rooms.active} scope={rooms.scope} />
    <ChatHistoryView rooms={rooms} status={status} compact={compact} history={history} />
    <ChatRoomComposer channel={rooms.active} scope={rooms.sendScope} users={rooms.users} refresh={history.refresh} />
  </div>;
}

function ChatRoomHeader({ status: { actor, connected }, channel, scope }: { status: SignedIn; channel: Channel | null; scope: ChatScope | undefined }) {
  const [searchOpen, setSearchOpen] = useState(false);
  const canSearch = scope !== undefined && channel !== null;
  return (
        <div className="relative px-3 py-1.5 border-b border-[--border] text-[11px] text-[--text-muted] flex items-center gap-2">
          <span className="flex items-center gap-1">
            <span className={`inline-block w-1.5 h-1.5 rounded-full ${connected ? 'bg-green-500 live-dot' : 'bg-amber-400'}`} />
            {connected ? 'connected' : 'reconnecting…'}
          </span>
          <span className="opacity-60">·</span>
          <span>{actor.display_name || actor.username}</span>
          <span className="opacity-60">·</span>
          <span className="font-mono">{channel ? `#${channel.name}` : 'no channel'}</span>
          {canSearch && (
            <button
              type="button"
              aria-label={searchOpen ? 'Close channel search' : 'Search channel'}
              aria-expanded={searchOpen}
              onClick={() => setSearchOpen((v) => !v)}
              className="ml-auto text-[--text-muted] hover:text-[--text] px-1 rounded"
              title="Search this channel"
            >🔍</button>
          )}
          {searchOpen && scope && <ChannelSearchPopover scope={scope} onClose={() => setSearchOpen(false)} />}
        </div>
  );
}

function ChannelSearchPopover({ scope, onClose }: { scope: ChatScope; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Msg[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) { setResults(null); setError(null); return; }
    let cancelled = false;
    setBusy(true);
    const handle = setTimeout(async () => {
      try {
        const reply = await api.invoke('metaproject:search-channel', { projectId: scope.projectId, channelId: scope.channelId, query: trimmed, limit: 50, epoch: scope.epoch });
        if (!cancelled) { setResults(reply.messages as Msg[]); setError(null); }
      } catch (e) {
        if (!cancelled) { setResults(null); setError(e instanceof Error && e.message ? e.message : 'Search failed'); }
      } finally { if (!cancelled) setBusy(false); }
    }, 250);
    return () => { cancelled = true; clearTimeout(handle); };
  }, [query, scope.projectId, scope.channelId, scope.epoch]);
  return (
    <div role="dialog" aria-label="Search this channel" className="absolute top-full right-0 mt-1 mr-3 w-[320px] max-w-[90vw] rounded-md border border-[--border] bg-[--panel-strong] shadow-lg z-20 flex flex-col">
      <div className="flex items-center gap-2 p-2 border-b border-[--border]">
        <input
          autoFocus
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } }}
          placeholder="Search this channel"
          aria-label="Search query"
          className="flex-1 bg-[--panel] border border-[--border] rounded px-2 py-1 text-[12px] text-[--text] outline-none focus:ring-1 focus:ring-[--accent]/60"
        />
        <button type="button" aria-label="Close" onClick={onClose} className="text-[--text-muted] hover:text-[--text] px-1">×</button>
      </div>
      <div className="max-h-[320px] overflow-y-auto text-[12px]">
        {busy && <p className="px-3 py-2 text-[--text-muted]">Searching…</p>}
        {error && <p role="alert" className="px-3 py-2 text-[--danger]">{error}</p>}
        {!busy && !error && results !== null && results.length === 0 && <p className="px-3 py-2 text-[--text-muted]">No matches.</p>}
        {results !== null && results.length > 0 && (
          <ul>
            {results.map((m) => (
              <li key={m.id} className="px-3 py-1.5 border-b border-[--border]/50 last:border-b-0">
                <div className="flex items-baseline gap-2">
                  <span className="font-semibold text-[--text]">{authorLabel(m)}</span>
                  <span className="text-[10px] text-[--text-muted] font-mono">{new Date(m.created_at).toLocaleString()}</span>
                </div>
                <p className="whitespace-pre-wrap break-words text-[--text]">{m.message}</p>
              </li>
            ))}
          </ul>
        )}
        {results === null && !busy && !error && <p className="px-3 py-2 text-[--text-muted]">Type to search.</p>}
      </div>
    </div>
  );
}

function ChatHistoryView({ rooms, status, compact, history }: ConversationProps) {
  const { messages, loading: loadingMessages } = history;
  const { active: activeChannel, error: channelError, projectError, joinError, unavailable, reload, scope } = rooms;
  const error = channelError || projectError || joinError || history.error;
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [messages]);
  return (
        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto py-2 bg-[--chat-surface]">
          {status.warning && <p className="px-3 py-1.5 text-xs" role="alert">{persistenceCopy[status.warning]}</p>}
          {error && <div role="alert" className="mx-3 mb-2 px-3 py-1.5 rounded-md text-xs bg-[--danger]/10 text-[--danger] border border-[--danger]/30">
            {chatReadError({ channelError, projectError, joinError, historyError: history.error, connected: status.connected })} <button className={mpButton} onClick={reload}>Retry Chat</button>
          </div>}
          {unavailable && <p role="status" className="p-3">{activeChannel?.project_id === null
            ? 'Message history is unavailable without an accessible Metaproject project.'
            : 'No accessible Metaproject project for this channel. Messages are unavailable.'}</p>}
          {loadingMessages && messages.length === 0 && !error && (
            <div className="flex items-center justify-center gap-2 text-[--text-muted] text-sm p-6">
              <span className="mp-spinner" aria-hidden />
              <span>Loading messages…</span>
            </div>
          )}
          <MessageList
            key={rooms.messageKey}
            messages={messages}
            myUserId={status.actor.id}
            scope={scope}
            refresh={history.refresh}
          />
          {!loadingMessages && messages.length === 0 && !error && !unavailable && <EmptyChatHistory channel={activeChannel} compact={compact} />}
        </div>
  );
}

function chatReadError({ channelError, projectError, joinError, historyError, connected }: { channelError: boolean; projectError: boolean; joinError: boolean; historyError: boolean; connected: boolean }) {
  // When the socket is still reconnecting, say so — "Could not load" reads as a permanent failure, but most of the time
  // it's just the first fetch firing before the session finished connecting.
  if (!connected) return 'Reconnecting to Metaproject chat…';
  if (channelError) return 'Could not load chat channels. Check your network or Metaproject server, then retry.';
  if (projectError) return 'Could not reach the Metaproject project list. Retry, or switch to a different project.';
  if (historyError) return 'Could not load messages for this channel.';
  // joinError is the live-subscription path — history above still works even when this fails, so phrase it accordingly.
  if (joinError) return 'Could not subscribe to live Chat updates. History below may be out of date until this reconnects.';
  return 'Could not subscribe to live Chat updates.';
}

function EmptyChatHistory({ channel, compact }: { channel: Channel | null; compact: boolean }) {
  return <div className="h-full min-h-[120px] flex flex-col items-center justify-center gap-2 text-center text-[--text-muted] px-6">
              <div className="w-10 h-10 rounded-full bg-[--panel-strong] border border-[--border] flex items-center justify-center">
                <EmptyChannelIcon />
              </div>
              <div className="text-sm font-medium text-[--text]">
                {channel ? `#${channel.name} is quiet` : 'No channel selected'}
              </div>
              <div className="text-xs opacity-70">
                {channel ? 'Send the first message to get the room going.' : (compact ? 'Pick a channel above.' : 'Pick a channel on the left.')}
              </div>
            </div>;
}

interface Attach { readonly id: string; readonly name: string; readonly mimeType: string; readonly path: string; readonly size: number }
const attachmentCap = 25 * 1024 * 1024;

function ChatRoomComposer({ channel, scope, users, refresh }: { channel: Channel | null; scope: ChatSendScope | undefined; users: Rooms['users']; refresh: () => void }) {
  const composer = useChatComposer(scope, refresh);
  const [pending, setPending] = useState<Attach[]>([]);
  const [draggingOver, setDraggingOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const bundled = scope?.kind === 'project' ? scope.target : null;
  const canAttach = bundled !== null;
  const dragCounter = useRef(0);

  const addFiles = (files: FileList | File[]) => {
    if (!canAttach) return;
    const next: Attach[] = [];
    for (const file of Array.from(files)) {
      if (file.size > attachmentCap) { toast(`${file.name} exceeds the 25 MB attachment limit`, { kind: 'error' }); continue; }
      const path = api.pathForFile(file);
      if (!path) { toast(`Could not read the dropped file ${file.name}`, { kind: 'error' }); continue; }
      next.push({ id: `${path}:${file.size}:${file.lastModified}`, name: file.name, mimeType: file.type || 'application/octet-stream', path, size: file.size });
    }
    if (next.length) setPending((prior) => [...prior, ...next].slice(0, 10));
  };

  const submit = async () => {
    if (submitting) return;
    const message = composer.value.trim();
    if (!message) return;
    if (pending.length === 0 || !bundled) { composer.send(); return; }
    setSubmitting(true);
    try {
      await api.invoke('metaproject:post-message-with-attachments', {
        projectId: bundled.projectId, channelId: bundled.channelId, message, epoch: scope!.target.epoch,
        attachments: pending.map((a) => ({ path: a.path, filename: a.name, mimeType: a.mimeType })),
      });
      composer.change('');
      setPending([]);
      refresh();
    } catch { toast('Could not send the message with attachments', { kind: 'error' }); }
    finally { setSubmitting(false); }
  };

  return <div
    className={`p-2 border-t border-[--border] bg-[--panel]/40 relative ${draggingOver ? 'ring-2 ring-[--accent]' : ''}`}
    onDragEnter={canAttach ? (e) => { e.preventDefault(); if (e.dataTransfer.types.includes('Files')) { dragCounter.current += 1; setDraggingOver(true); } } : undefined}
    onDragOver={canAttach ? (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } } : undefined}
    onDragLeave={canAttach ? () => { dragCounter.current = Math.max(0, dragCounter.current - 1); if (dragCounter.current === 0) setDraggingOver(false); } : undefined}
    onDrop={canAttach ? (e) => { e.preventDefault(); dragCounter.current = 0; setDraggingOver(false); if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files); } : undefined}
  >
          {pending.length > 0 && <ul className="flex flex-wrap gap-1 pb-1" aria-label="Pending attachments">
            {pending.map((a) => <li key={a.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[--surface-active] text-xs text-[--text]">
              <span className="font-mono truncate max-w-[200px]" title={a.name}>{a.name}</span>
              <button type="button" aria-label={`Remove ${a.name}`} className="opacity-70 hover:opacity-100"
                onClick={() => setPending((prior) => prior.filter((p) => p.id !== a.id))}>×</button>
            </li>)}
          </ul>}
          <MentionComposer
            value={composer.value}
            onChange={composer.change}
            onSubmit={() => void submit()}
            disabled={!scope || submitting}
            placeholder={channel ? SHORTCUT_COPY.chatPlaceholder(channel.name) : 'Pick a channel first'}
            users={users}
          />
          <div className="px-1 pt-1 text-[10px] text-[--text-muted] select-none">
            Enter to send · Shift-Enter for a new line · @ to mention{canAttach ? ' · drop files to attach' : ''}
          </div>
        </div>;
}

interface MentionCandidate { key: string; label: string; hint?: string }

/**
 * Composer with @-autocomplete. Detects an in-flight @word at the caret,
 * shows a popover of matching users + the special `@channel` / `@all`
 * broadcast targets (metaproject's chat_service resolves both), and
 * inserts `@handle ` on pick. Falls back to the plain textarea when no
 * @word is active so ordinary typing is unaffected.
 */
function MentionComposer({
  value, onChange, onSubmit,
  disabled, placeholder, users,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled: boolean;
  placeholder: string;
  users: Array<{ id: number; username: string }>;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [selected, setSelected] = useState(0);

  // Broadcast targets — chat_service treats these specially and pings every
  // active member of the channel, so they belong at the top of the picker.
  const broadcast: MentionCandidate[] = [
    { key: 'channel', label: '@channel', hint: 'notify everyone in this channel' },
    { key: 'all',     label: '@all',     hint: 'notify everyone in this channel' },
  ];

  // Extract the @word the caret currently sits inside, if any. "@" without
  // any preceding non-space char (or start of line) starts a new mention.
  const mention = extractMention(value, caret);
  const q = mention ? mention.query.toLowerCase() : '';
  const filtered = useMemo<MentionCandidate[]>(() => {
    if (!mention) return [];
    const uMatches = users
      .filter((u) => u.username.toLowerCase().startsWith(q))
      .slice(0, 8)
      .map((u) => ({ key: u.username, label: `@${u.username}` }));
    const bMatches = broadcast.filter((b) => b.key.startsWith(q));
    return [...bMatches, ...uMatches];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users, q, !!mention]);

  // Reset selection when the candidate list changes shape.
  useEffect(() => { setSelected(0); }, [filtered.length, q]);

  function insert(cand: MentionCandidate) {
    if (!mention) return;
    const before = value.slice(0, mention.start);
    const after  = value.slice(mention.end);
    const replacement = `@${cand.key} `;
    const next = before + replacement + after;
    onChange(next);
    // Move caret past the inserted mention on next tick.
    const newCaret = (before + replacement).length;
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.selectionStart = el.selectionEnd = newCaret;
      el.focus();
    });
  }

  return (
    <div className="relative">
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart ?? 0);
        }}
        onKeyDown={(e) => {
          if (filtered.length > 0) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSelected((i) => Math.min(filtered.length - 1, i + 1)); return; }
            if (e.key === 'ArrowUp')   { e.preventDefault(); setSelected((i) => Math.max(0, i - 1)); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insert(filtered[selected]!); return; }
            if (e.key === 'Escape')    { e.preventDefault(); setCaret(-1); return; }
          }
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSubmit(); }
        }}
        onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
        disabled={disabled}
        placeholder={placeholder}
        rows={2}
        className="w-full resize-none bg-[--panel-strong] border border-[--border] rounded-md px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[--accent]/60"
      />
      {filtered.length > 0 && mention && (
        <div className="absolute bottom-full left-0 mb-1 w-64 max-h-56 overflow-y-auto rounded-md border border-[--border] bg-[--panel-strong] shadow-xl z-10">
          {filtered.map((c, i) => (
            <button
              key={c.key}
              onMouseDown={(e) => { e.preventDefault(); insert(c); }}
              onMouseEnter={() => setSelected(i)}
              className={`w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 ${
                i === selected ? 'bg-[color:var(--accent)]/25' : 'hover:bg-[--panel]'
              }`}
            >
              <span className="font-medium">{c.label}</span>
              {c.hint && <span className="text-[10px] text-[--text-muted] ml-auto">{c.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Find the @word that surrounds the caret, if any. Returns `{ start, end,
 * query }` where `start` points at the `@` and `query` is the chars after
 * it. Returns null when the caret isn't inside an @word — e.g. after a
 * space, at the very start of an alphanumeric run, or on an already-
 * completed `@name` followed by other chars.
 */
function extractMention(text: string, caret: number): { start: number; end: number; query: string } | null {
  if (caret < 0 || caret > text.length) return null;
  // Walk back from caret until we hit whitespace / start / non-mention char.
  let i = caret;
  while (i > 0) {
    const ch = text[i - 1]!;
    if (ch === '@') {
      // Ensure the @ is at start or after whitespace/punctuation.
      const prev = i >= 2 ? text[i - 2]! : ' ';
      if (!/[\s(\[{,;:!?]/.test(prev)) return null;
      const query = text.slice(i, caret);
      if (!/^[A-Za-z0-9._-]*$/.test(query)) return null;
      // Walk forward to find the end of the @word for replacement.
      let j = caret;
      while (j < text.length && /[A-Za-z0-9._-]/.test(text[j]!)) j++;
      return { start: i - 1, end: j, query };
    }
    if (!/[A-Za-z0-9._-]/.test(ch)) return null;
    i--;
  }
  return null;
}

/** Partition channels into the three groups the sidebar renders. */
function groupChannels(channels: Channel[], currentMpId: number | null): { thisProject: Channel[]; global: Channel[]; other: Channel[] } {
  const thisProject: Channel[] = [];
  const global: Channel[] = [];
  const other: Channel[] = [];
  for (const c of channels) {
    if (c.project_id == null) global.push(c);
    else if (currentMpId != null && c.project_id === currentMpId) thisProject.push(c);
    else other.push(c);
  }
  return { thisProject, global, other };
}

function ChannelGroup({ label, channels, activeId, onPick, projectNames, unread }: {
  label: string;
  channels: Channel[];
  activeId: number | null;
  onPick: (c: Channel) => void;
  /** Optional: id → name lookup so "Other projects" rows can show the parent name. */
  projectNames?: Record<number, string>;
  /** channelId (string key) → unread count; renders a small pill on rows with unread. */
  unread?: Record<string, number>;
}) {
  return (
    <div className="mt-2">
      <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[--text-muted] font-semibold">{label}</div>
      {channels.map((c) => {
        const parent = projectNames && c.project_id != null ? projectNames[c.project_id] : undefined;
        const u = unread?.[String(c.id)] ?? 0;
        const isActive = activeId === c.id;
        return (
          <button
            key={c.id}
            onClick={() => onPick(c)}
            className={`w-full text-left px-3 py-1 rounded-md flex items-center gap-1.5 mx-1 ${
              isActive ? 'bg-[color:var(--accent)] text-[--accent-text]' : (u > 0 ? 'font-semibold text-[--text] hover:bg-[--panel-strong]' : 'hover:bg-[--panel-strong]')
            }`}
            title={parent ? `${parent} · #${c.name}${u ? ` · ${u} unread` : ''}` : `#${c.name}${u ? ` · ${u} unread` : ''}`}
          >
            <span className="opacity-70">{c.is_private ? '🔒' : c.project_id == null ? '🌐' : '#'}</span>
            <span className="truncate flex-1">{c.name}</span>
            {parent && <span className="text-[10px] text-[--text-muted] opacity-70 truncate max-w-[80px]">{parent}</span>}
            {u > 0 && !isActive && (
              <span className="ml-1 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-semibold flex items-center justify-center leading-none">
                {u > 99 ? '99+' : u}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function MessageList({ messages, myUserId, scope, refresh }: { messages: Msg[]; myUserId: number | null; scope: ChatScope | undefined; refresh: () => void }) {
  const rows: React.ReactNode[] = [];
  let prev: Msg | null = null;
  let lastDay = '';
  for (const m of messages) {
    const dt = new Date(m.created_at);
    const day = dt.toDateString();
    if (day !== lastDay) {
      rows.push(<DateDivider key={`d-${day}-${m.id}`} date={dt} />);
      lastDay = day;
      prev = null;
    }
    const sameAuthorClose = prev
      && prev.user_id === m.user_id
      && (dt.getTime() - new Date(prev.created_at).getTime()) < 5 * 60 * 1000;
    rows.push(<MessageRow key={m.id} m={m} grouped={!!sameAuthorClose} mine={myUserId != null && m.user_id === myUserId} myUserId={myUserId} scope={scope} refresh={refresh} />);
    prev = m;
  }
  return <div className="space-y-0.5">{rows}</div>;
}

function DateDivider({ date }: { date: Date }) {
  const today = new Date();
  const label = (() => {
    if (date.toDateString() === today.toDateString()) return 'Today';
    const y = new Date(today); y.setDate(y.getDate() - 1);
    if (date.toDateString() === y.toDateString()) return 'Yesterday';
    return date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  })();
  return (
    <div className="flex items-center gap-2 px-4 py-2">
      <div className="flex-1 h-px bg-[--border]" />
      <span className="text-[10px] uppercase tracking-wider text-[--text-muted] font-semibold">{label}</span>
      <div className="flex-1 h-px bg-[--border]" />
    </div>
  );
}

function authorLabel(m: Msg): string {
  return m.user?.display_name || m.user?.username || m.user_name || `user #${m.user_id}`;
}

function userColor(id: number): string {
  const hue = (id * 47) % 360;
  return `hsl(${hue}, 55%, 55%)`;
}

function MessageRow({ m, grouped, mine, myUserId, scope, refresh }: { m: Msg; grouped: boolean; mine: boolean; myUserId: number | null; scope: ChatScope | undefined; refresh: () => void }) {
  const { draft, change, save, remove } = useMessageEdit(m, scope, refresh);
  const dt = new Date(m.created_at);
  const t = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const name = authorLabel(m);
  const color = userColor(m.user_id);
  const pinned = m.pinned_at != null;
  const [picking, setPicking] = useState(false);

  const canEditOrDelete = mine && !m.deleted && draft === null && scope !== undefined;
  const canPin = !m.deleted && draft === null && scope !== undefined;
  const canReact = !m.deleted && draft === null && scope !== undefined;
  const togglePin = async () => {
    if (!scope) return;
    try {
      await api.invoke('metaproject:pin-message', { projectId: scope.projectId, channelId: scope.channelId, messageId: m.id, pinned: !pinned, epoch: scope.epoch });
      refresh();
    } catch { toast(pinned ? 'Could not unpin the message' : 'Could not pin the message', { kind: 'error' }); }
  };
  const toggleReaction = async (emoji: string) => {
    if (!scope) return;
    setPicking(false);
    try {
      await api.invoke('metaproject:toggle-reaction', { projectId: scope.projectId, channelId: scope.channelId, messageId: m.id, emoji, epoch: scope.epoch });
      refresh();
    } catch { toast('Could not react to the message', { kind: 'error' }); }
  };
  return (
    <div className={`group flex gap-2.5 px-4 ${grouped ? 'py-0.5' : 'pt-2 pb-0.5'} hover:bg-[--chat-row-hover] rounded-sm relative ${pinned ? 'bg-[--accent]/5' : ''}`}>
      {/* Avatar column — real avatar on lead row, timestamp on grouped rows. */}
      <div className="w-8 shrink-0 flex justify-center">
        {grouped ? (
          <span className="opacity-0 group-hover:opacity-60 text-[9px] text-[--text-muted] mt-1 font-mono">{t}</span>
        ) : (
          <div
            className="w-8 h-8 rounded-md flex items-center justify-center text-xs font-semibold text-white"
            style={{ background: color }}
            title={name}
          >
            {name.slice(0, 1).toUpperCase()}
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {!grouped && (
          <div className="flex items-baseline gap-2 leading-none">
            <span className="text-[13px] font-semibold" style={{ color: mine ? 'var(--accent)' : undefined }}>{name}</span>
            <span className="text-[10px] text-[--text-muted] font-mono">{t}</span>
            {pinned && <span aria-label="Pinned message" title="Pinned" className="text-[10px] text-[--accent]">📌</span>}
          </div>
        )}
        {draft !== null ? (
          <div className="mt-1">
            <textarea
              value={draft}
              aria-label="Edit message"
              autoFocus
              onChange={(e) => change(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save(); }
                else if (e.key === 'Escape') change(null);
              }}
              rows={2}
              className="w-full resize-none bg-[--panel-strong] border border-[--border] rounded-md px-2 py-1 text-[13px] outline-none focus:ring-1 focus:ring-[--accent]/60"
            />
            <div className="flex items-center gap-2 mt-1 text-[10px] text-[--text-muted]">
              <span>{SHORTCUT_COPY.chatEditHint}</span>
              <button className="ml-auto text-[color:var(--accent)] hover:brightness-110" onClick={() => void save()}>Save</button>
              <button className="text-[--text-muted] hover:text-[--text]" onClick={() => change(null)}>Cancel</button>
            </div>
          </div>
        ) : (
          <>
            <div className={`text-[13px] leading-snug whitespace-pre-wrap break-words ${m.deleted ? 'italic text-[--text-muted]' : ''}`}>
              {renderMessage(m.message)}
            </div>
            {m.attachments && m.attachments.length > 0 && (
              <div className="mt-1.5 flex flex-col gap-1">
                {m.attachments.map((a) => (
                  <AttachmentRow
                    key={a.id}
                    attachment={a}
                    projectId={scope?.projectId ?? null}
                  />
                ))}
              </div>
            )}
            {m.reactions && Object.keys(m.reactions).length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1">
                {Object.entries(m.reactions).map(([emoji, people]) => {
                  const own = myUserId != null && people.some((p) => p.user_id === myUserId);
                  return <button key={emoji} type="button"
                    disabled={!canReact}
                    onClick={() => void toggleReaction(emoji)}
                    aria-label={`${emoji} ${people.length}${own ? ' including you' : ''}`}
                    title={people.map((p) => p.username).join(', ')}
                    className={`inline-flex items-center gap-1 px-1.5 py-0 h-[20px] rounded-full border text-[11px] leading-none ${own ? 'bg-[--accent]/20 border-[--accent] text-[--accent-soft-text]' : 'bg-[--surface-active] border-[--border] text-[--text]'} hover:brightness-110 disabled:opacity-60`}
                  >
                    <span>{emoji}</span>
                    <span className="font-mono">{people.length}</span>
                  </button>;
                })}
              </div>
            )}
          </>
        )}
      </div>
      {(canEditOrDelete || canPin || canReact) && (
        <div className={`absolute top-1 right-3 ${picking ? 'opacity-100' : 'opacity-0'} group-hover:opacity-100 flex items-center gap-0.5 bg-[--panel-strong] border border-[--border] rounded-md px-1 py-0.5`}>
          {canReact && (
            <div className="relative">
              <button
                onClick={() => setPicking((v) => !v)}
                title="Add reaction"
                aria-label="Add reaction"
                aria-expanded={picking}
                className="w-5 h-5 flex items-center justify-center rounded text-[--text-muted] hover:text-[--accent] hover:bg-[--panel]"
              >
                +
              </button>
              {picking && (
                <div role="menu" aria-label="Pick a reaction" className="absolute top-full right-0 mt-1 flex items-center gap-0.5 bg-[--panel-strong] border border-[--border] rounded-md px-1 py-0.5 shadow-md z-10">
                  {['👍', '🎉', '❤️', '😄', '🚀', '👀', '✅'].map((e) => (
                    <button key={e} type="button" role="menuitem" title={e} aria-label={`React with ${e}`}
                      onClick={() => void toggleReaction(e)}
                      className="w-6 h-6 flex items-center justify-center rounded hover:bg-[--panel] text-base leading-none">{e}</button>
                  ))}
                </div>
              )}
            </div>
          )}
          {canPin && (
            <button
              onClick={() => void togglePin()}
              title={pinned ? 'Unpin' : 'Pin'}
              aria-label={pinned ? 'Unpin message' : 'Pin message'}
              className="w-5 h-5 flex items-center justify-center rounded text-[--text-muted] hover:text-[--accent] hover:bg-[--panel]"
            >
              📌
            </button>
          )}
          {canEditOrDelete && (
            <>
              <button
                onClick={() => change(m.message)}
                title="Edit"
                className="w-5 h-5 flex items-center justify-center rounded text-[--text-muted] hover:text-[--text] hover:bg-[--panel]"
              >
                <EditIcon />
              </button>
              <button
                onClick={() => void remove()}
                title="Delete"
                className="w-5 h-5 flex items-center justify-center rounded text-[--text-muted] hover:text-[--danger] hover:bg-[--panel]"
              >
                <DeleteIcon />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Lightweight @mention highlighter. Marks `@handle` fragments so mentions
 * stand out even without a proper markdown pipeline. Everything else is
 * rendered as plain text (no HTML injection).
 */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/**
 * Renders one chat-message attachment as a compact card with two actions:
 *   • Download — writes bytes to the OS Downloads folder (avoiding overwrites)
 *   • Reveal in Finder — only shown after a successful download so the row
 *     has something to point at. Repeated downloads re-use the last-saved
 *     path unless the user closes/reopens the pane.
 * Global-channel attachments still require the verified REST project context.
 */
function AttachmentRow({ attachment, projectId }: { attachment: Attachment; projectId: number | null }) {
  const { epoch, isCurrent } = useCurrentChat();
  const [busy, setBusy] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  async function download() {
    if (!isCurrent()) return;
    if (projectId == null) {
      toast('No project context — cannot download', { kind: 'warning' });
      return;
    }
    setBusy(true);
    try {
      const { path } = await api.invoke('metaproject:download-attachment', {
        epoch, projectId, attachmentId: attachment.id, filename: attachment.filename,
      });
      if (!isCurrent()) return;
      setSavedPath(path);
      toast('Attachment downloaded', { kind: 'success' });
    } catch {
      if (isCurrent()) toast('Could not download the attachment.', { kind: 'error' });
    } finally { if (isCurrent()) setBusy(false); }
  }
  async function reveal() {
    if (!savedPath || !isCurrent()) return;
    try { await api.invoke('app:reveal-in-folder', { path: savedPath }); }
    catch { if (isCurrent()) toast('Could not open the downloads folder.', { kind: 'error' }); }
  }
  return (
    <div className="inline-flex max-w-full items-center gap-2 bg-[--panel-strong] border border-[--border] rounded-md px-2.5 py-1.5">
      <div className="w-7 h-7 rounded-md bg-[--panel] border border-[--border] flex items-center justify-center text-[--text-muted] shrink-0">
        <FileIcon />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-medium truncate" title={attachment.filename}>{attachment.filename}</div>
        <div className="text-[10px] text-[--text-muted]">
          {formatBytes(attachment.file_size)}
          {attachment.mime_type && <> · {attachment.mime_type}</>}
        </div>
      </div>
      <button
        onClick={download}
        disabled={busy || projectId === null}
        title={savedPath ? `Re-download to Downloads` : 'Download to Downloads'}
        className="text-[--text-muted] hover:text-[--text] w-6 h-6 flex items-center justify-center rounded hover:bg-[--panel]"
      >
        {busy ? <span className="mp-spinner text-[10px]" aria-hidden /> : <DownloadIcon />}
      </button>
      {savedPath && (
        <button
          onClick={reveal}
          title="Show in Finder"
          className="text-[--text-muted] hover:text-[--text] w-6 h-6 flex items-center justify-center rounded hover:bg-[--panel]"
        >
          <FolderOpenIcon />
        </button>
      )}
    </div>
  );
}

function renderMessage(text: string): React.ReactNode {
  const parts = text.split(/(@[A-Za-z0-9._-]+)/g);
  return parts.map((p, i) =>
    p.startsWith('@')
      ? <span key={i} className="rounded px-1 bg-[color:var(--accent)]/20 text-[color:var(--accent)] font-medium">{p}</span>
      : <span key={i}>{p}</span>,
  );
}

function maybeNotify(m: Msg, me: string | null) {
  const mentioned = me && m.message.match(/@[A-Za-z0-9._-]+/g)?.some((token) => token.slice(1).toLowerCase() === me.toLowerCase());
  const unfocused = !document.hasFocus();
  if (!mentioned && !unfocused) return;
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      return new Notification(mentioned ? `@${me}` : (m.user_name ?? 'metaproject'), { body: m.message });
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
  } catch { /* ignore */ }
}
