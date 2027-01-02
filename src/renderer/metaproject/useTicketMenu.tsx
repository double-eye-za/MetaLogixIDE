/** The menu of a ticket, the same in the status bar and in the list of branches. */
import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { api } from '@renderer/api';
import { ContextMenu, type ContextMenuItem } from '@renderer/components/ContextMenu';
import { toast } from '@renderer/hooks/useToasts';
import type { FoundTicket, MetaprojectTicket } from '@shared/metaproject-contract';
import { TICKET_COPY as COPY, ticketFailure } from './ticket-copy';
import { isNotStarted, useStartTicket } from './useStartTicket';
import type { LinkedFolder } from './useTickets';

interface Options {
  readonly folder: LinkedFolder;
  readonly found: FoundTicket;
  readonly onOpen: (found: FoundTicket) => void;
}

/** `trigger` goes on the button that stands for the ticket, `menu` next to it. */
export function useTicketMenu({ folder, found, onOpen }: Options) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const start = useStartTicket(folder.projectId);
  const { ticket } = found;
  const { key, address } = ticket;
  const items: ContextMenuItem[] = [
    { label: COPY.openHere, onClick: () => onOpen(found) },
    { label: COPY.openInBrowser, onClick: () => void openInBrowser(folder, ticket), separatorAfter: true },
    ...(isNotStarted(ticket) ? [{ label: COPY.start, onClick: () => void start(ticket, COPY.notStarted(key)), separatorAfter: true }] : []),
    { label: COPY.copyNumber, onClick: () => void copy(key, COPY.numberCopied) },
    { label: COPY.copyLink, onClick: () => void copy(`${folder.origin}${address}`, COPY.linkCopied) },
  ];
  const open = (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, x: number, y: number): void => {
    event.preventDefault();
    opener.current = event.currentTarget;
    setAt({ x, y });
  };
  const close = (): void => { setAt(null); opener.current?.focus(); };
  const trigger = {
    'aria-haspopup': 'menu',
    'aria-expanded': at !== null,
    onContextMenu: (event: MouseEvent<HTMLElement>) => open(event, event.clientX, event.clientY),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      const { left, top } = event.currentTarget.getBoundingClientRect();
      open(event, left, top);
    },
  } as const;
  // A frosted panel would hold a fixed menu inside it, so the menu stands beside the app.
  const menu: ReactNode = createPortal(<>
    {at && <span data-over-board hidden />}
    <AnimatePresence>
      {at && <ContextMenu key="ticket-menu" x={at.x} y={at.y} items={items} autoFocus onClose={close} />}
    </AnimatePresence>
  </>, document.body);
  return { trigger, menu };
}

async function openInBrowser({ projectId, revision }: LinkedFolder, { key, address }: MetaprojectTicket): Promise<void> {
  const failed = (detail: string): void => { toast(COPY.browserFailed(key), { kind: 'error', detail }); };
  try {
    const result = await api.invoke('metaproject:board-browser', { projectId, revision, page: address });
    if (!result.ok) failed(ticketFailure(result));
  } catch { failed(ticketFailure({ reason: 'unavailable' })); }
}

async function copy(text: string, done: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast(done, { kind: 'success', timeoutMs: 1200 }); }
  catch { toast(COPY.copyFailed, { kind: 'error' }); }
}
