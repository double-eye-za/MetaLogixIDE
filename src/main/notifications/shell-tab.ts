/**
 * A shell's place in its project's tab bar, for notification titles: the tabs are the project's
 * live shells in shell-index order, labelled the way the tab bar labels them.
 */
import { shellLaunchName } from '@shared/shell-launch-name';
import type { ShellTab } from './notification-content';

/** Launch argv with its program reduced to a bare name: `C:\x\claude.cmd` → `claude`. */
function bareArgv(argv: readonly string[] | null | undefined): string[] {
  const [bin, ...rest] = argv ?? [];
  if (!bin) return [];
  const base = bin.split(/[\\/]/).pop()!.replace(/\.(cmd|exe|bat|ps1)$/i, '');
  return [base, ...rest];
}

/** The shell's tab, or null when it is not a live shell of its project. */
export function shellTabOf(
  shell: { projectId: number; shellIndex: number },
  liveShells: ReadonlyArray<{ projectId: number; shellIndex: number }>,
  launchArgv: (projectId: number, shellIndex: number) => readonly string[] | null | undefined,
  sessionName?: (projectId: number, shellIndex: number) => string | null | undefined,
): ShellTab | null {
  const indexes = liveShells
    .filter((s) => s.projectId === shell.projectId)
    .map((s) => s.shellIndex)
    .sort((a, b) => a - b);
  const at = indexes.indexOf(shell.shellIndex);
  if (at < 0) return null;
  return {
    position: at + 1,
    count: indexes.length,
    label: shellLaunchName(bareArgv(launchArgv(shell.projectId, shell.shellIndex)), shell.shellIndex),
    sessionName: sessionName?.(shell.projectId, shell.shellIndex) ?? null,
  };
}
