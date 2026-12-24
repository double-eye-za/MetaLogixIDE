import { useEffect, useRef, useState } from 'react';
import { api } from '@renderer/api';
import { Tooltip } from './Tooltip';

/**
 * Themed video viewer: loads the file's bytes once, wraps them in an object
 * URL, and lets the browser's native <video> element do playback. The IDE's
 * only extra chrome is the fullscreen toggle so it stays flush with the
 * image and PDF viewers — everything else (play, scrub, volume, speed) is
 * the OS's own controls.
 */
export function VideoViewer({ projectId, relPath, onFullscreenToggle, fullscreen }: {
  projectId: number;
  relPath: string;
  onFullscreenToggle: () => void;
  fullscreen: boolean;
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [mime, setMime] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let revoked = false;
    let localUrl: string | null = null;
    (async () => {
      setError(null);
      setBlobUrl(null);
      setMime('');
      try {
        const { bytes, mime: t } = await api.invoke('files:read-bytes', { projectId, relPath });
        if (revoked) return;
        const blob = new Blob([bytes as unknown as BlobPart], { type: t });
        localUrl = URL.createObjectURL(blob);
        setBlobUrl(localUrl);
        setMime(t);
      } catch (e) {
        setError(String(e).replace(/^Error:\s*/, ''));
      }
    })();
    return () => {
      revoked = true;
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [projectId, relPath]);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="h-full flex flex-col min-h-0 focus:outline-none"
      data-testid="video-viewer"
    >
      <div className="px-3 py-1.5 border-b border-[--border] text-[11px] text-[--text-muted] flex items-center gap-2 overflow-hidden">
        <span className="font-mono truncate">{relPath}</span>
        <div className="flex-1" />
        <Tooltip label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'} shortcut="⌘⇧Enter">
          <button
            onClick={onFullscreenToggle}
            className="text-[11px] px-2 py-0.5 rounded border border-[--border] hover:bg-[--panel-strong]"
            aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {fullscreen ? '⤡' : '⤢'}
          </button>
        </Tooltip>
      </div>
      <div className="flex-1 min-h-0 overflow-hidden relative flex items-center justify-center bg-black/80">
        {error && <div className="p-6 text-sm text-[--danger]">{error}</div>}
        {!error && !blobUrl && <div className="p-6 text-sm text-[--text-muted]">Loading…</div>}
        {blobUrl && (
          <video
            src={blobUrl}
            controls
            preload="metadata"
            className="max-w-full max-h-full"
            data-mime={mime || undefined}
          />
        )}
      </div>
    </div>
  );
}
