import type { Database } from 'better-sqlite3';
import { openDb } from './db/connection';
import { runMigrations } from './db/migrator';
import { RootsRepo } from './repos/roots-repo';
import { ProjectsRepo } from './repos/projects-repo';
import { ShellsRepo } from './repos/shells-repo';
import { SettingsRepo } from './repos/settings-repo';
import { PromptsRepo } from './repos/prompts-repo';
import { PtyManager } from './pty/manager';
import type { EvictionChoice, EvictionPrompt } from './pty/make-room';
import { showEvictionDialog } from './pty/eviction-dialog';
import { RootWatcher } from './domain/watcher';
import { applyClaudePermissionMode } from './domain/claude-permission-mode';
import { CLAUDE_PERMISSION_MODE_ENV, isClaudePermissionMode } from '@shared/claude-permission-mode';
import { SessionRegistry, type ShellKey } from './claude-hooks/session-registry';
import { ClaudeHookReceiver } from './claude-hooks/receiver';
import { PromptCacheTracker } from './claude-hooks/prompt-cache-tracker';
import { ClaudeHookRuntime } from './claude-hooks/runtime';
import { createLaunchDecorator } from './claude-hooks/launch-decorator';
import { createBusDecorator } from './agent-bus/bus-decorator';
import { createAgentChatPolicy, type AgentChatPolicy } from './agent-chat/policy';
import { rewriteShellLaunch } from './agent-bus/shell-integration/shell-launch';
import { ViewedShells } from './notifications/viewed-shells';
import { MissedNotices } from './notifications/missed-notices';
import type { TaskbarSignals } from './notifications/taskbar-signals';
import { RemoteViewing } from './notifications/fleet-notices';
import { ActivityTracker, NoticeRouter } from './notifications/notice-router';
import { ClaudeHookHistory } from './notifications/claude-hook-history';
import type { AgentStatusTracker } from './agent-status/state-tracker';
import type { GroupChatService } from './group-chat/service';
import { createDropStaging, defaultDropDir, type DropStaging } from './drops/staging';
import { createClipboardImage, type ClipboardImage } from './drops/clipboard-image';
import { listMiseTasks, type MiseLister } from './domain/mise-cli';
import type { KeepAwakeController } from './keep-awake/port';
import type { UpdateService } from './updates/update-service';
import type { UsageService } from './usage/service';
import type { P2PServices } from './p2p/types';
import type { ChatService } from './chat/service';
import type { CredentialStore } from './credential-store';
import { WorktreeSizesRepo } from './repos/worktree-sizes-repo';
import { runGit } from './git/run-git';
import { runGitCommand } from './git/run-git-command';
import { SizePool } from './git/worktrees/size-pool';
import { createSizeWorker } from './git/worktrees/create-size-worker';
import { createGitVersionProbe } from './git/worktrees/git-probe';
import type { WorktreeDeps } from './git/worktrees/worktree-listing';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export interface Services {
  db: Database;
  roots: RootsRepo;
  projects: ProjectsRepo;
  shells: ShellsRepo;
  settings: SettingsRepo;
  prompts: PromptsRepo;
  ptyManager: PtyManager;
  watcher: RootWatcher;
  /** Hook sessions remain separate from status, for Claude OS notifications. */
  hookSessions: SessionRegistry;
  hookReceiver: ClaudeHookReceiver;
  hookRuntime: ClaudeHookRuntime;
  hookHistory: ClaudeHookHistory;
  /** Prompt cache warm/cold status per Claude shell, from hook transcript paths (METAI-13). */
  promptCache?: PromptCacheTracker;
  /** Installed before the renderer can spawn a shell. */
  agentStatus: AgentStatusTracker | null;
  /** Group chats between agents; attached by `installGroupChat` at startup. */
  groupChat: GroupChatService | null;
  viewedShells: ViewedShells;
  /** The remote shell the main window shows, for holding back fleet notices. */
  remoteViewing?: RemoteViewing;
  /** Claude notices the user had no chance to see; shown in the "While you were away" panel. */
  missedNotices?: MissedNotices;
  /** Taskbar flash and count badge for unseen notices; set once the main window module wires it. */
  taskbarSignals?: TaskbarSignals;
  /** Brings a shell forward the way clicking its OS notification does; set by the notification install. */
  openShell?: (shell: { projectId: number; shellIndex: number }) => void;
  /** When this machine's IDE was last used. */
  activity?: ActivityTracker;
  /** Sends agent notices to the fleet's active IDE instance. */
  noticeRouter?: NoticeRouter;
  /** Owner-only temp directory for dropped bytes and pasted images. */
  dropStaging: DropStaging;
  clipboardImage: ClipboardImage;
  /** Lists a project's mise tasks; injected so tests run without a mise binary. */
  listMise: MiseLister;
  /** macOS keep-awake timer; installed after startup, null off darwin. */
  keepAwake: KeepAwakeController | null;
  /** New versions of the IDE; null until the app has started. */
  updates: UpdateService | null;
  homeDir: string;
  migrationsDir: string;
  /** Subscription usage meters; created on first `usage:get`. */
  usage?: UsageService;
  /** Attached by `startP2P`; absent until the P2P lifecycle has started. */
  p2p?: P2PServices;
  /** Agent chat bus; attached once broadcast is available (post-window setup). */
  chat?: ChatService;
  /** Whether agent chat runs for a project (IDE switch + project choice, read live). */
  agentChat: AgentChatPolicy;
  /** Live roster snapshot for `chat:roster` IPC — set alongside `chat`. */
  chatRoster?: () => import('./chat/roster').RosterRow[];
  /** Canonical self device name (the one `buildRoster` tags local rows with). */
  selfDevice?: string;
  /** Tails `.metaide/chat-outbox.jsonl` in every project whose agent chat is on (see agent-chat/reconciler.ts) and routes new lines through `chat.append`. */
  chatOutbox?: import('./chat/outbox-watcher').OutboxWatcher;
  /** Tails `.metaide/intent-outbox.jsonl` in every project whose agent chat is on (see agent-chat/reconciler.ts); drives the
   *  "what each agent is doing" badge in the renderer. */
  intent?: import('./chat/intent-watcher').IntentWatcher;
  feedback?: import('./feedback/outbox-watcher').FeedbackWatcher;
  /** One limiter for agent feedback, shared by the outbox watcher and the bus's `report_issue` tool. */
  feedbackLimiter?: import('./feedback/rate-limit').RateLimiter;
  /** Loopback MCP service for agents; attached by `installAgentBus`, absent while it is down. */
  agentBus?: import('./agent-bus/contract').AgentBusHandle;
  /** safeStorage-backed credential store; attached in createServices once `app` is ready. */
  credentialStore: CredentialStore | null;
  /** Dependencies of the Git panel's Worktrees section: git runners, repos, and the one size pool. */
  worktrees: WorktreeDeps;
  /** Asks before a live session is closed to stay under `keep_alive_cap`. Tests stub it; absent means "never close anything". */
  confirmEviction?: (info: EvictionPrompt, event?: unknown) => Promise<EvictionChoice>;
}

