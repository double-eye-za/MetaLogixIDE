import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '@renderer/api';
import { useOptionalMetaprojectSession } from './session';

export interface ChatUnreadApi {
  readonly unread: Record<number, number>;
  readonly markRead: (channelId: number) => void;
}

const empty: ChatUnreadApi = { unread: {}, markRead: () => {} };
const ChatUnreadContext = createContext<ChatUnreadApi>(empty);

/**
 * Renderer-level channel-unread store. Subscribes to `metaproject:chat-event` for the lifetime of
 * the signed-in session so BranchesPanel (and any other surface outside Chat) can show badges even
 * when the Chat view isn't mounted. Resets on sign-out / epoch change. Owned by App.tsx.
 */
export function ChatUnreadProvider({ children }: { children: ReactNode }) {
  const session = useOptionalMetaprojectSession();
  const signedIn = session?.snapshot?.phase === 'signed-in' ? session.snapshot : null;
  const epoch = signedIn?.epoch;
  const actorId = signedIn?.actor.id;
  const [unread, setUnread] = useState<Record<number, number>>({});

  useEffect(() => { setUnread({}); }, [epoch, actorId]);

  useEffect(() => {
    if (epoch === undefined || actorId === undefined) return;
    return api.on('metaproject:chat-event', ({ epoch: incoming, event, payload }) => {
      if (incoming !== epoch) return;
      if (event !== 'channel_message') return;
      const p = payload as { channel_id?: number; message?: { user_id?: number } } | undefined;
      const channelId = p?.channel_id;
      const senderId = p?.message?.user_id;
      if (typeof channelId !== 'number') return;
      if (senderId === actorId) return;
      setUnread((prior) => ({ ...prior, [channelId]: (prior[channelId] ?? 0) + 1 }));
    });
  }, [epoch, actorId]);

  const markRead = useCallback((channelId: number) => {
    setUnread((prior) => (prior[channelId] ? { ...prior, [channelId]: 0 } : prior));
  }, []);

  const value = useMemo<ChatUnreadApi>(() => ({ unread, markRead }), [unread, markRead]);
  return <ChatUnreadContext.Provider value={value}>{children}</ChatUnreadContext.Provider>;
}

export function useChatUnread(): ChatUnreadApi { return useContext(ChatUnreadContext); }
