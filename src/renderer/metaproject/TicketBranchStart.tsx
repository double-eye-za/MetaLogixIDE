/** The way from the branch list to a new branch for a ticket. */
import { useState } from 'react';
import type { Project } from '@shared/types';
import type { BranchOption } from '@shared/worktree-types';
import { TICKET_COPY as COPY, TICKET_TESTIDS as IDS } from './ticket-copy';
import { TicketBranchDialog } from './TicketBranchDialog';
import type { LinkedFolder } from './useTickets';

interface Props {
  readonly folder: LinkedFolder;
  readonly branches: ReadonlyMap<string, readonly BranchOption[]>;
  readonly onCreated: () => void;
  readonly onOpenProject: (project: Project) => unknown;
}

export function TicketBranchStart(props: Props): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" data-testid={IDS.fromTicket} title={COPY.fromTicketTip} aria-haspopup="dialog" onClick={() => setOpen(true)}
      className="min-h-6 rounded-md border border-[--border] bg-[--surface-active] hover:bg-[--panel-strong] text-[--text] text-xs px-2 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-[--accent]">{COPY.fromTicket}</button>
    {open && <TicketBranchDialog {...props} onClose={() => setOpen(false)} />}
  </>;
}
