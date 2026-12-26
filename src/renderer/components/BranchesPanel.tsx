import { useEffect, useState } from 'react';
import { api } from '@renderer/api';
import type { BranchOption } from '@shared/worktree-types';

interface Props { projectId: number | null }

interface GitStatus { branch: string | null; ahead: number; behind: number; dirty: boolean }

/**
 * Branches surface — reads the local git branches in the selected project and shows which one you're on.
 * First step of the Phase A chat+collaboration rework (`docs/superpowers/specs/2026-12-25-ide-chat-collab-design.md`):
 * the branch list is standalone for now; a later pass pulls channels, presence and hand-over into the same panel.
 */
export function BranchesPanel({ projectId }: Props) {
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    if (projectId == null) { setLoading(false); setBranches([]); setStatus(null); setError(null); return; }
    let live = true;
    setLoading(true); setError(null);
    (async () => {
      try {
        const [branchesResult, statusResult] = await Promise.all([
          api.invoke('git:worktrees-branches', { projectId }),
          api.invoke('git:status', { projectId }),
        ]);
        if (!live) return;
        setBranches(branchesResult.branches);
        setStatus(statusResult.isRepo ? { branch: statusResult.branch, ahead: statusResult.ahead, behind: statusResult.behind, dirty: statusResult.dirty } : null);
      } catch (err) {
        if (!live) return;
        setError(err instanceof Error && err.message ? err.message : 'Could not read git branches.');
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [projectId, refreshToken]);

  if (projectId == null) return <div className="h-full flex items-center justify-center p-6 text-sm text-[--text-muted] text-center">Open a project to see its branches.</div>;

  return <div className="h-full flex flex-col text-sm">
    <div className="px-3 py-2 flex items-center justify-between gap-2 border-b border-[--border]">
      <span className="text-[10px] uppercase tracking-wider text-[--text-muted] font-semibold">Branches</span>
      <button type="button" aria-label="Refresh branches" title="Refresh" onClick={() => setRefreshToken((n) => n + 1)}
        className="min-h-6 min-w-6 rounded-md border border-[--border] bg-[--surface-active] hover:bg-[--panel-strong] text-[--text] text-xs px-2 focus-visible:ring-2 focus-visible:ring-[--accent]">↻</button>
    </div>
    {loading && <div className="px-3 py-3 text-[--text-muted] flex items-center gap-2"><span className="mp-spinner" aria-hidden /><span>Loading…</span></div>}
    {error && <div role="alert" className="mx-3 my-2 px-3 py-1.5 rounded-md text-xs bg-[--danger]/10 text-[--danger] border border-[--danger]/30">{error}</div>}
    {!loading && !error && branches.length === 0 && <div className="px-3 py-3 text-[--text-muted]">No local branches yet.</div>}
    {!loading && !error && branches.length > 0 && <ul className="flex-1 overflow-y-auto py-1" role="list">
      {branches.map((b) => <BranchRow key={b.name} branch={b} status={status} />)}
    </ul>}
    {!loading && !error && status && <div className="border-t border-[--border] px-3 py-2 text-[11px] text-[--text-muted]">
      {status.branch ? <>On <span className="font-mono text-[--text]">{status.branch}</span>{status.dirty ? ' · uncommitted changes' : ''}{status.ahead > 0 ? ` · ${status.ahead} ahead` : ''}{status.behind > 0 ? ` · ${status.behind} behind` : ''}</> : 'Detached HEAD'}
    </div>}
  </div>;
}

function BranchRow({ branch, status }: { branch: BranchOption; status: GitStatus | null }) {
  const isCurrent = status?.branch === branch.name;
  const elsewhere = !isCurrent && branch.checkedOutAt !== null;
  return <li className={`px-3 py-1.5 flex items-center gap-2 ${isCurrent ? 'bg-[--accent-soft]/30' : 'hover:bg-[--surface-hover]'}`}>
    <span aria-hidden className={`inline-block w-1.5 h-1.5 rounded-full ${isCurrent ? 'bg-[--accent]' : elsewhere ? 'bg-amber-400' : 'bg-[--text-muted]/40'}`} />
    <span className={`font-mono truncate flex-1 ${isCurrent ? 'font-semibold text-[--text]' : 'text-[--text]'}`} title={branch.name}>{branch.name}</span>
    {isCurrent && <span className="text-[10px] uppercase tracking-wider text-[--accent-soft-text]">current</span>}
    {elsewhere && <span className="text-[10px] text-[--text-muted]" title={`Checked out at ${branch.checkedOutAt}`}>in worktree</span>}
  </li>;
}
