/**
 * Spawn decorator for the agent bus. Every local spawn gets `METAIDE_BUS_URL`, a freshly issued
 * `METAIDE_BUS_TOKEN`, `METAIDE_BUS_ROOT` and (when the handle has one) `METAIDE_BUS_SKIP_FILE`.
 * A Claude, Codex or opencode argv then gets `optionsFor(agent)` right after argv[0] (opencode also
 * `--standalone` per `opencodeArgv`); any other launch goes to the shell rewriter when shell
 * integration is on. While the bus is down, or if issuing fails, the launch is returned untouched.
 * A user-set `OPENCODE_CONFIG` (inherited or launch env) leaves opencode's options out and is logged.
 * On Windows, options containing whitespace are left out for a launch that goes through
 * `cmd.exe /c`, which would split them and stop the agent from starting. Synchronous, no fs calls;
 * runs after the Claude `--settings` decorator.
 */
import log from 'electron-log/main';
import type { ResolvedLaunch } from '@main/domain/launch';
import type { SpawnDecorator } from '@main/pty/manager';
import { goesThroughCmdShim } from '@main/claude-hooks/launch-decorator';
import { harnessOf } from '@shared/agent-harness';
import { BUS_ENV, type AgentBusHandle, type AgentFamily, type BusShellKey, type ShellLaunchRewriter } from './contract';
import { optionsFor } from './integrations/options';
import { opencodeArgv } from './integrations/opencode-config';

/** Collaborators; `platform`, `inheritedEnv` and `goesThroughCmd` default to the running process. */
export interface BusDecoratorDeps {
  /** Late-bound: null until the service has started (or when it failed to). */
  handle: () => AgentBusHandle | null;
  /** The `agent_bus_shell_integration` setting. */
  shellIntegrationEnabled: () => boolean;
  rewriteShell: ShellLaunchRewriter;
  platform?: NodeJS.Platform;
  /** The main process env the PTY inherits (default `process.env`). */
  inheritedEnv?: () => Readonly<Record<string, string | undefined>>;
  /** True when argv spawns through `cmd.exe /c` (default `goesThroughCmdShim`). */
  goesThroughCmd?: (argv: string[]) => boolean;
}

interface Resolved {
  handle: AgentBusHandle;
  baseUrl: string;
  platform: NodeJS.Platform;
}

function busEnv(handle: AgentBusHandle, baseUrl: string, shell: BusShellKey): Record<string, string> {
  const { token } = handle.issue(shell);
  const skipFile = handle.skipFilePath(shell);
  return {
    [BUS_ENV.url]: baseUrl,
    [BUS_ENV.token]: token,
    [BUS_ENV.root]: handle.paths.root,
    ...(skipFile === null ? {} : { [BUS_ENV.skipFile]: skipFile }),
  };
}

/** Builds the `PtyManager` spawn decorator; see the module docblock for the rule. */
export function createBusDecorator(deps: BusDecoratorDeps): SpawnDecorator {
  const platform = deps.platform ?? process.platform;
  const inheritedEnv = deps.inheritedEnv ?? (() => process.env);
  const goesThroughCmd = deps.goesThroughCmd ?? goesThroughCmdShim;

  const cmdWouldSplit = (argv: string[], args: string[]): boolean =>
    platform === 'win32' && args.some((a) => /\s/.test(a)) && goesThroughCmd(argv);

  const withAgentOptions = (launch: ResolvedLaunch, agent: AgentFamily, bus: Resolved, shell: BusShellKey): ResolvedLaunch => {
    const env = { ...inheritedEnv(), ...launch.env };
    const options = optionsFor(agent, { paths: bus.handle.paths, baseUrl: bus.baseUrl, platform, env });
    if (options === null) {
      log.info(`[agent-bus] ${agent} in shell ${shell.shellIndex}: OPENCODE_CONFIG is set by the user; metaIDE tools not added`, shell);
      return launch;
    }
    if (cmdWouldSplit(launch.argv, options.args)) {
      log.warn(`[agent-bus] ${agent} in shell ${shell.shellIndex}: launched through cmd.exe and the options contain whitespace; metaIDE tools not added`, shell);
      return launch;
    }
    const [bin, ...rest] = launch.argv;
    const argv = [bin!, ...options.args, ...rest];
    return { ...launch, argv: agent === 'opencode' ? opencodeArgv(argv) : argv, env: { ...launch.env, ...options.env } };
  };

  const decorate = (launch: ResolvedLaunch, bus: Resolved, shell: BusShellKey): ResolvedLaunch => {
    const withEnv = { ...launch, env: { ...launch.env, ...busEnv(bus.handle, bus.baseUrl, shell) } };
    const agent = harnessOf(launch.argv);
    if (agent !== null) return withAgentOptions(withEnv, agent, bus, shell);
    if (!deps.shellIntegrationEnabled()) return withEnv;
    return deps.rewriteShell(withEnv, { paths: bus.handle.paths, baseUrl: bus.baseUrl, platform, enabled: true });
  };

  return (projectId, shellIndex, launch) => {
    const handle = deps.handle();
    const baseUrl = handle?.baseUrl() ?? null;
    if (handle === null || baseUrl === null) return launch;
    const shell = { projectId, shellIndex };
    try {
      return decorate(launch, { handle, baseUrl, platform }, shell);
    } catch (err) {
      log.warn('[agent-bus] could not decorate the launch; starting it without metaIDE tools', { ...shell, err });
      return launch;
    }
  };
}
