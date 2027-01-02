/** Looks for a newer version, fetches it when somebody asks and installs it. Knows nothing of Electron, so that every step can be tested. */
import type { UpdateInstallResult, UpdateState } from '@shared/updates-contract';

/** The part of electron-updater this needs. */
export interface UpdateSource {
  /** The version on offer if it is newer than this one, otherwise null. */
  check(): Promise<string | null>;
  download(onPercent: (percent: number) => void): Promise<void>;
  /** Ends the IDE, installs and starts again. */
  restart(): void;
}

export interface UpdateServiceDeps {
  readonly current: string;
  /** Null when the IDE runs from its source. */
  readonly source: UpdateSource | null;
  readonly installs: boolean;
  /** Whether the person wants the IDE to look by itself. Asked each time. */
  automatic(): boolean;
  liveShells(): number;
  publish(state: UpdateState): void;
  log(message: string, error: unknown): void;
}

export interface UpdateService {
  get(): UpdateState;
  check(): Promise<UpdateState>;
  /** A look nobody asked for. Its failures stay quiet: most of the time it is only the missing network. */
  checkQuietly(): Promise<void>;
  download(): Promise<UpdateState>;
  install(confirmed: boolean): UpdateInstallResult;
}

export function createUpdateService(deps: UpdateServiceDeps): UpdateService {
  const { source } = deps;
  let state: UpdateState = { phase: source ? 'idle' : 'off', current: deps.current, next: null, percent: 0, installs: deps.installs };
  let looking: Promise<UpdateState> | null = null;

  function set(change: Partial<UpdateState>): UpdateState {
    state = { ...state, ...change };
    deps.publish(state);
    return state;
  }

  /** A download that runs or is done is further than any look could get. */
  const settled = (): boolean => !source || state.phase === 'downloading' || state.phase === 'ready';

  async function look(quiet: boolean): Promise<UpdateState> {
    if (!source || settled()) return state;
    const before = state;
    if (!quiet) set({ phase: 'checking' });
    try {
      const next = await source.check();
      // Somebody may have started the download of the version found before.
      if (settled()) return state;
      return set(next ? { phase: 'available', next } : { phase: 'latest', next: null });
    } catch (error) {
      deps.log('could not look for a newer version', error);
      if (settled()) return state;
      return quiet ? set(before) : set({ phase: 'failed', next: null });
    }
  }

  function check(quiet = false): Promise<UpdateState> {
    looking ??= look(quiet).finally(() => { looking = null; });
    return looking;
  }

  return {
    get: () => state,
    check: () => check(),
    async checkQuietly() { if (deps.automatic()) await check(true); },
    async download() {
      if (!source || !deps.installs || !state.next || settled()) return state;
      set({ phase: 'downloading', percent: 0 });
      try {
        await source.download((percent) => {
          const whole = Math.min(100, Math.max(0, Math.floor(percent)));
          if (state.phase === 'downloading' && whole !== state.percent) set({ percent: whole });
        });
        return set({ phase: 'ready', percent: 100 });
      } catch (error) {
        deps.log('could not download the new version', error);
        return set({ phase: 'failed', percent: 0 });
      }
    },
    install(confirmed) {
      const liveShells = deps.liveShells();
      if (!source || state.phase !== 'ready' || (liveShells > 0 && !confirmed)) return { ok: false, liveShells };
      source.restart();
      return { ok: true };
    },
  };
}
