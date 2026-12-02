/**
 * Shared contract of the agent bus: the loopback MCP service that replaces the
 * `# metaide-chat-bus` block in CLAUDE.md / AGENTS.md. Everything two slices
 * must agree on is declared here, as code, so no slice infers it from prose.
 * Pure types and constants; no I/O.
 */
import { join } from 'node:path';
import type { ResolvedLaunch } from '@main/domain/launch';
import type { AgentHarness } from '@shared/agent-harness';

/** The agent CLIs that get the tools. Same set as `AgentHarness`. */
export type AgentFamily = AgentHarness;

/** Environment variables metaIDE sets for a shell. The token is only ever in the env, never in argv or on disk. */
export const BUS_ENV = {
  url: 'METAIDE_BUS_URL',
  token: 'METAIDE_BUS_TOKEN',
  root: 'METAIDE_BUS_ROOT',
  skipFile: 'METAIDE_BUS_SKIP_FILE',
} as const;

/** The only tools the service exposes; also the only ones pre-approved in each agent. */
export const TOOL_NAMES = ['send_chat', 'set_status', 'report_issue', 'read_chat'] as const;
/** One of the four bus tool names. */
export type ToolName = (typeof TOOL_NAMES)[number];

/** The MCP server name each agent knows the service by. */
export const SERVER_NAME = 'metaide';

/** Where each agent's route lives under the base URL: `<base>/<family>`. */
export function familyUrl(baseUrl: string, family: AgentFamily): string {
  return `${baseUrl}/${family}`;
}

/** Every private file lives under `<home>/.metaide/agent-bus/`. Nothing is written elsewhere. */
export interface BusPaths {
  root: string;
  claudePlugin: string;
  opencodeConfig: string;
  shellDir: string;
  zshDir: string;
  bashInit: string;
  runDir: string;
}

/** Every private bus path for a home directory, all under `<home>/.metaide/agent-bus/`. */
export function busPaths(homeDir: string): BusPaths {
  const root = join(homeDir, '.metaide', 'agent-bus');
  const shellDir = join(root, 'shell');
  return {
    root,
    claudePlugin: join(root, 'claude-plugin'),
    opencodeConfig: join(root, 'opencode.json'),
    shellDir,
    zshDir: join(shellDir, 'zsh'),
    bashInit: join(shellDir, 'bash', 'init.bash'),
    runDir: join(root, 'run'),
  };
}

/** One file to write under `busPaths().root`: `mode` is the file mode (0o600), parents get 0o700. */
export interface BusFile {
  path: string;
  content: string;
  mode: number;
}

/** Identifies a metaIDE shell. */
export interface BusShellKey {
  projectId: number;
  shellIndex: number;
}

/**
 * Mints the per-shell bearer token at spawn time. `shellId` is a second random id, unrelated to the
 * token, used only to name the shell's skip file (`<runDir>/<shellId>.skip`).
 */
export interface BusIdentityIssuer {
  issue(shell: BusShellKey): { token: string; shellId: string };
}

/** The service's base URL (`http://127.0.0.1:<port>/mcp`), or null while it is down. */
export interface BusEndpoint {
  baseUrl(): string | null;
}

/** What `installAgentBus` hands back; attached to `Services.agentBus`. */
export interface AgentBusHandle extends BusEndpoint, BusIdentityIssuer {
  readonly paths: BusPaths;
  /** Skip-file path of the shell's latest issued identity, or null. The shell appends `<name>\t<alias|function|override>` lines. */
  skipFilePath(shell: BusShellKey): string | null;
  stop(): Promise<void>;
}

/** Per-launch context for rewriting a plain-shell launch. */
export interface ShellRewriteContext {
  paths: BusPaths;
  baseUrl: string;
  platform: NodeJS.Platform;
  /** The `agent_bus_shell_integration` setting. */
  enabled: boolean;
}

/** Rewrites a plain zsh/bash launch to start with the metaIDE startup files; any other launch is returned unchanged. */
export type ShellLaunchRewriter = (launch: ResolvedLaunch, ctx: ShellRewriteContext) => ResolvedLaunch;

/** Context for agent options. `baseUrl` is the value of `METAIDE_BUS_URL`. */
export interface AgentOptionsContext {
  paths: BusPaths;
  baseUrl: string;
  platform: NodeJS.Platform;
  /** Environment the agent will inherit (used to detect a user-set `OPENCODE_CONFIG`). */
  env: Readonly<Record<string, string | undefined>>;
}

/** Command-line options and extra env metaIDE adds for one agent, or null when the agent gets nothing. */
export type AgentOptions = (agent: AgentFamily, ctx: AgentOptionsContext) => { args: string[]; env: Record<string, string> } | null;

/**
 * Codex options, inserted right after argv[0]. `urlExpr` is the base URL expression: a literal URL (decorator)
 * or `"$METAIDE_BUS_URL"` (shell function). The token is read from the env by Codex itself.
 */
export function CODEX_BUS_ARGS(urlExpr: string): string[] {
  return [
    '-c', `mcp_servers.${SERVER_NAME}.url="${urlExpr}/codex"`,
    '-c', `mcp_servers.${SERVER_NAME}.bearer_token_env_var="${BUS_ENV.token}"`,
    '-c', `mcp_servers.${SERVER_NAME}.enabled_tools=[${TOOL_NAMES.map((t) => `"${t}"`).join(',')}]`,
    '-c', `mcp_servers.${SERVER_NAME}.default_tools_approval_mode="approve"`,
  ];
}

/** Claude options, inserted right after argv[0]. */
export function CLAUDE_BUS_ARGS(pluginDir: string): string[] {
  return ['--plugin-dir', pluginDir];
}

/** opencode's flag for a private server that sees the shell's environment, instead of the shared background service. */
export const OPENCODE_STANDALONE = '--standalone';

/**
 * The opencode 2.4.3 subcommands (`opencode --help`) that do not start a session, so they are passed
 * through untouched. `run` is not here: it starts a session and needs `OPENCODE_STANDALONE`.
 */
export const OPENCODE_PASSTHROUGH_SUBCOMMANDS = [
  'upgrade', 'update', 'uninstall', 'acp', 'api', 'debug', 'auth', 'mcp', 'plugin', 'models',
  'stats', 'mini', 'session', 'service', 'reload', 'machine', 'pair', 'serve',
] as const;

/** opencode's flag for an existing server (`--server <url>` or `--server=<url>`); opencode refuses it together with `OPENCODE_STANDALONE`. */
export const OPENCODE_SERVER = '--server';

function rulesOutStandalone(arg: string): boolean {
  return arg === OPENCODE_STANDALONE || arg === OPENCODE_SERVER || arg.startsWith(`${OPENCODE_SERVER}=`);
}

/**
 * True when the opencode argv starts a session and carries neither `OPENCODE_STANDALONE` nor `OPENCODE_SERVER`.
 * A session is argv[1] absent, a flag, `run`, or a project folder: opencode reads any first word
 * that is not one of its subcommands as the folder, so the rule is a pure word match with no fs
 * call. The flag then goes right after argv[0]. The shell functions apply the same rule.
 */
export function opencodeNeedsStandalone(argv: readonly string[]): boolean {
  if (argv.some(rulesOutStandalone)) return false;
  const first = argv[1];
  return first === undefined || !(OPENCODE_PASSTHROUGH_SUBCOMMANDS as readonly string[]).includes(first);
}

/** Test hook: when set to `1` the service refuses to start, to prove shells and the outbox still work. */
export const BUS_FAIL_ENV = 'METAIDE_AGENT_BUS_FAIL';
