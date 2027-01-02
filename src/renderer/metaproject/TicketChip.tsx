/**
 * The ticket the current branch names, in the status bar behind the project. A click opens it in the
 * board panel, the context menu has the other ways to it. There is no chip without a ticket: a branch
 * may name one that is gone, not visible or never existed, and none of that is worth a message.
 */
import { Tooltip } from '@renderer/components/Tooltip';
import type { FoundTicket } from '@shared/metaproject-contract';
import { useOptionalMetaprojectSession } from './session';
import { TICKET_COPY as COPY, TICKET_TESTIDS as IDS } from './ticket-copy';
import { TicketStatus } from './TicketStatus';
import { useAssignment } from './useAssignment';
import { useTicketMenu } from './useTicketMenu';
import { linkedFolder, ticketKeyOf, useTickets, type LinkedFolder } from './useTickets';

interface Props {
  readonly projectId: number | null;
  readonly branch: string | null;
  readonly onOpen: (found: FoundTicket) => void;
}

/** Outside the session provider, as in pop-out windows, there is no account to ask with. */
export function TicketChip({ projectId, branch, onOpen }: Props): React.JSX.Element | null {
  const session = useOptionalMetaprojectSession();
  const key = ticketKeyOf(branch);
  return session && projectId !== null && key ? <BranchTicket projectId={projectId} asked={key} onOpen={onOpen} /> : null;
}

function BranchTicket({ projectId, asked, onOpen }: { projectId: number; asked: string; onOpen: Props['onOpen'] }): React.JSX.Element | null {
  const folder = linkedFolder(useAssignment(projectId).state);
  const { tickets } = useTickets(folder, [asked]);
  const ticket = tickets.get(asked);
  return folder && ticket ? <Chip folder={folder} found={{ asked, ticket }} onOpen={onOpen} /> : null;
}

function Chip({ folder, found, onOpen }: { folder: LinkedFolder; found: FoundTicket; onOpen: Props['onOpen'] }): React.JSX.Element {
  const { trigger, menu } = useTicketMenu({ folder, found, onOpen });
  const { asked, ticket } = found;
  const { key, title, column } = ticket;
  return <>
    {/* In a narrow bar the title gives way first, then the name of the column, down to its dot, and the number never.
        StatusBar.tsx explains the factor. */}
    <Tooltip label={COPY.chipTip(ticket, asked)} side="top" focusable wrapClassName="shrink-[99999]">
      <button type="button" data-testid={IDS.chip} data-ticket={key} aria-label={COPY.chipLabel(ticket)} onClick={() => onOpen(found)} {...trigger}
        className="grid grid-cols-[auto_minmax(0.75rem,auto)] items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0 text-[--text] hover:bg-[--surface-hover] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[--accent]">
        <span className="font-medium">{key}</span>
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          <span className="min-w-0 max-w-[24ch] shrink-[99999] truncate">{title}</span>
          <TicketStatus column={column} />
        </span>
      </button>
    </Tooltip>
    {menu}
  </>;
}
