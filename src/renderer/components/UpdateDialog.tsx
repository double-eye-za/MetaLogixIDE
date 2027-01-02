import { useEffect, useRef, useState } from 'react';
import { UPDATE_COPY, UPDATE_TESTIDS, type UpdateState } from '@shared/updates-contract';
import { api } from '@renderer/api';
import { useDialogFocus } from '@renderer/hooks/useDialogFocus';
import { ModalFrame } from './ModalFrame';

const BUTTON = 'pressable px-3 py-1.5 rounded-md text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent]';
const QUIET = `${BUTTON} border border-[--border] text-[--text] hover:bg-[--panel]`;
const STRONG = `${BUTTON} bg-[color:var(--accent)] text-[--accent-text]`;
const TITLE_ID = 'updates-title';

/** Everything about new versions in one place. Mount it to open. It looks for a version right away, since that is why people open it. */
export function UpdateDialog({ state, onClose }: { readonly state: UpdateState; readonly onClose: () => void }): React.JSX.Element {
  const panel = useRef<HTMLDivElement>(null);
  const trapTab = useDialogFocus(panel);
  const [live, setLive] = useState(0);
  const [automatic, setAutomatic] = useState<boolean | null>(null);
  const { phase, next, installs } = state;

  useEffect(() => {
    void api.invoke('updates:check', undefined).catch(() => undefined);
    void api.invoke('settings:get', { key: 'updates_check_automatically' }).then(({ value }) => setAutomatic(value !== false)).catch(() => undefined);
  }, []);

  async function restart(confirmed: boolean): Promise<void> {
    const result = await api.invoke('updates:install', { confirmed });
    setLive(result.ok ? 0 : result.liveShells);
  }
  function choose(value: boolean): void {
    setAutomatic(value);
    void api.invoke('settings:set', { key: 'updates_check_automatically', value });
  }
  const openPage = (): void => { void api.invoke('updates:open-page', undefined); };
  const retry = phase === 'failed' && next ? 'updates:download' : 'updates:check';

  return (
    <ModalFrame testId={UPDATE_TESTIDS.dialog} tier="modal" motion="none" layerClassName="flex items-center justify-center" onDismiss={onClose}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={TITLE_ID} tabIndex={-1} data-updates-open
        onKeyDown={(event) => { trapTab(event); if (event.key === 'Escape') onClose(); }}
        className="modal-sheet w-[420px] max-w-[92vw] space-y-4 p-5 outline-none">
        <h2 id={TITLE_ID} className="font-semibold">{UPDATE_COPY.title}</h2>
        <div className="space-y-2 text-sm">
          <p role="status">{UPDATE_COPY.state(state)}</p>
          {phase === 'downloading' && <div aria-hidden="true" className="h-1 overflow-hidden rounded bg-[--panel-strong]"><div className="h-full bg-[color:var(--accent)]" style={{ width: `${state.percent}%` }} /></div>}
          {phase === 'available' && !installs && <p className="text-[--modal-text-muted]">{UPDATE_COPY.byHand}</p>}
          {live > 0 && <p role="alert" className="text-[--danger]">{UPDATE_COPY.warning(live)}</p>}
        </div>
        {phase !== 'off' && automatic !== null && (
          <label className="flex items-center gap-2 text-sm text-[--modal-text-muted]">
            <input type="checkbox" checked={automatic} onChange={(event) => choose(event.target.checked)} />
            {UPDATE_COPY.automatic}
          </label>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {next && installs && <button type="button" className={QUIET} onClick={openPage}>{UPDATE_COPY.news}</button>}
          <button type="button" className={QUIET} onClick={onClose}>{UPDATE_COPY.close}</button>
          {(phase === 'idle' || phase === 'latest' || phase === 'failed') && <button type="button" className={STRONG} onClick={() => void api.invoke(retry, undefined)}>{retry === 'updates:check' ? UPDATE_COPY.check : UPDATE_COPY.download}</button>}
          {phase === 'available' && (installs
            ? <button type="button" className={STRONG} onClick={() => void api.invoke('updates:download', undefined)}>{UPDATE_COPY.download}</button>
            : <button type="button" className={STRONG} onClick={openPage}>{UPDATE_COPY.page}</button>)}
          {phase === 'ready' && <button type="button" className={STRONG} onClick={() => void restart(live > 0)}>{live > 0 ? UPDATE_COPY.restartAnyway : UPDATE_COPY.restart}</button>}
        </div>
      </div>
    </ModalFrame>
  );
}
