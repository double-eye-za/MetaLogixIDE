/** Starts a branch from a ticket: first which ticket, then the branch. It gets its own folder, as every branch the IDE makes. */
import { useState } from 'react';
import { useWorktrees } from '@renderer/hooks/useWorktrees';
import { WORKTREES_COPY } from '@renderer/worktrees-copy';
import type { MetaprojectTicket } from '@shared/metaproject-contract';
import type { Project } from '@shared/types';
import type { BranchOption } from '@shared/worktree-types';
import { TICKET_COPY as COPY } from './ticket-copy';
import { TicketBranchForm } from './TicketBranchForm';
import { dialogButton, TicketDialogFrame } from './TicketDialogFrame';
import { TicketPicker } from './TicketPicker';
import type { LinkedFolder } from './useTickets';

interface Props {
  readonly folder: LinkedFolder;
  /** The local branches of each ticket, by its id. */
  readonly branches?: ReadonlyMap<string, readonly BranchOption[]>;
  readonly onClose: () => void;
  readonly onCreated: () => void;
  readonly onOpenProject: (project: Project) => unknown;
}

const none: NonNullable<Props['branches']> = new Map();

export function TicketBranchDialog({ folder, branches = none, ...done }: Props): React.JSX.Element {
  const { projectId } = folder;
  const [ticket, setTicket] = useState<MetaprojectTicket | null>(null);
  const { view } = useWorktrees(projectId, true);
  if (!ticket) return <TicketPicker folder={folder} branches={branches} onChoose={setTicket} onClose={done.onClose} />;
  if (view.kind === 'ok') return <TicketBranchForm key={ticket.id} projectId={projectId} list={view.data} ticket={ticket} branches={branches.get(ticket.id) ?? []} onBack={() => setTicket(null)} {...done} />;
  return <TicketDialogFrame title={COPY.dialogTitle} onClose={done.onClose}>
    {view.kind === 'loading'
      ? <p role="status" className="text-[--text-muted]">{COPY.loading}</p>
      : <p role="alert">{view.kind === 'message' ? view.text : WORKTREES_COPY.listFailed}</p>}
    <div className="flex justify-end">
      <button type="button" onClick={done.onClose} className={`${dialogButton} bg-[--panel-strong]`}>{COPY.cancel}</button>
    </div>
  </TicketDialogFrame>;
}