/**
 * Test/CI hook: `METAIDE_CLAUDE_PERMISSION_MODE` ('auto' | 'bypass') lets an
 * E2E spec or dev run skip the first-launch permission-mode modal. An
 * invalid value fails startup loudly rather than silently picking a mode.
 * Runs once, after `seedDefaults()` (so `METAIDE_DEFAULT_LAUNCH_*` overrides
 * are already the effective launch commands it would rewrite), and only
 * takes effect when no mode has been chosen yet — an install that already
 * has a stored choice is never overridden.
 */
function applyPermissionModeEnvOverride(settings: SettingsRepo): void {
  const raw = process.env[CLAUDE_PERMISSION_MODE_ENV];
  if (raw === undefined) return;
  if (!isClaudePermissionMode(raw)) {
    throw new Error(`${CLAUDE_PERMISSION_MODE_ENV} must be 'auto' or 'bypass', got: ${JSON.stringify(raw)}`);
  }
  if (settings.get('claude_permission_mode') !== null) return;
  applyClaudePermissionMode(settings, raw);
}

/** Ms epoch of the live shell's last PTY output, or null when it is not alive. */
function lastOutputAt(ptyManager: PtyManager, shell: ShellKey): number | null {
  const live = ptyManager.liveShells().find((s) => s.projectId === shell.projectId && s.shellIndex === shell.shellIndex);
  return live?.lastDataAt ?? null;
}

/** The PTY manager, with every spawn decorated by the Claude hook launch decorator. */
/** PTY manager whose spawns pass the Claude `--settings` decorator, then the agent bus decorator. */
function buildPtyManager(
  sessions: SessionRegistry,
  hookRuntime: ClaudeHookRuntime,
  busDecorator: ReturnType<typeof createBusDecorator>,
): PtyManager {
  const claudeDecorator = createLaunchDecorator({
    sessions, settingsPath: () => hookRuntime.settingsPath(), forwarderEnv: () => hookRuntime.forwarderEnv(),
  });
  return new PtyManager({
    spawnDecorator: (projectId, shellIndex, launch) =>
      busDecorator(projectId, shellIndex, claudeDecorator(projectId, shellIndex, launch)),
  });
}

