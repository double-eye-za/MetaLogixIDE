/**
 * Logs when an agent detected in a shell has not reached the agent bus within 30 s (plan §2.8), once per
 * shell generation: `[agent-bus] <family> in shell N has not connected to metaIDE tools: <reason>`. The reason
 * is, in order, the shell's skip-file entry for that agent (user alias or function, or a user-set
 * OPENCODE_CONFIG), then "not started through metaIDE options" for a hand-typed agent in a shell without the
 * integration, then a version-or-config hint. The skip file is read only at the 30 s mark and deleted on exit.
 */
import { basename } from 'node:path';
import log from 'electron-log/main';
import { harnessOf } from '@shared/agent-harness';
import type { AgentShellStateEntry } from '@shared/agent-state';
import type { AgentFamily, BusShellKey } from './contract';
import type { IdentityState } from './identity-registry';

/** Agent versions the bus was verified against; older ones may not load the tools. */
export const MIN_AGENT_VERSION: Readonly<Record<AgentFamily, string>> = {
  claude: '2.1.332',
  codex: '0.172.0',
  opencode: '2.4.3',
};

const CONNECT_GRACE_MS = 30_000;
const INTEGRATED_SHELLS = new Set(['zsh', 'bash']);
const SKIP_REASON: Readonly<Record<string, (family: AgentFamily) => string>> = {
  alias: (family) => `user alias for ${family}`,
  function: (family) => `user function for ${family}`,
  override: () => 'user-set OPENCODE_CONFIG',
};

/** Registry views, the shell's launch argv, the integration setting, the platform, and the skip-file reader and remover. */
export interface ConnectWatchDeps {
  current(shell: BusShellKey): IdentityState | null;
  skipFile(shell: BusShellKey): string | null;
  /** The argv the shell was launched with, or null when unknown. */
  launchArgv(shell: BusShellKey): readonly string[] | null;
  shellIntegrationEnabled(): boolean;
  platform: NodeJS.Platform;
  /** Reads a whole file, or null when it does not exist. */
  readFile(path: string): string | null;
  removeFile(path: string): void;
  delayMs?: number;
}

/** The running watcher: fed agent-state changes and shell exits; `stop` cancels pending checks. */
export interface ConnectWatch {
  /** Feed of `agentStatus.tracker.onChange`. */
  onAgentState(entry: AgentShellStateEntry): void;
  shellExited(generation: string, skipFile: string | null): void;
  stop(): void;
}

interface Pending {
  generation: string;
  timer: NodeJS.Timeout;
}

const keyOf = (shell: BusShellKey): string => `${shell.projectId}:${shell.shellIndex}`;

function skipReason(text: string | null, family: AgentFamily): string | null {
  for (const line of (text ?? '').split('\n')) {
    const [name, kind] = line.trim().split('\t');
    if (name === family && kind && SKIP_REASON[kind]) return SKIP_REASON[kind](family);
  }
  return null;
}

function startedWithoutOptions(deps: ConnectWatchDeps, argv: readonly string[] | null): boolean {
  if (!argv?.[0] || harnessOf(argv) !== null) return false;
  const shell = basename(argv[0].replace(/\\/g, '/')).replace(/\.exe$/i, '');
  return (
    deps.platform === 'win32' || !deps.shellIntegrationEnabled() || !INTEGRATED_SHELLS.has(shell)
  );
}

/** The reason an agent has not connected, in the plan's order. */
function reasonFor(deps: ConnectWatchDeps, shell: BusShellKey, family: AgentFamily): string {
  const skipPath = deps.skipFile(shell);
  const skipped = skipReason(skipPath ? deps.readFile(skipPath) : null, family);
  if (skipped) return skipped;
  if (startedWithoutOptions(deps, deps.launchArgv(shell))) {
    return 'not started through metaIDE options (non-zsh/bash shell, or Windows hand-typed)';
  }
  return `agent older than ${MIN_AGENT_VERSION[family]} or user config overrides`;
}

/** Creates the watcher; wire `onAgentState` to the agent-status tracker and `shellExited` to PTY exits. */
export function createConnectWatch(deps: ConnectWatchDeps): ConnectWatch {
  const pending = new Map<string, Pending>();
  const reported = new Set<string>();

  const cancel = (key: string): void => {
    const p = pending.get(key);
    if (p) clearTimeout(p.timer);
    pending.delete(key);
  };

  const check = (shell: BusShellKey, generation: string, family: AgentFamily): void => {
    pending.delete(keyOf(shell));
    const now = deps.current(shell);
    if (!now || now.generation !== generation || now.connected) return;
    reported.add(generation);
    const reason = reasonFor(deps, shell, family);
    log.warn(
      `[agent-bus] ${family} in shell ${shell.shellIndex} has not connected to metaIDE tools: ${reason}`,
      { projectId: shell.projectId },
    );
  };

  return {
    onAgentState(entry) {
      const shell = { projectId: entry.projectId, shellIndex: entry.shellIndex };
      const key = keyOf(shell);
      if (!entry.agent) return cancel(key);
      const now = deps.current(shell);
      const generation = now?.generation;
      if (
        !generation ||
        now.connected ||
        reported.has(generation) ||
        pending.get(key)?.generation === generation
      )
        return;
      cancel(key);
      const family = entry.agent;
      pending.set(key, {
        generation,
        timer: setTimeout(() => check(shell, generation, family), deps.delayMs ?? CONNECT_GRACE_MS),
      });
    },
    shellExited(generation, skipFile) {
      for (const [key, p] of pending) if (p.generation === generation) cancel(key);
      reported.delete(generation);
      if (!skipFile) return;
      try {
        deps.removeFile(skipFile);
      } catch (err) {
        log.debug('[agent-bus] skip file not removed', { err });
      }
    },
    stop() {
      for (const key of [...pending.keys()]) cancel(key);
    },
  };
}
