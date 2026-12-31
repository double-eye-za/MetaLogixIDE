/**
 * The ticket the current branch names, in the status bar behind the project. A click opens it in the
 * board panel, the context menu has the other ways to it. There is no chip without a ticket: a branch
 * may name one that is gone, not visible or never existed, and none of that is worth a message.
 */
import { useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { AnimatePresence } from 'motion/react';
import { api } from '@renderer/api';
import { ContextMenu, type ContextMenuItem } from '@renderer/components/ContextMenu';
import { Tooltip } from '@renderer/components/Tooltip';
import { toast } from '@renderer/hooks/useToasts';
import type { MetaprojectTicket } from '@shared/metaproject-contract';
import { ticketUrl } from '@shared/metaproject-ref';
import { useOptionalMetaprojectSession } from './session';
import { TICKET_COPY as COPY, TICKET_TESTIDS as IDS, ticketFailure } from './ticket-copy';
import { TicketStatus } from './TicketStatus';
import { useAssignment } from './useAssignment';
import { linkedFolder, ticketKeyOf, useTickets, type LinkedFolder } from './useTickets';

interface Props {
  readonly projectId: number | null;
  readonly branch: string | null;
  readonly onOpen: (key: string) => void;
}

/** Outside the session provider, as in pop-out windows, there is no account to ask with. */
export function TicketChip({ projectId, branch, onOpen }: Props): React.JSX.Element | null {
  const session = useOptionalMetaprojectSession();
  const key = ticketKeyOf(branch);
  return session && projectId !== null && key ? <BranchTicket projectId={projectId} asked={key} onOpen={onOpen} /> : null;
}

function BranchTicket({ projectId, asked, onOpen }: { projectId: number; asked: string; onOpen: Props['onOpen'] }): React.JSX.Element | null {
  const folder = linkedFolder(useAssignment(projectId).state);
  const { tickets, refresh } = useTickets(folder, [asked]);
  // Coming back to the window is the moment somebody may have moved the ticket elsewhere.
  useEffect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);
  const ticket = tickets.get(asked);
  return folder && ticket ? <Chip folder={folder} ticket={ticket} asked={asked} onOpen={onOpen} /> : null;
}

function Chip({ folder, ticket, asked, onOpen }: { folder: LinkedFolder; ticket: MetaprojectTicket; asked: string; onOpen: Props['onOpen'] }): React.JSX.Element {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { key, title, column } = ticket;
  const items: ContextMenuItem[] = [
    { label: COPY.openHere, onClick: () => onOpen(key) },
    { label: COPY.openInBrowser, onClick: () => void openInBrowser(folder, key), separatorAfter: true },
    { label: COPY.copyNumber, onClick: () => void copy(key, COPY.numberCopied) },
    { label: COPY.copyLink, onClick: () => void copy(ticketUrl(folder.origin, key), COPY.linkCopied) },
  ];
  const openMenu = (event: MouseEvent): void => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); };
  const openMenuByKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    const { left, top } = event.currentTarget.getBoundingClientRect();
    setMenu({ x: left, y: top });
  };
  return <>
    {/* The ticket gives way first when the bar gets narrow, first its title, then its state. The factor is that
        high because a neighbour that lost even a part of a pixel would break its text into two lines. */}
    <Tooltip label={COPY.chipTip(ticket, asked)} side="top" focusable wrapClassName="min-w-24 shrink-[99999]">
      <button type="button" data-testid={IDS.chip} data-ticket={key} aria-haspopup="menu" aria-expanded={menu !== null} aria-label={COPY.chipLabel(ticket)}
        onClick={() => onOpen(key)} onContextMenu={openMenu} onKeyDown={openMenuByKey}
        className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-md px-1.5 py-0 text-[--text] hover:bg-[--surface-hover] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[--accent]">
        <span className="shrink-0 font-medium">{key}</span>
        <span className="min-w-0 max-w-[24ch] shrink-[99999] truncate">{title}</span>
        <TicketStatus column={column} />
      </button>
    </Tooltip>
    {menu && <span data-over-board hidden />}
    <AnimatePresence>
      {menu && <ContextMenu key="ticket-menu" x={menu.x} y={menu.y} items={items} autoFocus onClose={() => setMenu(null)} />}
    </AnimatePresence>
  </>;
}

async function openInBrowser({ projectId, revision }: LinkedFolder, ticket: string): Promise<void> {
  const failed = (detail: string): void => { toast(COPY.browserFailed(ticket), { kind: 'error', detail }); };
  try {
    const result = await api.invoke('metaproject:board-browser', { projectId, revision, ticket });
    if (!result.ok) failed(ticketFailure(result));
  } catch { failed(ticketFailure({ reason: 'unavailable' })); }
}

async function copy(text: string, done: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast(done, { kind: 'success', timeoutMs: 1200 }); }
  catch { toast(COPY.copyFailed, { kind: 'error' }); }
}
