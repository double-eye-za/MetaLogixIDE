/** First step of starting a branch from a ticket: which one. */
import { useState } from 'react';
import { FIELD } from '@renderer/components/git/CreateWorktreeFields';
import type { MetaprojectTicket } from '@shared/metaproject-contract';
import type { BranchOption } from '@shared/worktree-types';
import { TICKET_COPY as COPY, TICKET_TESTIDS as IDS, ticketFailure } from './ticket-copy';
import { dialogButton, TicketDialogFrame } from './TicketDialogFrame';
import { TicketStatus } from './TicketStatus';
import { useTicketChoices } from './useTicketChoices';
import type { LinkedFolder } from './useTickets';

interface Props {
  readonly folder: LinkedFolder;
  readonly branches: ReadonlyMap<string, readonly BranchOption[]>;
  readonly onChoose: (ticket: MetaprojectTicket) => void;
  readonly onClose: () => void;
}

export function TicketPicker({ folder, branches, onChoose, onClose }: Props): React.JSX.Element {
  const [words, setWords] = useState('');
  const { asked, choices, busy, failure, reload } = useTicketChoices(folder, words);
  const none = choices && !choices.here.length && !choices.elsewhere.length;
  return <TicketDialogFrame title={COPY.dialogTitle} onClose={onClose}>
    <input type="search" data-first-field data-testid={IDS.search} className={FIELD} aria-label={COPY.search} placeholder={COPY.search} value={words}
      maxLength={200} autoComplete="off" spellCheck={false} onChange={(event) => setWords(event.target.value)} />
    <div data-testid={IDS.list} aria-busy={busy} className="h-72 overflow-y-auto -mx-2 space-y-3">
      {!choices && !failure && <p role="status" className="px-2 text-[--text-muted]">{COPY.loading}</p>}
      {failure && <div className="px-2 space-y-3">
        <p role="alert">{ticketFailure({ reason: failure })}</p>
        <button type="button" onClick={reload} className={`${dialogButton} bg-[--panel-strong]`}>{COPY.retry}</button>
      </div>}
      {none && <p role="status" className="px-2 text-[--text-muted]">{asked ? COPY.nothingFound(asked) : COPY.nothingOpen}</p>}
      {choices && <Group label={COPY.thisProject} tickets={choices.here} branches={branches} onChoose={onChoose} />}
      {choices && <Group label={COPY.otherProjects} tickets={choices.elsewhere} branches={branches} withProject onChoose={onChoose} />}
    </div>
    <div className="flex justify-end">
      <button type="button" onClick={onClose} className={`${dialogButton} bg-[--panel-strong]`}>{COPY.cancel}</button>
    </div>
  </TicketDialogFrame>;
}

interface GroupProps {
  readonly label: string;
  readonly tickets: readonly MetaprojectTicket[];
  readonly branches: Props['branches'];
  readonly withProject?: boolean;
  readonly onChoose: (ticket: MetaprojectTicket) => void;
}

function Group({ label, tickets, branches, withProject = false, onChoose }: GroupProps): React.JSX.Element | null {
  if (!tickets.length) return null;
  return <div role="group" aria-label={label}>
    <p className="px-2 pb-1 text-sm text-[--text-muted]">{label}</p>
    {tickets.map((ticket) => <button key={ticket.id} type="button" data-ticket={ticket.key} onClick={() => onChoose(ticket)}
      className="block w-full min-w-0 rounded-md px-2 py-1.5 text-left hover:bg-[--surface-hover] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[--accent]">
      <span className="block truncate" title={ticket.title}>{ticket.title}</span>
      <span className="flex items-center gap-3 text-sm text-[--text-muted]">
        <span className="whitespace-nowrap">{ticket.key}</span>
        {withProject && <span className="truncate">{ticket.project}</span>}
        <TicketStatus column={ticket.column} />
        {branches.has(ticket.id) && <span className="ml-auto whitespace-nowrap">{COPY.hasBranch}</span>}
      </span>
    </button>)}
  </div>;
}
