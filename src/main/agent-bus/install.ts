/**
 * Composition root for the agent bus. Writes the private bus files, builds the identity registry, the four
 * tools over the existing chat / intent / feedback services, the MCP handler (once) and the loopback HTTP
 * gate, then binds identities to PTY spawn/exit generations and feeds the agent-status tracker into the
 * connect watcher. Any start-up failure, or `METAIDE_AGENT_BUS_FAIL=1`, is logged and yields null, so the
 * spawn decorator injects nothing, shells start normally and the outbox watchers keep working.
 */
import { readFileSync, rmSync } from 'node:fs';
import { app } from 'electron';
import log from 'electron-log/main';
import type { Services } from '../services';
import type { IntentWatcher } from '../chat/intent-watcher';
import {
  BUS_FAIL_ENV,
  busPaths,
  type AgentBusHandle,
  type BusPaths,
  type BusShellKey,
} from './contract';
import { createConnectWatch, type ConnectWatch } from './connect-watch';
import { writeBusFiles } from './files';
import { startBusHttpServer, DEFAULT_BUS_LIMITS, type BusHttpServer } from './http-server';
import { createIdentityRegistry, type IdentityRegistry } from './identity-registry';
import { BUS_INSTRUCTIONS } from './instructions';
import { createBusMcpHandler, type BusMcpHandler } from './mcp-handler';
import { createBusTools } from './tools';

/** Seams for tests; production uses the defaults. */
export interface InstallOptions {
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  writeFiles?: typeof writeBusFiles;
  startServer?: typeof startBusHttpServer;
  runtime?: () => { appVersion: string; metaprojectOrigin: string | null };
  readFile?: (path: string) => string | null;
  removeFile?: (path: string) => void;
}

interface SpawnEvent extends BusShellKey {
  generation: string;
}

const defaultRuntime = (): { appVersion: string; metaprojectOrigin: string | null } => ({
  appVersion: app.getVersion(),
  metaprojectOrigin: null,
});
const removeIfPresent = (path: string): void => rmSync(path, { force: true });

function readIfPresent(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * The intent watcher as the tools see it: a project metaIDE knows but opened after the watcher started is added
 * (idempotently) before its first `set`, so set_status works in every local project.
 */
function projectIntent(services: Services): Pick<IntentWatcher, 'set'> | undefined {
  const intent = services.intent;
  if (!intent) return undefined;
  return {
    set(projectId, input) {
      const project = services.projects.get(projectId);
      if (project) intent.addProject({ id: project.id, path: project.path });
      return intent.set(projectId, input);
    },
  };
}

function buildHandler(
  services: Services,
  runtime: NonNullable<InstallOptions['runtime']>,
): BusMcpHandler {
  const tools = createBusTools({
    chat: () => services.chat,
    intent: () => projectIntent(services),
    limiter: () => services.feedbackLimiter,
    runtime,
  });
  return createBusMcpHandler({
    tools,
    instructions: BUS_INSTRUCTIONS,
    version: runtime().appVersion,
    maxBodyBytes: DEFAULT_BUS_LIMITS.maxBodyBytes,
  });
}

function buildConnectWatch(
  services: Services,
  registry: IdentityRegistry,
  opts: InstallOptions,
): ConnectWatch {
  return createConnectWatch({
    current: (shell) => registry.current(shell),
    skipFile: (shell) => registry.skipFilePath(shell),
    launchArgv: (shell) =>
      services.shells
        .list()
        .find((s) => s.projectId === shell.projectId && s.shellIndex === shell.shellIndex)
        ?.launchArgv ?? null,
    shellIntegrationEnabled: () => services.settings.get('agent_bus_shell_integration'),
    platform: opts.platform ?? process.platform,
    readFile: opts.readFile ?? readIfPresent,
    removeFile: opts.removeFile ?? removeIfPresent,
  });
}

/** Binds the registry and the connect watcher to PTY and agent-status events (a token is revoked as soon as its shell is told to stop); returns the unwiring function. */
function wireEvents(
  services: Services,
  registry: IdentityRegistry,
  watch: ConnectWatch,
): () => void {
  const onSpawn = (e: SpawnEvent): void => registry.bind(e, e.generation);
  const onExit = (e: SpawnEvent): void =>
    watch.shellExited(e.generation, registry.revoke(e.generation)?.skipFile ?? null);
  services.ptyManager.on('spawn', onSpawn);
  // status-exit fires when the shell is told to stop (before SIGKILL lands), exit when the PTY is gone; revoke is idempotent.
  services.ptyManager.on('status-exit', onExit);
  services.ptyManager.on('exit', onExit);
  const unsubscribe = services.agentStatus?.onChange((entry) => watch.onAgentState(entry));
  return () => {
    services.ptyManager.off('spawn', onSpawn);
    services.ptyManager.off('status-exit', onExit);
    services.ptyManager.off('exit', onExit);
    unsubscribe?.();
    watch.stop();
  };
}

function toHandle(
  paths: BusPaths,
  registry: IdentityRegistry,
  server: BusHttpServer,
  teardown: () => Promise<void>,
): AgentBusHandle {
  let running = true;
  return {
    paths,
    baseUrl: () => (running ? server.baseUrl : null),
    issue: (shell) => registry.issue(shell),
    skipFilePath: (shell) => registry.skipFilePath(shell),
    async stop() {
      if (!running) return;
      running = false;
      await teardown();
      log.info('[agent-bus] stopped');
    },
  };
}

/** Starts the agent bus, or returns null (logged) when it cannot or must not start. */
export async function installAgentBus(
  services: Services,
  opts: InstallOptions = {},
): Promise<AgentBusHandle | null> {
  if ((opts.env ?? process.env)[BUS_FAIL_ENV] === '1') {
    log.error('[agent-bus] not started', { reason: `${BUS_FAIL_ENV}=1` });
    return null;
  }
  const paths = busPaths(services.homeDir);
  const registry = createIdentityRegistry({ runDir: paths.runDir });
  const handler = buildHandler(services, opts.runtime ?? defaultRuntime);
  let server: BusHttpServer;
  try {
    await (opts.writeFiles ?? writeBusFiles)(paths, {
      platform: opts.platform ?? process.platform,
    });
    server = await (opts.startServer ?? startBusHttpServer)({
      resolve: (token) => registry.resolve(token),
      handle: (req, body, res, ctx) => handler.serve(req, body, res, ctx),
    });
  } catch (err) {
    log.error('[agent-bus] not started; agents keep the outbox files', { err });
    await handler.close();
    return null;
  }
  const unwire = wireEvents(services, registry, buildConnectWatch(services, registry, opts));
  log.info('[agent-bus] started', { baseUrl: server.baseUrl });
  return toHandle(paths, registry, server, async () => {
    unwire();
    await server.close();
    await handler.close();
  });
}
