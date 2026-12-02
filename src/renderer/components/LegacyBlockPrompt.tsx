/**
 * Prompt offering to remove the old `# metaide-chat-bus@vN` block from a project's CLAUDE.md or
 * AGENTS.md. It listens for `agent-bus:legacy-offer`, shows one offer at a time naming the project and
 * file, and lets the user choose **Remove** (`agent-bus:legacy-remove`) or **Keep**
 * (`agent-bus:legacy-decline`, never asked again for that project). A block that was edited by hand
 * gets a "remove it by hand" message instead of a Remove button. "Not now" closes the offer for this
 * session only and tells the main process nothing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@renderer/api';
import { toast } from '@renderer/hooks/useToasts';
import type { IpcEvents } from '@shared/ipc-contract';
import { XIcon } from './shell-icons';
import { ICON_SIZE } from './icon-size';

type Offer = IpcEvents['agent-bus:legacy-offer'];

const keyOf = (o: Pick<Offer, 'projectId' | 'file'>): string => `${o.projectId}:${o.file}`;

/** Queue of pending offers, minus anything dismissed in this renderer session; a repeat leaves with its twin. */
function useLegacyOffers() {
  const [queue, setQueue] = useState<Offer[]>([]);
  const dismissed = useRef(new Set<string>());

  useEffect(() => api.on('agent-bus:legacy-offer', (offer) => {
    if (dismissed.current.has(keyOf(offer))) return;
    setQueue((q) => [...q, offer]);
  }), []);

  const drop = useCallback((match: (o: Offer) => boolean) => {
    setQueue((q) => {
      for (const o of q) if (match(o)) dismissed.current.add(keyOf(o));
      return q.filter((o) => !match(o));
    });
  }, []);

  return { current: queue[0] ?? null, drop };
}

function useProjectName(projectId: number | null): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    setName(null);
    if (projectId === null) return undefined;
    let cancelled = false;
    api.invoke('projects:list', undefined as never)
      .then(({ projects }) => { if (!cancelled) setName(projects.find((p) => p.id === projectId)?.name ?? null); })
      .catch(() => { /* the prompt still names the file without the project */ });
    return () => { cancelled = true; };
  }, [projectId]);
  return name;
}

const BUTTON = 'text-[11px] px-2 py-1 rounded-md border disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[--accent]';

/** Props of the presentational banner: what to name, which message to show, and the three choices. */
export interface LegacyBlockBannerProps {
  file: Offer['file'];
  projectName: string | null;
  byHand: boolean;
  busy: boolean;
  error: string | null;
  onRemove(): void;
  onKeep(): void;
  onDismiss(): void;
}

/** The offer as shown: names the project and file, explains the block, and offers Remove (unless edited), Keep and Not now. */
export function LegacyBlockBanner({ file, projectName, byHand, busy, error, onRemove, onKeep, onDismiss }: LegacyBlockBannerProps): React.JSX.Element {
  return (
    <section
      aria-label="Old metaIDE chat block"
      data-testid="legacy-block-prompt"
      className="mx-3 mt-2 flex items-start gap-3 rounded-md border border-[--border] bg-[--accent-soft] px-3 py-2 text-[12px] text-[--text]"
    >
      <div className="flex-1 min-w-0" role="status">
        <div className="font-medium">
          {projectName ? <><span className="font-mono">{projectName}</span>: </> : null}
          <span className="font-mono">{file}</span> still has the old metaIDE chat block.
        </div>
        <div className="text-[--text-muted] mt-0.5">
          {byHand
            ? <>The block in <span className="font-mono">{file}</span> was changed, so metaIDE left it alone. Remove it by hand if you no longer want it.</>
            : 'Agents now get the chat tools directly, so this block is no longer needed. Remove only deletes that block; the rest of the file stays as it is.'}
        </div>
        {error && <div role="alert" className="mt-1 text-[11px] text-[--hue-orange-soft-text]">{error}</div>}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {!byHand && (
          <button type="button" onClick={onRemove} disabled={busy}
            className={`${BUTTON} border-[color:var(--accent)]/40 text-[color:var(--accent)] hover:bg-[--accent-soft]`}>
            Remove
          </button>
        )}
        <button type="button" onClick={onKeep} disabled={busy} title="Keep the block and stop asking for this project"
          className={`${BUTTON} border-[--border] text-[--text] hover:bg-[--surface-hover]`}>
          Keep
        </button>
        <button type="button" onClick={onDismiss} aria-label="Not now" title="Not now"
          className="p-1 rounded hover:bg-[--surface-hover] text-[--text-muted] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[--accent]">
          <XIcon size={ICON_SIZE.sm} />
        </button>
      </div>
    </section>
  );
}

/** Mount once near the top of the workspace; renders nothing while there is no offer. */
export function LegacyBlockPrompt(): React.JSX.Element | null {
  const { current, drop } = useLegacyOffers();
  const projectName = useProjectName(current?.projectId ?? null);
  const [editedKey, setEditedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setError(null); }, [current]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await action(); } catch { setError('metaIDE could not do that. Try again, or edit the file by hand.'); } finally { setBusy(false); }
  }, []);

  if (!current) return null;
  const key = keyOf(current);

  const remove = () => run(async () => {
    const res = await api.invoke('agent-bus:legacy-remove', { projectId: current.projectId, file: current.file });
    if (!res.removed && res.reason === 'edited') { setEditedKey(key); return; }
    if (res.removed) toast(`Removed the old metaIDE block from ${current.file}`, { kind: 'success', timeoutMs: 2500 });
    drop((o) => keyOf(o) === key);
  });

  const keep = () => run(async () => {
    await api.invoke('agent-bus:legacy-decline', { projectId: current.projectId });
    drop((o) => o.projectId === current.projectId);
  });

  return (
    <LegacyBlockBanner
      file={current.file}
      projectName={projectName}
      byHand={!current.removable || editedKey === key}
      busy={busy}
      error={error}
      onRemove={() => void remove()}
      onKeep={() => void keep()}
      onDismiss={() => drop((o) => keyOf(o) === key)}
    />
  );
}
