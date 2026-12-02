/**
 * In-memory registry of per-shell bearer identities for the agent bus. `issue` mints a 256-bit token for a
 * shell (pending), `bind` attaches the pending token to the PTY generation that just spawned, `resolve` maps a
 * presented token back to its shell by SHA-256 hash, and `revoke` drops only the token of the generation that
 * exited. Each identity also carries a separate random `shellId`, which names the shell's skip file. Nothing
 * here is persisted, so an app restart refuses every old token. The token itself is never logged.
 */
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import log from 'electron-log/main';
import type { BusIdentityIssuer, BusShellKey } from './contract';

/** Longest token string worth hashing; real tokens are 43 characters. */
const MAX_TOKEN_LENGTH = 128;

/** Live view of a shell's latest identity, for the connect watcher. */
export interface IdentityState {
  generation: string | null;
  shellId: string;
  connected: boolean;
}

/** What a revoked generation leaves behind for clean-up. */
export interface RevokedIdentity {
  shell: BusShellKey;
  skipFile: string;
}

/** The registry's full surface; `issue` is the part the spawn decorator sees. */
export interface IdentityRegistry extends BusIdentityIssuer {
  bind(shell: BusShellKey, generation: string): void;
  resolve(token: string | null | undefined): BusShellKey | null;
  revoke(generation: string): RevokedIdentity | null;
  current(shell: BusShellKey): IdentityState | null;
  skipFilePath(shell: BusShellKey): string | null;
}

interface Identity extends IdentityState {
  shell: BusShellKey;
  hash: string;
}

const shellKey = (shell: BusShellKey): string => `${shell.projectId}:${shell.shellIndex}`;
const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const logShell = (shell: BusShellKey): BusShellKey => ({
  projectId: shell.projectId,
  shellIndex: shell.shellIndex,
});

/** Creates an empty registry whose skip files live under `runDir`. */
export function createIdentityRegistry(opts: { runDir: string }): IdentityRegistry {
  const byHash = new Map<string, Identity>();
  const byShell = new Map<string, Identity>();
  const byGeneration = new Map<string, Identity>();
  const skipFileOf = (identity: Identity): string => join(opts.runDir, `${identity.shellId}.skip`);

  return {
    issue(shell) {
      const previous = byShell.get(shellKey(shell));
      if (previous) byHash.delete(previous.hash);
      const token = randomBytes(32).toString('base64url');
      const identity: Identity = {
        shell: logShell(shell),
        hash: hashToken(token),
        shellId: randomBytes(16).toString('hex'),
        generation: null,
        connected: false,
      };
      byHash.set(identity.hash, identity);
      byShell.set(shellKey(shell), identity);
      log.debug('[agent-bus] identity issued', logShell(shell));
      return { token, shellId: identity.shellId };
    },
    bind(shell, generation) {
      const identity = byShell.get(shellKey(shell));
      if (!identity || identity.generation !== null) {
        log.debug('[agent-bus] spawn without a pending identity', logShell(shell));
        return;
      }
      identity.generation = generation;
      byGeneration.set(generation, identity);
      log.debug('[agent-bus] identity bound', { ...logShell(shell), generation });
    },
    resolve(token) {
      if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH)
        return null;
      const identity = byHash.get(hashToken(token));
      if (!identity || identity.generation === null) return null;
      identity.connected = true;
      return logShell(identity.shell);
    },
    revoke(generation) {
      const identity = byGeneration.get(generation);
      if (!identity) return null;
      byGeneration.delete(generation);
      if (byHash.get(identity.hash) === identity) byHash.delete(identity.hash);
      if (byShell.get(shellKey(identity.shell)) === identity)
        byShell.delete(shellKey(identity.shell));
      log.debug('[agent-bus] identity revoked', { ...logShell(identity.shell), generation });
      return { shell: logShell(identity.shell), skipFile: skipFileOf(identity) };
    },
    current(shell) {
      const identity = byShell.get(shellKey(shell));
      return identity
        ? {
            generation: identity.generation,
            shellId: identity.shellId,
            connected: identity.connected,
          }
        : null;
    },
    skipFilePath(shell) {
      const identity = byShell.get(shellKey(shell));
      return identity ? skipFileOf(identity) : null;
    },
  };
}
