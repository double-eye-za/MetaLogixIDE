import { useState, type FormEvent } from 'react';
import { api } from '@renderer/api';
import { toast } from '@renderer/hooks/useToasts';
import { WORKTREES_COPY as COPY } from '@renderer/worktrees-copy';
import type { Project } from '@shared/types';
import type { CreateInvalidReason, CreateResult } from '@shared/worktree-types';
import type { CreateForm } from './useWorktreeCreateForm';
import { handleOpenResult } from './useWorktreeOpen';

interface Options {
  readonly projectId: number;
  readonly form: CreateForm;
  readonly onClose: () => void;
  readonly onCreated: () => void;
  readonly onOpenProject: (project: Project) => unknown;
  /** Runs once the worktree exists and before it opens, which may replace the view that asked. */
  readonly beforeOpen?: (() => Promise<void>) | undefined;
  /** Puts git's message into words for `problem`. Without it the message toasts as it is. */
  readonly explain?: (message: string) => string;
}

const INVALID_TEXT: Record<CreateInvalidReason, string> = { ...COPY.branchInvalid, ...COPY.createInvalid };

const messageOf = (e: unknown): string => String(e).replace(/^Error:\s*/, '');
const lastSegment = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * Sends the New worktree form. `submit` reveals any name error and sends nothing while the form is
 * invalid or a create is running. A refusal shows in `problem`; a git error, timeout or thrown error
 * toasts and leaves the dialog open. Success toasts, opens the new worktree when Open as project is
 * ticked (a blocked or stale open result toasts, as the row's Open does), calls `onCreated` and closes.
 */
export function useWorktreeCreate({ projectId, form, onClose, onCreated, onOpenProject, beforeOpen, explain }: Options): {
  pending: boolean;
  problem: string | null;
  submit: (event: FormEvent) => Promise<void>;
} {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function finish(path: string): Promise<void> {
    toast(COPY.created(lastSegment(path)), { kind: 'success' });
    await beforeOpen?.();
    if (form.openAfter) {
      try { handleOpenResult(await api.invoke('git:worktrees-open', { projectId, path }), onOpenProject); } catch (e) { toast(messageOf(e), { kind: 'error' }); }
    }
    onCreated();
    onClose();
  }

  async function report(r: CreateResult): Promise<boolean> {
    if (r.kind === 'created') { await finish(r.path); return true; }
    if (r.kind === 'invalid') setProblem(INVALID_TEXT[r.reason]);
    else if (r.kind === 'git-error' && explain) setProblem(explain(r.message));
    else toast(r.kind === 'timeout' ? COPY.createTimeout : r.message, { kind: 'error' });
    return false;
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    form.reveal();
    if (pending || !form.valid) return;
    setPending(true);
    setProblem(null);
    try {
      if (await report(await api.invoke('git:worktrees-create', { projectId, branch: { mode: form.mode, name: form.branch }, path: form.folderValue }))) return;
    } catch (e) {
      toast(messageOf(e), { kind: 'error' });
    }
    setPending(false);
  }

  return { pending, problem, submit };
}
