import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '@renderer/api';
import { toast } from '@renderer/hooks/useToasts';
import { relativeAge } from '@renderer/relative-age';
import { TOAST_Z } from '@renderer/modal-glass';
import { drawBadgeDataUrl, badgeText } from '@renderer/taskbar-badge';
import { setMissedPanelOpen, useMissedNotices, useMissedPanelOpen, useProjectUnseen, useShellUnseen } from '@renderer/missed-notices-store';
import type { MissedNotice } from '@shared/missed-notices';
import { ICON_SIZE, ICON_STROKE } from './icon-size';
import { XIcon } from './shell-icons';
import { Tooltip } from './Tooltip';

export const MISSED_TEST_IDS = {
  bell: 'missed-bell',
  badge: 'missed-bell-count',
  panel: 'missed-panel',
  row: 'missed-row',
  clearAll: 'missed-clear-all',
  dismiss: 'missed-dismiss',
} as const;

/** "Project · Tab label" for a row; just the project when the shell is no longer a tab. */
export function rowPlace(n: Pick<MissedNotice, 'projectName' | 'tabLabel'>): string {
  return n.tabLabel ? `${n.projectName} · ${n.tabLabel}` : n.projectName;
}

function BellIcon() {
  return (
    <svg width={ICON_SIZE.md} height={ICON_SIZE.md} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={ICON_STROKE.outline} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 0 1-3.4 0" />
    </svg>
  );
}

/** Status bar bell with a count of unseen notices; renders nothing while the inbox is empty. */
export function MissedBell(): React.JSX.Element | null {
  const notices = useMissedNotices();
  const open = useMissedPanelOpen();
  if (notices.length === 0) return null;
  const label = `${notices.length} missed notification${notices.length === 1 ? '' : 's'}`;
  return (
    <button
      type="button"
      onClick={() => setMissedPanelOpen(!open)}
      aria-label={label}
      aria-expanded={open}
      title={label}
      data-testid={MISSED_TEST_IDS.bell}
      data-count={notices.length}
      className="no-drag relative flex w-7 h-7 items-center justify-center rounded text-[--hue-yellow] hover:text-[--text] hover:bg-[--panel-strong]"
    >
      <BellIcon />
      <span
        data-testid={MISSED_TEST_IDS.badge}
        className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-[--accent] text-[9px] leading-[14px] text-center font-semibold text-[--accent-contrast,white]"
      >
        {badgeText(notices.length)}
      </span>
    </button>
  );
}

function KindIcon({ kind }: { kind: MissedNotice['kind'] }) {
  if (kind === 'finished') {
    return (
      <svg width={ICON_SIZE.md} height={ICON_SIZE.md} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={ICON_STROKE.outline} strokeLinecap="round" strokeLinejoin="round" className="text-emerald-400" aria-label="Finished" role="img">
        <path d="M20 6L9 17l-5-5" />
      </svg>
    );
  }
  return (
    <svg width={ICON_SIZE.md} height={ICON_SIZE.md} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={ICON_STROKE.outline} strokeLinecap="round" strokeLinejoin="round" className="text-amber-400" aria-label="Needs input" role="img">
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="8" x2="12" y2="12" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  );
}

/** Re-renders on an interval so "14 min ago" keeps up while the panel stays open. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

async function openNotice(n: MissedNotice): Promise<void> {
  setMissedPanelOpen(false);
  try {
    await api.invoke('missed-notices:open', { projectId: n.projectId, shellIndex: n.shellIndex });
  } catch (e) {
    toast('Could not open shell', { kind: 'error', detail: String(e).replace(/^Error:\s*/, '') });
  }
}