/** The Worktrees section's dependencies, with the app's single size pool and saved-size repo. */
function buildWorktreeDeps(db: Database, projects: ProjectsRepo, roots: RootsRepo, ptyManager: PtyManager): WorktreeDeps {
  const sizes = new WorktreeSizesRepo(db);
  return {
    runGit, runGitCommand, projects, roots, sizes,
    liveProjectIds: () => ptyManager.liveShells().map((shell) => shell.projectId),
    pool: new SizePool({ createWorker: createSizeWorker, repo: sizes, now: () => Date.now() }),
    gitVersion: createGitVersionProbe(runGit),
    platform: process.platform,
  };
}

/**
 * Composition root for main-process services. Receivers are built but not
 * started here; startup opens their sockets before any shell can launch.
 * `dropDir` overrides the drop staging directory, which is otherwise resolved
 * here once from the OS temp directory and the current uid.
 */
export function buildServices(opts: { dbPath?: string; migrationsDir?: string; homeDir?: string; dropDir?: string; hookForwarderPath?: string } = {}): Services {
  const home = opts.homeDir ?? homedir();
  const dbPath = opts.dbPath ?? join(home, '.metaide', 'metaide.db');
  const migrationsDir = opts.migrationsDir ?? resolve(process.cwd(), 'migrations');
  const db = openDb(dbPath);
  runMigrations(db, migrationsDir);
  const settings = new SettingsRepo(db);
  settings.seedDefaults();
  applyPermissionModeEnvOverride(settings);
  db.exec('DELETE FROM shells');
  const roots = new RootsRepo(db);
  const projects = new ProjectsRepo(db);
  const shells = new ShellsRepo(db);
  const prompts = new PromptsRepo(db);
  const hookSessions = new SessionRegistry();
  const hookReceiver = new ClaudeHookReceiver(hookSessions);
  const hookRuntime = new ClaudeHookRuntime({
    receiver: hookReceiver, homeDir: home,
    forwarderPath: opts.hookForwarderPath ?? resolve('resources/claude-hooks/forward.cjs'),
  });
  // The agent bus starts after services exist; its handle is read late from `services.agentBus`.
  let busHandle: () => import('./agent-bus/contract').AgentBusHandle | null = () => null;
  const agentChat = createAgentChatPolicy({ settings, projects });
  const busDecorator = createBusDecorator({
    handle: () => busHandle(),
    chatEnabled: (projectId) => agentChat.isEnabled(projectId),
    shellIntegrationEnabled: () => settings.get('agent_bus_shell_integration'),
    rewriteShell: rewriteShellLaunch,
  });
  const ptyManager = buildPtyManager(hookSessions, hookRuntime, busDecorator);
  const watcher = new RootWatcher({ cap: settings.get('max_watched_paths') });
  const hookHistory = new ClaudeHookHistory({
    sessions: hookSessions,
    lastOutputAt: (shell) => lastOutputAt(ptyManager, shell),
    now: () => Date.now(),
  });
  const activity = new ActivityTracker();
  const uid = process.getuid?.() ?? null;
  const dropStaging = createDropStaging({
    dir: opts.dropDir ?? defaultDropDir(process.platform, tmpdir(), uid),
    now: () => new Date(),
    uid,
  });
  const services: Services = {
    db, roots, projects, shells, settings, prompts, ptyManager, watcher,
    hookSessions, hookReceiver, hookRuntime, hookHistory, agentStatus: null,
    promptCache: new PromptCacheTracker({ homeDir: home, isLive: (shell) => hookSessions.currentId(shell) !== null }), groupChat: null,
    viewedShells: new ViewedShells(), missedNotices: new MissedNotices(() => Date.now()), remoteViewing: new RemoteViewing(), activity,
    noticeRouter: new NoticeRouter({ localIdleMs: () => activity.idleMs(Date.now()), now: () => Date.now() }),
    dropStaging, clipboardImage: createClipboardImage(), listMise: listMiseTasks, keepAwake: null, updates: null,
    homeDir: home, migrationsDir,
    credentialStore: null, agentChat,
    worktrees: buildWorktreeDeps(db, projects, roots, ptyManager),
    confirmEviction: showEvictionDialog,
  };
  busHandle = () => services.agentBus ?? null;
  return services;
}
