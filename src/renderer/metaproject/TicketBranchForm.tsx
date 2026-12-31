/** Second step of starting a branch from a ticket: its name, its folder and whether the ticket moves along. */
import { useId, useState } from 'react';
import { api } from '@renderer/api';
import { FIELD } from '@renderer/components/git/CreateWorktreeFields';
import { gitRefusal } from '@renderer/git-refusal';
import { toast } from '@renderer/hooks/useToasts';
import { useWorktreeCreate } from '@renderer/hooks/useWorktreeCreate';
import { useWorktreeCreateForm, type CreateForm } from '@renderer/hooks/useWorktreeCreateForm';
import type { OkList } from '@renderer/hooks/useWorktrees';
import { WORKTREES_COPY } from '@renderer/worktrees-copy';
import type { MetaprojectTicket } from '@shared/metaproject-contract';
import { BRANCH_TYPES, branchType, suggestBranchName, withBranchType, type BranchType } from '@shared/ticket-branch-name';
import type { Project } from '@shared/types';
import { useMetaprojectSession } from './session';
import { TICKET_COPY as COPY, TICKET_TESTIDS as IDS, ticketFailure } from './ticket-copy';
import { dialogButton, TicketDialogFrame } from './TicketDialogFrame';
import { TicketStatus } from './TicketStatus';

interface Props {
  readonly projectId: number;
  readonly list: OkList;
  readonly ticket: MetaprojectTicket;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onCreated: () => void;
  readonly onOpenProject: (project: Project) => unknown;
}

export function TicketBranchForm({ projectId, list, ticket, onBack, onClose, onCreated, onOpenProject }: Props): React.JSX.Element {
  const start = useStart(projectId, ticket);
  const notStarted = ticket.column.kind === 'backlog' || ticket.column.kind === 'todo';
  const [move, setMove] = useState(true);
  const form = useWorktreeCreateForm(projectId, list, { name: suggestBranchName('feat', ticket), openAfter: true });
  const { pending, problem, submit } = useWorktreeCreate({
    projectId, form, onClose, onCreated, onOpenProject, explain: gitRefusal,
    // The branch comes first: a ticket in progress without one would be the worse half.
    beforeOpen: notStarted && move ? start : undefined,
  });
  return <TicketDialogFrame title={COPY.dialogTitle} busy={pending} onClose={onClose}>
    <form onSubmit={(event) => { void submit(event); }} className="space-y-4">
      <div className="flex items-start gap-3 rounded-md border border-[--border] px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="break-words">{ticket.title}</p>
          <p className="flex items-center gap-3 text-sm text-[--text-muted]"><span className="whitespace-nowrap">{ticket.key}</span><TicketStatus column={ticket.column} /></p>
          {!ticket.mine && ticket.who && <p className="text-sm">{COPY.takenBy(ticket.who)}</p>}
        </div>
        <button type="button" onClick={onBack} disabled={pending} className="shrink-0 rounded text-sm underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent] disabled:opacity-50">{COPY.chooseAnother}</button>
      </div>
      <NameFields form={form} pending={pending} />
      <Checkbox testId={IDS.openAfter} label={COPY.openAfter} checked={form.openAfter} disabled={pending} onChange={form.setOpenAfter} />
      {notStarted && <Checkbox testId={IDS.move} label={COPY.move} checked={move} disabled={pending} onChange={setMove} />}
      {problem && <p role="alert" className="text-[--danger] break-words">{problem}</p>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <button type="button" onClick={onClose} disabled={pending} className={`${dialogButton} bg-[--panel-strong]`}>{COPY.cancel}</button>
        <button type="submit" data-testid={IDS.branchSubmit} disabled={pending} className={`${dialogButton} bg-[color:var(--accent)] text-[--accent-text]`}>{pending ? COPY.creating : COPY.create}</button>
      </div>
    </form>
  </TicketDialogFrame>;
}

/** Moves the ticket. The branch is there by then, so a no is worth a message but stops nothing. */
function useStart(projectId: number, { id, key }: MetaprojectTicket): () => Promise<void> {
  const { current } = useMetaprojectSession();
  return async () => {
    const failed = (detail: string): void => { toast(COPY.notMoved(key), { kind: 'warning', detail }); };
    const now = current();
    if (now?.phase !== 'signed-in') { failed(ticketFailure({ reason: 'signed-out' })); return; }
    try {
      const result = await api.invoke('metaproject:tickets-start', { projectId, epoch: now.epoch, ticket: id });
      if (result.ok) toast(COPY.moved(result.value.key, result.value.column.name), { kind: 'success' });
      else failed(ticketFailure(result));
    } catch { failed(ticketFailure({ reason: 'unavailable' })); }
  };
}

function NameFields({ form, pending }: { form: CreateForm; pending: boolean }): React.JSX.Element {
  const id = useId();
  const { name, nameError, base } = form;
  return <>
    <div className="space-y-1">
      <div className="flex gap-3">
        <div className="w-28 shrink-0 space-y-1">
          <label htmlFor={`${id}-type`} className="block">{COPY.typeLabel}</label>
          <select id={`${id}-type`} data-testid={IDS.branchType} className={FIELD} value={branchType(name)} disabled={pending}
            onChange={(event) => form.setName(withBranchType(name, event.target.value as BranchType))}>
            {BRANCH_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            <option value="">{COPY.noType}</option>
          </select>
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <label htmlFor={`${id}-name`} className="block">{COPY.nameLabel}</label>
          <input id={`${id}-name`} data-first-field data-testid={IDS.branchName} className={`${FIELD} font-mono text-sm`} value={name} disabled={pending} autoComplete="off" spellCheck={false}
            aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? `${id}-error` : `${id}-base`} onChange={(event) => form.setName(event.target.value)} />
        </div>
      </div>
      {nameError && <p id={`${id}-error`} className="text-sm text-[--danger]">{nameError}</p>}
      {base && <p id={`${id}-base`} className="text-sm text-[--text-muted]">{WORKTREES_COPY.baseHint(base)}. {COPY.changesStay}</p>}
    </div>
    <div className="space-y-1">
      <label htmlFor={`${id}-folder`} className="block">{COPY.folderLabel}</label>
      <input id={`${id}-folder`} data-testid={IDS.branchFolder} className={`${FIELD} font-mono text-sm`} value={form.folderValue} disabled={pending} autoComplete="off" spellCheck={false}
        onChange={(event) => form.setFolder(event.target.value)} />
    </div>
  </>;
}

function Checkbox({ testId, label, checked, disabled, onChange }: { testId: string; label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }): React.JSX.Element {
  return <label className="flex items-center gap-2">
    <input type="checkbox" data-testid={testId} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    {label}
  </label>;
}