/** The "While you were away" popover, anchored above the status bar. */
export function MissedNoticesPanel(): React.JSX.Element | null {
  const notices = useMissedNotices();
  const open = useMissedPanelOpen();
  const now = useNow(30_000);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setMissedPanelOpen(false); }
    function onDown(e: MouseEvent) {
      const t = e.target as Element | null;
      if (t && !t.closest(`[data-testid="${MISSED_TEST_IDS.panel}"], [data-testid="${MISSED_TEST_IDS.bell}"]`)) setMissedPanelOpen(false);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  if (!open || notices.length === 0) return null;
  return createPortal(
    <div
      role="dialog"
      aria-label="While you were away"
      data-testid={MISSED_TEST_IDS.panel}
      data-overlay
      className="fixed top-12 right-4 w-[400px] max-h-[420px] flex flex-col rounded-md border border-[--border] bg-[--panel-strong] shadow-xl backdrop-blur-md text-xs overflow-hidden"
      style={{ zIndex: TOAST_Z }}
    >
      <div className="px-3 py-2 border-b border-[--border] flex items-center gap-2">
        <span className="font-semibold text-[--text]">While you were away · {notices.length}</span>
        <button
          type="button"
          onClick={() => { void api.invoke('missed-notices:clear-all', undefined); }}
          data-testid={MISSED_TEST_IDS.clearAll}
          className="ml-auto px-2 py-0.5 rounded border border-[--border] text-[--text-muted] hover:text-[--text] hover:bg-[--surface-hover]"
        >
          Clear all
        </button>
      </div>
      <ul className="overflow-y-auto divide-y divide-[--border]">
        {notices.map((n) => (
          <li
            key={`${n.projectId}:${n.shellIndex}`}
            data-testid={MISSED_TEST_IDS.row}
            data-kind={n.kind}
            data-project={n.projectName}
            className="group flex items-start gap-2 px-3 py-2 hover:bg-[--surface-hover]"
          >
            <button
              type="button"
              onClick={() => { void openNotice(n); }}
              className="flex flex-1 min-w-0 items-start gap-2 text-left"
              aria-label={`${rowPlace(n)}: ${n.headline}. Open shell`}
            >
              <span className="mt-0.5 shrink-0"><KindIcon kind={n.kind} /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="truncate text-[--text] font-medium">{rowPlace(n)}</span>
                  <span className="ml-auto shrink-0 text-[10px] text-[--text-muted]">{relativeAge(n.at, now)}</span>
                </span>
                <span className="block truncate text-[--text]">{n.headline}</span>
                <span className="block truncate text-[--text-muted]">{n.body}</span>
              </span>
            </button>
            <Tooltip label="Dismiss" wrapClassName="shrink-0">
              <button
                type="button"
                onClick={() => { void api.invoke('missed-notices:dismiss', { projectId: n.projectId, shellIndex: n.shellIndex }); }}
                data-testid={MISSED_TEST_IDS.dismiss}
                aria-label={`Dismiss ${rowPlace(n)}`}
                className="w-5 h-5 flex items-center justify-center rounded text-[--text-muted] hover:text-[--text]"
              >
                <XIcon size={ICON_SIZE.sm} />
              </button>
            </Tooltip>
          </li>
        ))}
      </ul>
    </div>,
    document.body,
  );
}

/**
 * Mounted once in the main window: draws the panel and keeps the Windows taskbar overlay in step with
 * the count (the renderer draws the image because the main process has no canvas).
 */
export function MissedNoticesHost(): React.JSX.Element {
  const notices = useMissedNotices();
  const count = notices.length;
  useEffect(() => {
    if (window.api?.platform !== 'win32' || count === 0) return;
    const dataUrl = drawBadgeDataUrl(count);
    if (dataUrl) void api.invoke('missed-notices:overlay-icon', { count, dataUrl }).catch(() => {});
  }, [count]);
  return <MissedNoticesPanel />;
}

/** A small accent ring beside a tab label while that shell (or, with no shell index, that project) has a notice the user has not seen. */
export function UnseenPip({ projectId, shellIndex }: { projectId: number; shellIndex?: number }): React.JSX.Element | null {
  const shellUnseen = useShellUnseen(projectId, shellIndex ?? -1);
  const projectUnseen = useProjectUnseen(projectId);
  if (!(shellIndex === undefined ? projectUnseen : shellUnseen)) return null;
  return (
    <span
      data-testid="unseen-pip"
      title="Something happened here while you were elsewhere"
      aria-label="Unseen notice"
      className="inline-block w-2 h-2 shrink-0 rounded-full border-2 border-[--accent] bg-transparent"
    />
  );
}
