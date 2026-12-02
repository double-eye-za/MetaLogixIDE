/**
 * Agent-bus E2E harness (docs/plan/2026-11-30-1300-agent-bus-mcp.md §7 "E2E").
 *
 * Launches the built app with an isolated temp HOME that holds only fixture rc files and the mock agent
 * shims (`claude`, `codex`, `opencode` on PATH, each exec'ing scripts/mock-<agent>.mjs with "$@"), an
 * isolated userData, and one real git repository per project. Ambient METAIDE_BUS_*, OPENCODE_CONFIG,
 * ZDOTDIR and hook variables are stripped so nothing from the developer's own (possibly metaIDE-hosted)
 * shell leaks in. The real ~/.claude, ~/.codex, ~/.config/opencode and rc files are never touched.
 *
 * The chat, intent and feedback outbox watchers only learn the projects that exist at app start (there is
 * no runtime `addProject` caller), so `warm: true` launches once to register the root and then relaunches,
 * which is what a user who restarts metaIDE gets.
 */
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { baseEnv, closeApp, guardedLaunch, type Api } from './claude-harness';

export const WINDOWS = process.platform === 'win32';
export type Family = 'claude' | 'codex' | 'opencode';
export const FAMILIES: readonly Family[] = ['claude', 'codex', 'opencode'];
export const TOOL_NAMES = ['send_chat', 'set_status', 'report_issue', 'read_chat'] as const;

const MOCKS: Record<Family, string> = {
  claude: resolve(process.cwd(), 'scripts/mock-claude.mjs'),
  codex: resolve(process.cwd(), 'scripts/mock-codex.mjs'),
  opencode: resolve(process.cwd(), 'scripts/mock-opencode.mjs'),
};

