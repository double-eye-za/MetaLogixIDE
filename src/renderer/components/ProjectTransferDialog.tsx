import { useEffect, useState } from 'react';
import type { Project, Root } from '@shared/types';
import { ModalFrame } from './ModalFrame';
import { api } from '../api';

export type TransferMode = 'export' | 'import';
export type BundleMode = 'minimal' | 'state' | 'full';

export const BUNDLE_FILTERS = [
  { name: 'MetaIDE Project Bundle', extensions: ['metaide-project'] },
  { name: 'All Files', extensions: ['*'] },
];

interface Props {
  mode: TransferMode | null;
  roots: Root[];
  defaultProjectId: number | null;
  onClose: () => void;
  onImported: (p: Project) => void;
}

export function ProjectTransferDialog(props: Props) {
  if (props.mode === null) return null;
  return <TransferForm {...props} mode={props.mode} />;
}

function TransferForm({ mode, roots, defaultProjectId, onClose, onImported }: Props & { mode: TransferMode }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<number>(defaultProjectId ?? 0);
  useEffect(() => {
    let cancelled = false;
    void api.invoke('projects:list', undefined as never).then(({ projects }) => {
      if (cancelled) return;
      setProjects(projects);
      if (!projectId && projects[0]) setProjectId(projects[0].id);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [projectId]);
  const [bundleMode, setBundleMode] = useState<BundleMode>('state');
  const [rootId, setRootId] = useState<number>(roots[0]?.id ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function doExport() {
    setError(null);
    setStatus(null);
    const project = projects.find(p => p.id === projectId);
    if (!project) { setError('Pick a project.'); return; }
    setBusy(true);
    try {
      const { path } = await api.invoke('dialogs:save-file', {
        defaultPath: `${project.name}.metaide-project`,
        filters: BUNDLE_FILTERS,
      });
      if (!path) { setBusy(false); return; }
      const { bytes } = await api.invoke('projects:export-bundle', { id: project.id, filePath: path, mode: bundleMode });
      setStatus(`Exported ${formatBytes(bytes)} to ${path}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function doImport() {
    setError(null);
    setStatus(null);
    if (!rootId) { setError('Add a project root first.'); return; }
    setBusy(true);
    try {
      const { path } = await api.invoke('dialogs:open-file', { filters: BUNDLE_FILTERS });
      if (!path) { setBusy(false); return; }
      const result = await api.invoke('projects:import-bundle', { rootId, filePath: path });
      setStatus(buildImportStatus(result));
      onImported(result.project);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame testId="project-transfer-dialog" tier="modal" motion="fade" layerClassName="flex items-center justify-center" onDismiss={busy ? undefined : onClose}>
      <div className="modal-panel modal-sheet w-[520px] max-w-[92vw]" onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose(); } }}>
        <div className="px-5 py-4 border-b border-[--border] flex items-center justify-between">
          <div className="font-semibold">{mode === 'export' ? 'Export project' : 'Import project'}</div>
          <button data-testid="transfer-close" onClick={onClose} disabled={busy} className="text-[--modal-text-muted] hover:text-[--text] w-7 h-7 flex items-center justify-center rounded hover:bg-[--panel] disabled:opacity-50">×</button>
        </div>

        <div className="p-5 space-y-4">
          {mode === 'export' ? (
            <>
              <label className="block text-sm">
                <div className="mb-1 text-[--modal-text-muted]">Project</div>
                <select data-testid="transfer-project" value={projectId} onChange={e => setProjectId(Number(e.target.value))} className="w-full bg-[--panel] border border-[--border] rounded px-2 py-1">
                  {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <fieldset className="text-sm space-y-1">
                <legend className="mb-1 text-[--modal-text-muted]">Include</legend>
                <ModeRadio value="minimal" current={bundleMode} onChange={setBundleMode} label="Registration + config only (handoff to teammate)" />
                <ModeRadio value="state" current={bundleMode} onChange={setBundleMode} label="+ chat history, activity, agent memory (move to your other machine)" />
                <ModeRadio value="full" current={bundleMode} onChange={setBundleMode} label="+ uncommitted git changes (mid-work transfer)" />
              </fieldset>
            </>
          ) : (
            <label className="block text-sm">
              <div className="mb-1 text-[--modal-text-muted]">Place under root</div>
              <select data-testid="transfer-root" value={rootId} onChange={e => setRootId(Number(e.target.value))} className="w-full bg-[--panel] border border-[--border] rounded px-2 py-1">
                {roots.map(r => <option key={r.id} value={r.id}>{r.path}</option>)}
              </select>
            </label>
          )}

          {error && <div data-testid="transfer-error" className="text-sm text-[--danger]">{error}</div>}
          {status && <div data-testid="transfer-status" className="text-sm text-[--modal-text-muted]">{status}</div>}
        </div>

        <div className="px-5 py-3 border-t border-[--border] flex justify-end gap-2">
          <button onClick={onClose} disabled={busy} className="px-3 py-1.5 rounded border border-[--border]">Close</button>
          {mode === 'export' ? (
            <button data-testid="transfer-export" onClick={doExport} disabled={busy || !projectId} className="px-3 py-1.5 rounded bg-[--accent] text-[--accent-fg] disabled:opacity-50">
              {busy ? 'Working…' : 'Choose file…'}
            </button>
          ) : (
            <button data-testid="transfer-import" onClick={doImport} disabled={busy || !rootId} className="px-3 py-1.5 rounded bg-[--accent] text-[--accent-fg] disabled:opacity-50">
              {busy ? 'Working…' : 'Pick bundle…'}
            </button>
          )}
        </div>
      </div>
    </ModalFrame>
  );
}

function ModeRadio({ value, current, onChange, label }: { value: BundleMode; current: BundleMode; onChange: (v: BundleMode) => void; label: string }) {
  return (
    <label className="flex items-start gap-2 cursor-pointer">
      <input type="radio" name="bundle-mode" value={value} checked={current === value} onChange={() => onChange(value)} className="mt-1" />
      <span>{label}</span>
    </label>
  );
}

export function buildImportStatus(result: {
  project: Project; action: 'clone' | 'reuse' | 'mkdir';
  writtenFiles: string[]; skippedFiles: { relPath: string }[];
  cloned: boolean; patchApplied: boolean; patchSkipped: boolean;
}): string {
  const parts: string[] = [`Imported "${result.project.name}"`];
  if (result.cloned) parts.push('cloned from git');
  else if (result.action === 'reuse') parts.push('reused existing folder');
  else parts.push('created folder');
  if (result.writtenFiles.length > 0) parts.push(`${result.writtenFiles.length} .metaide file${result.writtenFiles.length === 1 ? '' : 's'} restored`);
  if (result.skippedFiles.length > 0) parts.push(`${result.skippedFiles.length} skipped`);
  if (result.patchApplied) parts.push('uncommitted patch applied');
  else if (result.patchSkipped) parts.push('patch not applied');
  return parts.join(' · ');
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
