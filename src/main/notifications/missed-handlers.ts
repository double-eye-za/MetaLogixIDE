/**
 * IPC handlers for the "While you were away" inbox. Shell keys are validated like the viewed-shells
 * report; the overlay icon must be a small PNG data URL because it is handed to the OS unchanged.
 */
import { nativeImage } from 'electron';
import type { Handler } from '@main/ipc/register';
import type { ShellKey } from '@main/claude-hooks/session-registry';

type MissedChannel =
  'missed-notices:list' | 'missed-notices:dismiss' | 'missed-notices:clear-all' | 'missed-notices:open' | 'missed-notices:overlay-icon';

const PNG_PREFIX = 'data:image/png;base64,';
const MAX_ICON_CHARS = 64 * 1024;

function shellKey(req: unknown): ShellKey {
  const { projectId, shellIndex } = (req ?? {}) as Record<string, unknown>;
  if (!Number.isInteger(projectId) || (projectId as number) < 1 || !Number.isInteger(shellIndex) || (shellIndex as number) < 0) {
    throw new Error('invalid shell: expected { projectId >= 1, shellIndex >= 0 } integers');
  }
  return { projectId: projectId as number, shellIndex: shellIndex as number };
}

/** IPC handlers for the missed-notices inbox. */
export const missedNoticesHandlers: { [C in MissedChannel]: Handler<C> } = {
  'missed-notices:list': async (s) => ({ notices: s.missedNotices?.list() ?? [] }),
  'missed-notices:dismiss': async (s, req) => {
    s.missedNotices?.dismiss(shellKey(req));
    return { ok: true } as const;
  },
  'missed-notices:clear-all': async (s) => {
    s.missedNotices?.clearAll();
    return { ok: true } as const;
  },
  'missed-notices:open': async (s, req) => {
    const shell = shellKey(req);
    s.openShell?.(shell);
    s.missedNotices?.dismiss(shell);
    return { ok: true } as const;
  },
  'missed-notices:overlay-icon': async (s, req) => {
    const { count, dataUrl } = (req ?? {}) as { count?: unknown; dataUrl?: unknown };
    if (!Number.isInteger(count) || typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_PREFIX) || dataUrl.length > MAX_ICON_CHARS) {
      throw new Error('invalid overlay icon');
    }
    s.taskbarSignals?.setOverlay(count as number, nativeImage.createFromDataURL(dataUrl));
    return { ok: true } as const;
  },
};
