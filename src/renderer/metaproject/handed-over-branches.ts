import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * Phase B observer-mode store. When a user hands a branch over to a peer, the
 * sender's side remembers which branch went where so BranchesPanel can show
 * "observer — handed to <peer>" on the row. Local-only and best-effort; it is
 * UI state, not an authority. Keyed per project path so switching projects
 * does not cross-contaminate.
 */
export interface HandedOverBranch {
  readonly branch: string;
  readonly handedTo: string;
  /** ISO timestamp — the renderer may format relative time if useful. */
  readonly handedAt: string;
}

export interface HandedOverBranchesApi {
  readonly list: readonly HandedOverBranch[];
  readonly byBranch: ReadonlyMap<string, HandedOverBranch>;
  readonly add: (entry: { branch: string; handedTo: string }) => void;
  readonly remove: (branch: string) => void;
}

const empty: HandedOverBranchesApi = {
  list: [],
  byBranch: new Map(),
  add: () => {},
  remove: () => {},
};

export function handedOverStorageKey(projectId: number): string {
  return `metaide.handed-over-branches.${projectId}`;
}

function read(projectId: number): HandedOverBranch[] {
  try {
    const raw = window.localStorage.getItem(handedOverStorageKey(projectId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is HandedOverBranch =>
      !!e && typeof e === 'object'
      && typeof (e as HandedOverBranch).branch === 'string'
      && typeof (e as HandedOverBranch).handedTo === 'string'
      && typeof (e as HandedOverBranch).handedAt === 'string',
    );
  } catch { return []; }
}

function write(projectId: number, next: HandedOverBranch[]): void {
  try { window.localStorage.setItem(handedOverStorageKey(projectId), JSON.stringify(next)); }
  catch { /* quota or disabled */ }
}

/** Same-tab change bus. localStorage fires `storage` only across tabs; within
 *  one tab the two hook instances (App.tsx + BranchesPanel) need their own
 *  notifier so they stay in sync without a context provider. */
type Listener = (projectId: number) => void;
const listeners = new Set<Listener>();
function notify(projectId: number): void { for (const l of listeners) l(projectId); }
function subscribe(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l); }; }

/**
 * Observer-mode store for a single project. Returns an empty-noop API when
 * `projectId` is null so the hook is safe to mount outside a project context.
 */
export function useHandedOverBranches(projectId: number | null): HandedOverBranchesApi {
  const [list, setList] = useState<HandedOverBranch[]>([]);

  useEffect(() => {
    if (projectId == null) { setList([]); return; }
    setList(read(projectId));
    const off = subscribe((changedProjectId) => {
      if (changedProjectId === projectId) setList(read(projectId));
    });
    return off;
  }, [projectId]);

  const add = useCallback((entry: { branch: string; handedTo: string }) => {
    if (projectId == null) return;
    const prior = read(projectId);
    const withoutDup = prior.filter((e) => e.branch !== entry.branch);
    const next: HandedOverBranch[] = [...withoutDup, { branch: entry.branch, handedTo: entry.handedTo, handedAt: new Date().toISOString() }];
    write(projectId, next);
    setList(next);
    notify(projectId);
  }, [projectId]);

  const remove = useCallback((branch: string) => {
    if (projectId == null) return;
    const next = read(projectId).filter((e) => e.branch !== branch);
    write(projectId, next);
    setList(next);
    notify(projectId);
  }, [projectId]);

  return useMemo<HandedOverBranchesApi>(() => {
    if (projectId == null) return empty;
    const byBranch = new Map(list.map((e) => [e.branch, e] as const));
    return { list, byBranch, add, remove };
  }, [projectId, list, add, remove]);
}
