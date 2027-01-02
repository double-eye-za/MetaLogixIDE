/** What main and renderer agree on about new versions of the IDE. */

/** `off` is a build that was started from the source. It has no version of its own to replace. */
export type UpdatePhase = 'off' | 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'failed';

export interface UpdateState {
  readonly phase: UpdatePhase;
  /** The version that runs now. */
  readonly current: string;
  /** The newer one, from `available` on. */
  readonly next: string | null;
  /** How much of it is here, 0 to 100, while it is downloading. */
  readonly percent: number;
  /** False where the IDE can't replace itself: on macOS without a signature, as a portable program and as a system package. */
  readonly installs: boolean;
}

/** `liveShells` is set when a restart would end shells and nobody has agreed to that yet. */
export type UpdateInstallResult = { readonly ok: true } | { readonly ok: false; readonly liveShells: number };

export const RELEASES_URL = 'https://github.com/double-eye-za/MetaLogixIDE/releases';

const shells = (count: number): string => (count === 1 ? '1 shell is running' : `${count} shells are running`);

export const UPDATE_COPY = {
  title: 'Updates',
  command: 'Check for updates…',
  state: (state: UpdateState): string => {
    switch (state.phase) {
      case 'off': return 'This IDE runs from its source. Update it with Git.';
      case 'idle': return `You have version ${state.current}.`;
      case 'checking': return 'Looking for a newer version…';
      case 'latest': return `You have the latest version, ${state.current}.`;
      case 'available': return `Version ${state.next} is available. You have ${state.current}.`;
      case 'downloading': return `Downloading version ${state.next}: ${state.percent} %`;
      case 'ready': return `Version ${state.next} is here. It is installed when you quit the IDE.`;
      case 'failed': return state.next ? `Version ${state.next} could not be downloaded. Check your connection and try again.` : 'Could not look for a newer version. Check your connection and try again.';
    }
  },
  byHand: 'This copy of the IDE can’t replace itself. Download the new version and install it over this one.',
  check: 'Check for updates',
  download: 'Download',
  page: 'Open download page',
  news: 'What’s new',
  restart: 'Restart and install now',
  restartAnyway: 'Restart anyway',
  warning: (count: number): string => `${shells(count)}. A restart ends ${count === 1 ? 'it' : 'them'}, with everything inside.`,
  automatic: 'Look for updates by itself',
  close: 'Close',
  chip: (state: UpdateState): string | null => {
    if (state.phase === 'available') return `Update ${state.next}`;
    if (state.phase === 'downloading') return `${state.percent} %`;
    return state.phase === 'ready' ? `${state.next} on quit` : null;
  },
  found: (version: string): string => `MetaLogix IDE ${version} is available`,
  foundDetail: 'Click the version at the bottom right to get it.',
} as const;

export const UPDATE_TESTIDS = { version: 'statusbar-version', chip: 'statusbar-update', dialog: 'updates-dialog' } as const;
