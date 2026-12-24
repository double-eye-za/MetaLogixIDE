import { useEffect, useState } from 'react';
import type { Project } from '@shared/types';
import type { FleetEntry } from '@shared/p2p-contract';
import { ModalFrame } from './ModalFrame';
import { api } from '../api';
import { useFleet } from '../p2p/useFleet';
import { useRemoteRoots } from '../p2p/useRemoteRoots';

export type BundleMode = 'minimal' | 'state' | 'full';

interface Props {
  open: boolean;
  defaultProjectId: number | null;
  onClose: () => void;
  onSent: (summary: SentSummary) => void;
}

export interface SentSummary {
  readonly deviceName: string;
  readonly projectName: string;
  readonly bytes: number;
  readonly action: 'clone' | 'reuse' | 'mkdir';
  readonly cloned: boolean;
  readonly patchApplied: boolean;
  readonly patchSkipped: boolean;
}

export function ProjectTransferDialog(props: Props) {
  if (!props.open) return null;
  return <SendForm {...props} />;
}

function SendForm({ defaultProjectId, onClose, onSent }: Props) {
  const { machines, loading: fleetLoading } = useFleet();
  const onlinePeers = machines.filter((m) => m.online && !m.self);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<number>(defaultProjectId ?? 0);
  const [deviceId, setDeviceId] = useState<string>('');
  const [bundleMode, setBundleMode] = useState<BundleMode>('state');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.invoke('projects:list', undefined as never).then(({ projects }) => {
      if (cancelled) return;
      setProjects(projects);
      if (!projectId && projects[0]) setProjectId(projects[0].id);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [projectId]);

  useEffect(() => {
    if (!deviceId && onlinePeers[0]) setDeviceId(onlinePeers[0].deviceId);
  }, [deviceId, onlinePeers]);

  const selectedPeer = onlinePeers.find((p) => p.deviceId === deviceId) ?? null;

  async function doSend(rootId: number) {
    setError(null);
    setStatus(null);
    const project = projects.find((p) => p.id === projectId);
    const peer = selectedPeer;
    if (!project || !peer || !rootId) { setError('Pick a project, a peer, and a root.'); return; }
    setBusy(true);
    try {
      const result = await api.invoke('projects:send-to-peer', {
        projectId: project.id,
        deviceId: peer.deviceId,
        rootId,
        mode: bundleMode,
      });
      const summary: SentSummary = {
        deviceName: peer.name,
        projectName: result.project.name,
        bytes: result.bytes,
        action: result.action,
        cloned: result.cloned,
        patchApplied: result.patchApplied,
        patchSkipped: result.patchSkipped,
      };
      setStatus(buildSendStatus(summary));
      onSent(summary);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame testId="project-transfer-dialog" tier="modal" motion="fade" layerClassName="flex items-center justify-center" onDismiss={busy ? undefined : onClose}>
      <div className="modal-panel modal-sheet w-[560px] max-w-[92vw]" onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose(); } }}>
        <div className="px-5 py-4 border-b border-[--border] flex items-center justify-between">
          <div className="font-semibold">Send project to peer</div>
          <button data-testid="transfer-close" onClick={onClose} disabled={busy} className="text-[--modal-text-muted] hover:text-[--text] w-7 h-7 flex items-center justify-center rounded hover:bg-[--panel] disabled:opacity-50">×</button>
        </div>

        <div className="p-5 space-y-4">
          <label className="block text-sm">
            <div className="mb-1 text-[--modal-text-muted]">Project</div>
            <select data-testid="transfer-project" value={projectId} onChange={(e) => setProjectId(Number(e.target.value))} className="w-full bg-[--panel] border border-[--border] rounded px-2 py-1">
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>

          <label className="block text-sm">
            <div className="mb-1 text-[--modal-text-muted]">Send to</div>
            {fleetLoading ? (
              <div className="text-[--modal-text-muted]">Looking for peers…</div>
            ) : onlinePeers.length === 0 ? (
              <div data-testid="transfer-no-peers" className="text-[--modal-text-muted]">No paired machines online. Pair one from Settings, then try again.</div>
            ) : (
              <select data-testid="transfer-peer" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} className="w-full bg-[--panel] border border-[--border] rounded px-2 py-1">
                {onlinePeers.map((p) => <option key={p.deviceId} value={p.deviceId}>{p.name}</option>)}
              </select>
            )}
          </label>

          <fieldset className="text-sm space-y-1">
            <legend className="mb-1 text-[--modal-text-muted]">Include</legend>
            <ModeRadio value="minimal" current={bundleMode} onChange={setBundleMode} label="Registration + config only (handoff to teammate)" />
            <ModeRadio value="state" current={bundleMode} onChange={setBundleMode} label="+ chat history, activity, agent memory (move to your other machine)" />
            <ModeRadio value="full" current={bundleMode} onChange={setBundleMode} label="+ uncommitted git changes (mid-work transfer)" />
          </fieldset>

          {selectedPeer && <RootPicker peer={selectedPeer} onSend={doSend} busy={busy} />}

          {error && <div data-testid="transfer-error" className="text-sm text-[--danger]">{error}</div>}
          {status && <div data-testid="transfer-status" className="text-sm text-[--modal-text-muted]">{status}</div>}
        </div>

        <div className="px-5 py-3 border-t border-[--border] flex justify-end gap-2">
          <button onClick={onClose} disabled={busy} className="px-3 py-1.5 rounded border border-[--border]">Close</button>
        </div>
      </div>
    </ModalFrame>
  );
}

function RootPicker({ peer, onSend, busy }: { peer: FleetEntry; onSend: (rootId: number) => void; busy: boolean }) {
  const { roots, loading, error } = useRemoteRoots(peer.deviceId);
  const [rootId, setRootId] = useState<number>(0);
  useEffect(() => {
    if (!rootId && roots[0]) setRootId(roots[0].id);
  }, [rootId, roots]);
  if (loading) return <div className="text-sm text-[--modal-text-muted]">Fetching {peer.name}&apos;s roots…</div>;
  if (error) return <div className="text-sm text-[--danger]">Could not list peer roots: {error}</div>;
  if (roots.length === 0) return <div data-testid="transfer-no-roots" className="text-sm text-[--modal-text-muted]">{peer.name} has no project roots configured. Add one there first.</div>;
  return (
    <>
      <label className="block text-sm">
        <div className="mb-1 text-[--modal-text-muted]">Place under root on {peer.name}</div>
        <select data-testid="transfer-root" value={rootId} onChange={(e) => setRootId(Number(e.target.value))} className="w-full bg-[--panel] border border-[--border] rounded px-2 py-1">
          {roots.map((r) => <option key={r.id} value={r.id}>{r.path}</option>)}
        </select>
      </label>
      <div className="flex justify-end">
        <button
          data-testid="transfer-send"
          onClick={() => onSend(rootId)}
          disabled={busy || !rootId}
          className="px-3 py-1.5 rounded bg-[--accent] text-[--accent-fg] disabled:opacity-50"
        >
          {busy ? 'Sending…' : `Send to ${peer.name}`}
        </button>
      </div>
    </>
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

export function buildSendStatus(s: SentSummary): string {
  const parts: string[] = [`Sent "${s.projectName}" to ${s.deviceName}`];
  parts.push(formatBytes(s.bytes));
  if (s.cloned) parts.push('cloned from git');
  else if (s.action === 'reuse') parts.push('reused existing folder');
  else parts.push('created folder');
  if (s.patchApplied) parts.push('uncommitted patch applied');
  else if (s.patchSkipped) parts.push('patch not applied');
  return parts.join(' · ');
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
