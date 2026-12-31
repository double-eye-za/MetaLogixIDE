import { useState } from 'react';
import type { OkList } from '@renderer/hooks/useWorktrees';
import { WORKTREES_COPY as COPY } from '@renderer/worktrees-copy';
import { validateBranchName } from '@shared/branch-name';
import { branchToFolder, type BranchOption } from '@shared/worktree-types';
import { useWorktreeFreeBranches } from './useWorktreeFreeBranches';

/** Whether the form creates a new branch or checks out an existing one. */
export type CreateMode = 'new' | 'existing';

/** The create form's fields and what is derived from them; `branch` is the name to send and `valid` whether submitting may proceed. */
export interface CreateForm {
  readonly mode: CreateMode;
  readonly setMode: (mode: CreateMode) => void;
  readonly name: string;
  readonly setName: (name: string) => void;
  readonly setChosen: (branch: string) => void;
  readonly setFolder: (folder: string) => void;
  readonly openAfter: boolean;
  readonly setOpenAfter: (open: boolean) => void;
  readonly free: BranchOption[];
  readonly branch: string;
  readonly folderValue: string;
  readonly nameError: string | null;
  readonly noFree: boolean;
  readonly base: string;
  readonly valid: boolean;
  readonly reveal: () => void;
}

/** The default folder for a branch under `parent`, using the separator `parent` already uses; empty without a branch. */
export function defaultFolder(parent: string, branch: string): string {
  if (!branch) return '';
  const sep = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
  return `${parent}${sep}${branchToFolder(branch)}`;
}

/**
 * State of the New worktree form for `projectId`: mode, branch name or chosen free branch, folder
 * (pre-filled from the branch under `list.defaultParent` until edited), Open as project, and the
 * name's validation error, which shows once the user has typed or submitted (`reveal`). `initial`
 * is what a caller that already knows what the branch is for fills in first.
 */
export function useWorktreeCreateForm(projectId: number, list: OkList, initial: { readonly name?: string; readonly openAfter?: boolean } = {}): CreateForm {
  const [mode, setMode] = useState<CreateMode>('new');
  const [name, setNameState] = useState(initial.name ?? '');
  const [chosen, setChosen] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [openAfter, setOpenAfter] = useState(initial.openAfter ?? false);
  const [shown, setShown] = useState(false);
  const free = useWorktreeFreeBranches(projectId);

  const branch = mode === 'new' ? name : chosen ?? free[0]?.name ?? '';
  const folderValue = folder ?? defaultFolder(list.defaultParent, branch);
  const check = mode === 'new' ? validateBranchName(name) : { ok: true as const };
  const noFree = mode === 'existing' && free.length === 0;
  const nameError = shown && !check.ok ? COPY.branchInvalid[check.reason] : null;
  const base = list.head.branch ?? list.head.sha?.slice(0, 7) ?? '';
  const setName = (value: string): void => { setNameState(value); setShown(true); };

  return {
    mode, setMode, name, setName, setChosen, setFolder, openAfter, setOpenAfter, free, branch, folderValue, nameError, noFree, base,
    valid: check.ok && !noFree && folderValue.trim() !== '', reveal: () => setShown(true),
  };
}
