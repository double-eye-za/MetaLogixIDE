/**
 * The static shell-integration files (the four zsh startup files and the bash init file), each
 * mode 0600 under `paths.shellDir`. Slice A2's `files.ts` writes this list; this module only builds it.
 */
import { join } from 'node:path';
import type { BusFile, BusPaths } from '../contract';
import { bashInitFile } from './bash';
import { ZSH_STARTUP_FILES, zshStartupFile } from './zsh';

const OWNER_ONLY = 0o600;

/** Every shell-integration file with its content; the content never depends on `paths`. */
export function shellIntegrationFiles(paths: BusPaths): BusFile[] {
  return [
    ...ZSH_STARTUP_FILES.map((name) => ({ path: join(paths.zshDir, name), content: zshStartupFile(name), mode: OWNER_ONLY })),
    { path: paths.bashInit, content: bashInitFile(), mode: OWNER_ONLY },
  ];
}
