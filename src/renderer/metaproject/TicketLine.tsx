/** The ticket of a branch under its name in the list: what it is about and where it stands. */
import type { FoundTicket } from '@shared/metaproject-contract';
import { TICKET_COPY as COPY } from './ticket-copy';
import { TicketStatus } from './TicketStatus';
import { useTicketMenu } from './useTicketMenu';
import type { LinkedFolder } from './useTickets';

interface Props {
  readonly folder: LinkedFolder;
  readonly found: FoundTicket;
  readonly onOpen: (found: FoundTicket) => void;
}

export function TicketLine({ folder, found, onOpen }: Props): React.JSX.Element {
  const { trigger, menu } = useTicketMenu({ folder, found, onOpen });
  const { asked, ticket } = found;
  return <>
    <button type="button" data-ticket={ticket.key} title={COPY.chipTip(ticket, asked)} aria-label={COPY.chipLabel(ticket)} onClick={() => onOpen(found)} {...trigger}
      className="flex w-full min-w-0 items-center gap-2 rounded text-left text-[11px] text-[--text-muted] hover:text-[--text] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent]">
      <span className="min-w-0 flex-1 truncate">{ticket.title}</span>
      {/* Long names of columns give way before the title is gone, and the dot stays in any case. */}
      <span className="min-w-1.5 max-w-[45%] shrink-0"><TicketStatus column={ticket.column} /></span>
    </button>
    {menu}
  </>;
}
