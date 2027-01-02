/** The branches a ticket already has, so that nobody makes a second one by mistake. */
import { useState } from 'react';
import { api } from '@renderer/api';
import { gitRefusal } from '@renderer/git-refusal';
import { defaultFolder } from '@renderer/hooks/useWorktreeCreateForm';
import { handleOpenResult } from '@renderer/hooks/useWorktreeOpen';
import type { OkList } from '@renderer/hooks/useWorktrees';
import { WORKTREES_COPY } from '@renderer/worktrees-copy';
import type { Project } from '@shared/types';
import type { BranchOption, CreateResult } from '@shared/worktree-types';
import { TICKET_COPY as COPY } from './ticket-copy';

interface Options {
  readonly projectId: number;
  readonly list: OkList;
  readonly onClose: () => void;
  readonly onCreated: () => void;
  readonly onOpenProject: (project: Project) => unknown;
}

/** Opens the folder of a branch as a project. One that has no folder gets it first, like every branch the IDE makes. */
export function useOpenBranch({ projectId, list, onClose, onCreated, onOpenProject }: Options) {
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function folderOf({ name, checkedOutAt }: BranchOption): Promise<string | null> {
    if (checkedOutAt !== null) return checkedOutAt;
    const made = await api.invoke('git:worktrees-create', { projectId, branch: { mode: 'existing', name }, path: defaultFolder(list.defaultParent, name) });
    if (made.kind !== 'created') { setProblem(whyNot(made)); return null; }
    onCreated();
    return made.path;
  }

  async function open(branch: BranchOption): Promise<void> {
    if (opening) return;
    setOpening(true);
    setProblem(null);
    try {
      const path = await folderOf(branch);
      if (path !== null) {
        handleOpenResult(await api.invoke('git:worktrees-open', { projectId, path }), onOpenProject);
        onClose();
      }
    } catch (error) { setProblem(String(error).replace(/^Error:\s*/, '')); }
    setOpening(false);
  }
  return { opening, problem, open };
}

function whyNot(made: Exclude<CreateResult, { kind: 'created' }>): string {
  if (made.kind === 'invalid') return { ...WORKTREES_COPY.branchInvalid, ...WORKTREES_COPY.createInvalid }[made.reason];
  return made.kind === 'timeout' ? WORKTREES_COPY.createTimeout : gitRefusal(made.message);
}

interface Props {
  readonly branches: readonly BranchOption[];
  /** The branch of the folder that is open right now. */
  readonly here: string | null;
  readonly disabled: boolean;
  readonly onOpen: (branch: BranchOption) => void;
}

export function TicketBranches({ branches, here, disabled, onOpen }: Props): React.JSX.Element | null {
  if (!branches.length) return null;
  return <div role="group" aria-label={COPY.existing} className="space-y-1">
    <p>{COPY.existing}</p>
    {branches.map((branch) => <div key={branch.name} className="flex items-center gap-3">
      <span className="min-w-0 flex-1 truncate font-mono text-sm" title={branch.name}>{branch.name}</span>
      {branch.name === here
        ? <span className="shrink-0 text-sm text-[--text-muted]">{COPY.branchHere}</span>
        : <button type="button" data-first-field aria-label={COPY.openBranch(branch.name)} disabled={disabled} onClick={() => onOpen(branch)}
            className="min-h-9 shrink-0 rounded-md border border-[--border] bg-[--surface-active] px-3 text-sm hover:bg-[--panel-strong] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent] disabled:opacity-50">{COPY.open}</button>}
    </div>)}
  </div>;
}