/** Absolute zsh / bash, or null when the machine lacks one (the spec then skips with that reason). */
export function shellPath(name: 'zsh' | 'bash'): string | null {
  for (const dir of ['/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin']) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * Environment for an agent-bus E2E launch: the ambient bus, opencode and zsh variables are stripped so
 * nothing from the developer's own shell leaks in, and HOME points at a temp directory the spec fills
 * with fixture rc files (never the real home).
 */
export function agentBusBaseEnv(home: string): NodeJS.ProcessEnv {
  const env = baseEnv();
  for (const name of ['METAIDE_BUS_URL', 'METAIDE_BUS_TOKEN', 'METAIDE_BUS_ROOT', 'METAIDE_BUS_SKIP_FILE', 'OPENCODE_CONFIG', 'ZDOTDIR', 'METAIDE_USER_ZDOTDIR', 'METAIDE_BASH_LOGIN', 'METAIDE_AGENT_BUS_FAIL']) {
    Reflect.deleteProperty(env, name);
  }
  // This runner may itself be a Claude Code session; a nested real `claude` must not think it is a child.
  for (const name of Object.keys(env)) {
    if (name === 'CLAUDECODE' || name.startsWith('CLAUDE_CODE_') || name.startsWith('CODEX_') || name.startsWith('OPENCODE_')) Reflect.deleteProperty(env, name);
  }
  env.HOME = home;
  if (WINDOWS) env.USERPROFILE = home;
  return env;
}

/** Writes fixture rc files under `home`. Keys are paths relative to `home` (e.g. `.zshrc`). */
export function writeFixtureRc(home: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(home, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  }
}

/** The prompt every fixture rc sets, so a test knows the user's startup files ran before it types. */
export const ZSH_PROMPT = 'E2EZSH%# ';
export const ZSH_PROMPT_SHOWN = 'E2EZSH%';
export const BASH_PROMPT = 'E2EBASH$ ';
export const BASH_PROMPT_SHOWN = 'E2EBASH$';

/** Minimal but realistic rc fixtures: PATH prepend, prompt, aliases, an option, a function. */
export function defaultRc(extra: { zshrc?: string; bashrc?: string } = {}): Record<string, string> {
  return {
    '.zshenv': 'export E2E_ZSHENV=1\n',
    '.zprofile': 'export PATH="$HOME/fixture-bin:$PATH"\n',
    '.zshrc': [
      `PROMPT='${ZSH_PROMPT}'`,
      "alias ll='ls -l'",
      'setopt AUTO_CD',
      'e2e_user_fn() { echo user-fn; }',
      // the mock shims must win over any real agent a system file or the app put earlier on PATH
      'export PATH="$HOME/bin:$PATH"',
      extra.zshrc ?? '',
      '',
    ].join('\n'),
    '.bash_profile': 'export PATH="$HOME/fixture-bin:$PATH"\n[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n',
    '.bashrc': [
      `PS1='${BASH_PROMPT}'`,
      "alias ll='ls -l'",
      'shopt -s globstar',
      'e2e_user_fn() { echo user-fn; }',
      'export PATH="$HOME/bin:$PATH"',
      extra.bashrc ?? '',
      '',
    ].join('\n'),
  };
}

/** A named executable that execs `script` with node, forwarding "$@" (POSIX) or %* (Windows). */
export function makeShim(home: string, name: string, script: string): string {
  const binDir = join(home, 'bin');
  mkdirSync(binDir, { recursive: true });
  const path = join(binDir, WINDOWS ? `${name}.cmd` : name);
  if (WINDOWS) writeFileSync(path, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  else {
    writeFileSync(path, `#!/bin/bash\nexec -a ${name} "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(path, 0o755);
  }
  return path;
}

export function makeAgentShims(home: string): Record<Family, string> {
  return {
    claude: makeShim(home, 'claude', MOCKS.claude),
    codex: makeShim(home, 'codex', MOCKS.codex),
    opencode: makeShim(home, 'opencode', MOCKS.opencode),
  };
}

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const GIT_ID = ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false'];

export function git(dir: string, args: string[]): string {
  return execFileSync('git', [...GIT_ID, ...args], { cwd: dir, env: GIT_ENV, encoding: 'utf8' });
}

/** A real repo with one committed README, so `git status` starts clean. Self-checked. */
export function seedRepo(dir: string, files: Record<string, string | Buffer> = {}): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  writeFileSync(join(dir, 'README.md'), '# fixture\n');
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'seed']);
  const status = git(dir, ['status', '--porcelain', '--untracked-files=all', '--ignored']);
  if (status.trim() !== '') throw new Error(`seedRepo: ${dir} is not clean after seeding:\n${status}`);
}

/** Every path git reports as changed, untracked or ignored, relative to the repo. */
export function dirtyPaths(dir: string): string[] {
  return git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored'])
    .split('\0').filter(Boolean).map((rec) => rec.slice(3));
}

export interface BusLaunchOptions {
  /** Project directory names created (git-initialised) under the root. */
  projects: string[];
  /** Fixture files per project, keyed by project name then relative path. */
  projectFiles?: Record<string, Record<string, string | Buffer>>;
  /** Fixture rc files under HOME. Defaults to `defaultRc()`. */
  rc?: Record<string, string>;
  /** `$SHELL` for the app (plain terminals). Defaults to zsh. */
  shell?: 'zsh' | 'bash';
  /** Default launch argv for a project's first shell; `'claude'` (the mock) by default, `'plain'` for a shell. */
  firstLaunch?: Family | 'plain';
  /** Extra env for the app process. */
  env?: Record<string, string>;
  /** Register the root, then relaunch so every outbox watcher knows the projects. */
  warm?: boolean;
  /** Reuse an existing HOME (for relaunch scenarios); its root must already be registered. */
  reuse?: { home: string; root: string };
  /** No mock shims on PATH (real-agent smoke: the real CLIs must be found). */
  noShims?: boolean;
  /** Replace the generated env entirely after `agentBusBaseEnv` (real-agent smoke). */
  envOverride?: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

export interface BusApp {
  app: ElectronApplication;
  win: Page;
  home: string;
  root: string;
  shims: Record<Family, string>;
  opts: BusLaunchOptions;
  /** Path of a project directory. */
  dir(name: string): string;
  /** Closes the app only (keeps HOME/root for a relaunch). */
  closeOnly(): Promise<void>;
  /** Closes the app and removes HOME and root. */
  close(): Promise<void>;
}

function launchEnv(home: string, opts: BusLaunchOptions, shims: Record<Family, string>): Record<string, string> {
  const shell = shellPath(opts.shell ?? 'zsh');
  let env: NodeJS.ProcessEnv = {
    ...agentBusBaseEnv(home),
    ...(WINDOWS ? {} : { SHELL: shell ?? '/bin/sh' }),
    PATH: `${join(home, 'bin')}${delimiter}${process.env.PATH ?? ''}`,
    METAIDE_TEST_MODE: '1',
    METAIDE_CLAUDE_PERMISSION_MODE: 'bypass',
  };
  const first = opts.firstLaunch ?? 'claude';
  if (first !== 'plain') {
    env.METAIDE_DEFAULT_LAUNCH_FIRST = JSON.stringify({ argv: [shims[first]], env: {} });
    env.METAIDE_DEFAULT_LAUNCH_SUBSEQUENT = JSON.stringify({ argv: [shims[first]], env: {} });
  }
  Object.assign(env, opts.env ?? {});
  if (opts.envOverride) env = opts.envOverride(env);
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));
}

async function startApp(home: string, env: Record<string, string>): Promise<{ app: ElectronApplication; win: Page }> {
  const app = await electron.launch({
    ...(process.env.METAIDE_PACKAGED_APP ? { executablePath: process.env.METAIDE_PACKAGED_APP } : {}),
    args: [...(process.env.METAIDE_PACKAGED_APP ? [] : ['.']), `--user-data-dir=${join(home, 'userData')}`],
    env,
  });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  await win.getByTestId('settings-open').waitFor({ timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1500, 950); });
  return { app, win };
}

export async function launchBus(opts: BusLaunchOptions): Promise<BusApp> {
  return guardedLaunch(async (scope) => {
    const home = opts.reuse?.home ?? scope.tempDir('metaide-bus-home-');
    const root = opts.reuse?.root ?? scope.tempDir('metaide-bus-root-');
    const shims = opts.noShims
      ? { claude: 'claude', codex: 'codex', opencode: 'opencode' }
      : makeAgentShims(home);
    if (!opts.reuse) {
      writeFixtureRc(home, opts.rc ?? defaultRc());
      mkdirSync(join(home, 'fixture-bin'), { recursive: true });
      for (const name of opts.projects) seedRepo(join(root, name), opts.projectFiles?.[name] ?? {});
    }
    const env = launchEnv(home, opts, shims);
    let { app, win } = await startApp(home, env);
    scope.own(app);
    if (!opts.reuse) {
      await invoke(win, 'roots:add', { path: root });
      if (opts.warm) {
        await closeApp(app);
        ({ app, win } = await startApp(home, env));
        scope.own(app);
      }
    }
    const current = { app, win };
    return {
      get app() { return current.app; },
      get win() { return current.win; },
      home, root, shims, opts,
      dir: (name: string) => join(root, name),
      closeOnly: async () => { await closeApp(current.app); },
      close: async () => {
        await closeApp(current.app);
        rmSync(home, { recursive: true, force: true });
        rmSync(root, { recursive: true, force: true });
      },
    } as BusApp;
  }, 110_000);
}

/** Relaunches an app on the same HOME/userData (a metaIDE restart). */
export async function relaunch(prev: BusApp, extra: Partial<BusLaunchOptions> = {}): Promise<BusApp> {
  await prev.closeOnly();
  return launchBus({ ...prev.opts, ...extra, reuse: { home: prev.home, root: prev.root } });
}

/* ───────────────────────── IPC helpers ───────────────────────── */

export async function invoke<T = unknown>(win: Page, channel: string, req?: unknown): Promise<T> {
  return win.evaluate(async ({ c, r }) => (window as unknown as { api: Api }).api.invoke(c, r), { c: channel, r: req }) as Promise<T>;
}

export async function projectIdOf(win: Page, name: string): Promise<number> {
  await expect.poll(async () => {
    const { projects } = await invoke<{ projects: Array<{ name: string }> }>(win, 'projects:list');
    return projects.some((p) => p.name === name);
  }, { timeout: 15_000, message: `project ${name} registered` }).toBe(true);
  const { projects } = await invoke<{ projects: Array<{ id: number; name: string }> }>(win, 'projects:list');
  return projects.find((p) => p.name === name)!.id;
}

/** Opens a project via its sidebar row (spawns its first shell). */
export async function openProjectUi(win: Page, name: string): Promise<void> {
  const row = win.locator('[data-testid="project-row"]').filter({ has: win.getByText(name, { exact: true }) }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click();
  await expect.poll(() => win.title(), { timeout: 10_000 }).toBe(`${name} — MetaLogix IDE`);
  await expect(win.locator('.xterm').first()).toBeVisible({ timeout: 10_000 });
}

/** Widens a PTY so long mock lines never wrap in the snapshot. */
export async function widen(win: Page, projectId: number, shellIndex: number): Promise<void> {
  await invoke(win, 'shells:resize', { projectId, shellIndex, cols: 400, rows: 60 });
}

export async function launchPlainShell(win: Page, projectId: number): Promise<number> {
  const { shellIndex } = await invoke<{ shellIndex: number }>(win, 'shells:launch-plain', { projectId });
  await widen(win, projectId, shellIndex);
  return shellIndex;
}

/** Launch-setting path: metaIDE starts `argv` itself (the spawn decorator adds the agent options). */
export async function launchCliShell(win: Page, projectId: number, argv: string[], profileName = 'e2e'): Promise<number> {
  const { shellIndex } = await invoke<{ shellIndex: number }>(win, 'shells:launch-cli', { projectId, profileName, argv, save: false });
  await widen(win, projectId, shellIndex);
  return shellIndex;
}

export async function killShell(win: Page, projectId: number, shellIndex: number): Promise<void> {
  await invoke(win, 'shells:kill', { projectId, shellIndex });
}

export async function shellOut(win: Page, projectId: number, shellIndex: number): Promise<string> {
  const snap = await invoke<{ output: string }>(win, 'shells:snapshot', { projectId, shellIndex });
  return snap.output;
}

export async function typeLine(win: Page, projectId: number, shellIndex: number, text: string): Promise<void> {
  await invoke(win, 'prompts:paste', { projectId, shellIndex, text, submit: true });
}

export async function waitOut(win: Page, projectId: number, shellIndex: number, pattern: string | RegExp, timeout = 15_000): Promise<string> {
  let last = '';
  await expect.poll(async () => {
    last = await shellOut(win, projectId, shellIndex);
    return typeof pattern === 'string' ? last.includes(pattern) : pattern.test(last);
  }, { timeout, message: `shell ${projectId}:${shellIndex} shows ${String(pattern)}` }).toBe(true).catch((err: unknown) => {
    throw new Error(`${String(err)}\n--- last output of ${projectId}:${shellIndex} ---\n${last.slice(-2500)}`);
  });
  return last;
}

/** Waits until the shell sits at the fixture prompt again (e.g. after an agent exits). */
export async function waitIdleShell(win: Page, projectId: number, shellIndex: number, timeout = 15_000): Promise<void> {
  await waitOut(win, projectId, shellIndex, /(E2EZSH%|E2EBASH\$)(\s|\x1b?\[\?\d+[hl])*$/, timeout);
}

/** Types `line` and waits for one more `<prefix> …` line than before; returns that new line's rest. */
export async function typeAndCapture(win: Page, projectId: number, shellIndex: number, line: string, prefix: string, timeout = 15_000): Promise<string> {
  const count = (out: string): string[] => out.split(/\r?\n/).filter((l) => l.startsWith(`${prefix} `));
  const before = count(await shellOut(win, projectId, shellIndex)).length;
  await typeLine(win, projectId, shellIndex, line);
  let lines: string[] = [];
  await expect.poll(async () => { lines = count(await shellOut(win, projectId, shellIndex)); return lines.length; }, { timeout, message: `${prefix} after ${line}` }).toBeGreaterThan(before);
  return lines[before]!.slice(prefix.length + 1);
}

/** Waits for the fixture prompt (the user's rc ran) in a zsh or bash plain shell. */
export async function waitPrompt(win: Page, projectId: number, shellIndex: number): Promise<void> {
  await waitOut(win, projectId, shellIndex, new RegExp(`${ZSH_PROMPT_SHOWN.replace('$', '\\$')}|${BASH_PROMPT_SHOWN.replace('$', '\\$')}`), 20_000);
}

function busBlocks(out: string): string[] {
  const lines = out.split(/\r?\n/);
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('BUS-INSTRUCTIONS-BEGIN')) {
      const body: string[] = [];
      for (i += 1; i < lines.length && !lines[i]!.startsWith('BUS-INSTRUCTIONS-END'); i++) body.push(lines[i]!);
      blocks.push(`BUS-INSTRUCTIONS ${body.join('\n')}`);
      continue;
    }
    if (/^BUS-(RESULT|ERROR|REFUSED|TOOLS|ENV|ALLOW) /.test(line)) {
      const body = [line];
      while (i + 1 < lines.length && !/^> ?/.test(lines[i + 1]!) && !/^BUS-/.test(lines[i + 1]!)) body.push(lines[++i]!);
      blocks.push(body.join('\n').trimEnd());
    }
  }
  return blocks;
}

/** True once the mock printed its next `> ` prompt (its reply is complete). */
const idle = (out: string): boolean => /(^|\n)>$/.test(out.trimEnd());

/**
 * Sends one `/bus-*` command to a running mock agent and returns its reply block (e.g. `BUS-RESULT sent (id …)`,
 * multi-line for read_chat, `BUS-INSTRUCTIONS <text>` for instructions).
 */
export async function bus(win: Page, projectId: number, shellIndex: number, command: string, timeout = 15_000): Promise<string> {
  const before = busBlocks(await shellOut(win, projectId, shellIndex)).length;
  await typeLine(win, projectId, shellIndex, command);
  let blocks: string[] = [];
  await expect.poll(async () => {
    const out = await shellOut(win, projectId, shellIndex);
    blocks = busBlocks(out);
    return blocks.length > before && idle(out);
  }, { timeout, message: `reply to ${command} in ${projectId}:${shellIndex}` }).toBe(true);
  return blocks[before]!;
}

/** Reads a variable from a plain shell by printing it between unique markers. */
export async function shellVar(win: Page, projectId: number, shellIndex: number, name: string): Promise<string> {
  const tag = `V${Math.random().toString(36).slice(2, 8)}`;
  await typeLine(win, projectId, shellIndex, `printf '%s=<%s>\\n' ${tag} "\${${name}-}"`);
  const out = await waitOut(win, projectId, shellIndex, new RegExp(`^${tag}=<([^>]*)>`, 'm'));
  return new RegExp(`^${tag}=<([^>]*)>`, 'm').exec(out)![1]!;
}

/** `type <name>` classification in a plain shell: function, alias, file or none. */
export async function commandKind(win: Page, projectId: number, shellIndex: number, name: string): Promise<string> {
  const tag = `K${Math.random().toString(36).slice(2, 8)}`;
  await typeLine(win, projectId, shellIndex, `if typeset -f ${name} >/dev/null 2>&1; then printf '%s=<function>\\n' ${tag}; elif alias ${name} >/dev/null 2>&1; then printf '%s=<alias>\\n' ${tag}; elif command -v ${name} >/dev/null 2>&1; then printf '%s=<file>\\n' ${tag}; else printf '%s=<none>\\n' ${tag}; fi`);
  const out = await waitOut(win, projectId, shellIndex, new RegExp(`^${tag}=<(\\w+)>`, 'm'));
  return new RegExp(`^${tag}=<(\\w+)>`, 'm').exec(out)![1]!;
}

/** Resolves `<name>` on the shell's PATH (ignoring shell functions); specs assert it is the mock shim before typing an agent name. */
export async function resolvedCommand(win: Page, projectId: number, shellIndex: number, name: string): Promise<string> {
  const tag = `C${Math.random().toString(36).slice(2, 8)}`;
  await typeLine(win, projectId, shellIndex, `printf '%s=<%s>\\n' ${tag} "$(/bin/sh -c 'command -v ${name}')"`);
  const out = await waitOut(win, projectId, shellIndex, new RegExp(`^${tag}=<([^>]*)>`, 'm'));
  return new RegExp(`^${tag}=<([^>]*)>`, 'm').exec(out)![1]!;
}

/* ───────────────────────── chat / intent ───────────────────────── */

export interface ChatEntryLite { id: string; from: { agent: string; shell: number; device: string }; to: Array<{ agent?: string; shell?: number }>; body: string; reply_in?: string }

export async function chatList(win: Page, projectId: number, limit = 200): Promise<ChatEntryLite[]> {
  return (await invoke<{ entries: ChatEntryLite[] }>(win, 'chat:list', { projectId, limit })).entries;
}

export async function waitChat(win: Page, projectId: number, body: string): Promise<ChatEntryLite> {
  let found: ChatEntryLite | undefined;
  await expect.poll(async () => {
    found = (await chatList(win, projectId)).find((e) => e.body === body);
    return Boolean(found);
  }, { timeout: 10_000, message: `chat entry "${body}"` }).toBe(true);
  return found!;
}

export async function intentList(win: Page, projectId: number): Promise<Array<{ agent: string; shell: number; text: string }>> {
  return (await invoke<{ updates: Array<{ agent: string; shell: number; text: string }> }>(win, 'intent:list', { projectId })).updates;
}

/** Opens the Agents pane with its shortcut (mod+J), as a user does. Needs a selected project. */
export async function openAgentsPane(win: Page): Promise<void> {
  const dock = win.getByTestId('agents-dock');
  if (await dock.isVisible().catch(() => false)) return;
  await win.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j');
  await expect(dock).toBeVisible({ timeout: 10_000 });
}

/* ───────────────────────── direct MCP calls ───────────────────────── */

export interface HttpReply { status: number; headers: Record<string, string | string[] | undefined>; body: string; json?: unknown }

/** Raw POST with full header control (node:http, so Host/Origin can be forged). */
export function rawPost(url: string, body: string, headers: Record<string, string>, method = 'POST', host?: string): Promise<HttpReply> {
  const u = new URL(url);
  return new Promise((resolveReply, reject) => {
    const req = request({
      host: host ?? u.hostname, port: u.port, path: u.pathname, method,
      headers: { 'content-length': String(Buffer.byteLength(body)), ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { text += c; });
      res.on('end', () => {
        let json: unknown;
        try {
          const ct = String(res.headers['content-type'] ?? '');
          if (ct.startsWith('text/event-stream')) {
            const data = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean);
            json = data.length ? JSON.parse(data[data.length - 1]!) : undefined;
          } else json = text ? JSON.parse(text) : undefined;
        } catch { json = undefined; }
        resolveReply({ status: res.statusCode ?? 0, headers: res.headers, body: text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'e2e', version: '0.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

/** A modern (2026-07-28) MCP request as Claude/opencode send it. */
export async function mcp(baseUrl: string, family: Family, token: string | null, method: string, params: Record<string, unknown> = {}, extraHeaders: Record<string, string> = {}): Promise<HttpReply> {
  const headers: Record<string, string> = {
    'content-type': 'application/json', accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2026-07-28', 'mcp-method': method,
    ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
    ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
    ...extraHeaders,
  };
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: MODERN_META } });
  return rawPost(`${baseUrl}/${family}`, body, headers);
}

export function callText(reply: HttpReply): { text: string; isError: boolean } {
  const result = (reply.json as { result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean } } | undefined)?.result;
  return { text: (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n'), isError: result?.isError === true };
}

/* ───────────────────────── filesystem snapshots ───────────────────────── */

/** path → sha256 (files) or `dir` for every entry under `root` (missing root → empty). */
export function treeHash(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string): void => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = statSync(abs, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) { out.set(r, 'dir'); walk(abs, r); } else out.set(r, `${createHash('sha256').update(readFileSync(abs)).digest('hex')}:${st.mode.toString(8)}`);
    }
  };
  if (existsSync(root) && statSync(root).isDirectory()) walk(root, '');
  else if (existsSync(root)) out.set('', createHash('sha256').update(readFileSync(root)).digest('hex'));
  return out;
}

export function treeDiff(a: Map<string, string>, b: Map<string, string>): string[] {
  const diffs: string[] = [];
  for (const [k, v] of a) if (b.get(k) !== v) diffs.push(b.has(k) ? `changed ${k}` : `removed ${k}`);
  for (const k of b.keys()) if (!a.has(k)) diffs.push(`added ${k}`);
  return diffs;
}

/** Concatenated electron-log main log(s) under HOME (userData/logs or ~/.config/<app>/logs). */
export function mainLog(home: string): string {
  const hits: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) return;
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const st = statSync(abs, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) { if (name !== 'node_modules' && name !== 'Cache' && name !== 'GPUCache') walk(abs, depth + 1); } else if (/^main(\.old)?\.log$/.test(name)) hits.push(readFileSync(abs, 'utf8'));
    }
  };
  walk(home, 0);
  return hits.join('\n');
}

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** The nudge metaIDE used to type into agent shells (removed from the app before this feature landed). */
export const NUDGE_MARKERS = ['metaIDE just updated the "metaIDE chat bus" section', 'Please re-read that section', '# metaide-chat-bus@'];

export function nudgeHits(output: string): string[] {
  return NUDGE_MARKERS.filter((m) => output.includes(m));
}

/**
 * Sends a modern MCP request and resolves as soon as the response HEADERS arrive (a long-lived stream
 * counts as answered), or with `null` after `withinMs`. The request is aborted either way.
 */
export function headersWithin(baseUrl: string, family: Family, token: string, method: string, params: Record<string, unknown>, withinMs: number): Promise<{ status: number; contentType: string } | null> {
  const u = new URL(`${baseUrl}/${family}`);
  const body = JSON.stringify({ jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: MODERN_META } });
  return new Promise((resolveIt) => {
    const req = request({
      host: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28',
        'mcp-method': method, authorization: `Bearer ${token}`, 'content-length': String(Buffer.byteLength(body)),
      },
    }, (res) => { clearTimeout(timer); resolveIt({ status: res.statusCode ?? 0, contentType: String(res.headers['content-type'] ?? '') }); req.destroy(); });
    const timer = setTimeout(() => { resolveIt(null); req.destroy(); }, withinMs);
    req.on('error', () => undefined);
    req.end(body);
  });
}
