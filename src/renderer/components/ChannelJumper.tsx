import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@renderer/api';
import { ModalFrame } from '@renderer/components/ModalFrame';
import { noChatCopy } from '@renderer/metaproject/messages';
import { useOptionalMetaprojectSession } from '@renderer/metaproject/session';

interface Channel {
  readonly id: number;
  readonly project_id: number | null;
  readonly name: string;
  readonly is_private: boolean;
}

interface Props {
  readonly onPickChannel: (channelId: number) => void;
  readonly onClose: () => void;
}

/**
 * ⌘⇧J quick-jump. Lists every channel the signed-in viewer can see, filters by typed text
 * and opens the selected one via the host's existing open-channel surface (same path the
 * Branches panel uses). Arrow keys and Enter drive it from the keyboard. DMs are not yet
 * selectable — Chat's scope is channel-only.
 */
export function ChannelJumper({ onPickChannel, onClose }: Props) {
  const session = useOptionalMetaprojectSession();
  const snapshot = session?.snapshot;
  const signedIn = snapshot?.phase === 'signed-in';
  const epoch = signedIn ? snapshot.epoch : null;
  const noChat = signedIn && snapshot.chat === false;
  const generation = session?.chatGeneration ?? 0;
  const [channels, setChannels] = useState<Channel[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!signedIn || epoch === null || noChat) { setChannels([]); setLoading(false); setError(null); return; }
    let live = true;
    setLoading(true); setError(null);
    void api.invoke('metaproject:list-all-channels', { scope: 'all', epoch }).then((reply) => {
      if (!live) return;
      setChannels(reply.channels);
    }).catch(() => {
      if (!live) return;
      setError('Could not load channels. Try again in a moment.');
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [signedIn, epoch, noChat, generation]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return channels;
    return channels.filter((c) => c.name.toLowerCase().includes(needle));
  }, [channels, query]);

  useEffect(() => { setSelected(0); }, [query, channels.length]);

  useEffect(() => {
    const el = listRef.current?.children[selected];
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const pick = (channel: Channel | undefined) => {
    if (!channel) return;
    onPickChannel(channel.id);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSelected((i) => Math.min(i + 1, Math.max(0, matches.length - 1))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSelected((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(matches[selected]); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };

  return <ModalFrame testId="channel-jumper" tier="blocking" motion="fade" layerClassName="flex items-start justify-center pt-24 p-4" onDismiss={onClose}>
    <div role="dialog" aria-modal="true" aria-label="Jump to channel"
      className="modal-sheet w-[480px] max-w-full flex flex-col text-[--text]"
      onKeyDown={onKeyDown}>
      <input
        autoFocus
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Jump to channel"
        aria-label="Channel name"
        className="w-full bg-transparent border-b border-[--border] px-4 py-3 text-[14px] outline-none"
      />
      {loading && <p className="px-4 py-3 text-[--text-muted] text-sm">Loading channels…</p>}
      {error && <p role="alert" className="px-4 py-3 text-[--danger] text-sm">{error}</p>}
      {noChat && <p role="status" className="px-4 py-3 text-[--text-muted] text-sm">{noChatCopy.title}</p>}
      {!noChat && !loading && !error && matches.length === 0 && <p className="px-4 py-3 text-[--text-muted] text-sm">No channels match.</p>}
      {matches.length > 0 && <ul ref={listRef} role="listbox" aria-label="Channels" className="max-h-[320px] overflow-y-auto py-1">
        {matches.map((channel, i) => (
          <li key={channel.id} role="option" aria-selected={i === selected}>
            <button
              type="button"
              onMouseEnter={() => setSelected(i)}
              onClick={() => pick(channel)}
              className={`w-full text-left px-4 py-1.5 flex items-center gap-2 text-sm ${i === selected ? 'bg-[--accent-soft]/50' : 'hover:bg-[--surface-hover]'}`}
            >
              <span aria-hidden className="text-[--text-muted] text-xs w-3">{channel.is_private ? '🔒' : channel.project_id === null ? '🌐' : '#'}</span>
              <span className="font-mono truncate">{channel.name}</span>
            </button>
          </li>
        ))}
      </ul>}
      <div className="px-4 py-2 border-t border-[--border] text-[11px] text-[--text-muted] flex items-center gap-3">
        <span>↑↓ to move</span>
        <span>Enter to open</span>
        <span>Esc to close</span>
      </div>
    </div>
  </ModalFrame>;
}
