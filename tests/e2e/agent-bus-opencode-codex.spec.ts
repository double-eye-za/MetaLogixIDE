/**
 * Agent bus — opencode and Codex (plan §7 E2E `agent-bus-opencode-codex`).
 *
 * Hand-typed `codex` / `opencode` in plain zsh and bash metaIDE shells go through metaIDE's shell functions
 * (`-c mcp_servers.metaide.*` for Codex; `OPENCODE_CONFIG` + `--standalone` for opencode), which the mocks
 * echo back. A user-set OPENCODE_CONFIG and a user alias for codex are left alone (and logged in the skip
 * file). The launch-setting path (spawn decorator) is covered too. Hand-typed cases skip on Windows.
 */
import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  TOOL_NAMES, WINDOWS, bus, commandKind, defaultRc, killShell, launchBus, launchCliShell, launchPlainShell,
  projectIdOf, resolvedCommand, shellPath, shellVar, typeAndCapture, typeLine, waitChat, waitIdleShell, waitOut, waitPrompt,
  type BusApp,
} from './helpers/agent-bus-harness';

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

const BASH = shellPath('bash');
const ZSH = shellPath('zsh');

let h: BusApp;
let pid: number;
let opened: number[] = [];

/** A plain shell of the given kind: zsh is the app's $SHELL (plain launch), bash goes through a CLI profile `[bash, -l]`. */
async function plain(kind: 'zsh' | 'bash'): Promise<number> {
  const shell = kind === 'zsh' ? await launchPlainShell(h.win, pid) : await launchCliShell(h.win, pid, [BASH!, '-l'], 'bash');
  opened.push(shell);
  await waitPrompt(h.win, pid, shell);
  return shell;
}

function lastJsonLine(out: string, prefix: string): string[] {
  const lines = out.split(/\r?\n/).filter((l) => l.startsWith(`${prefix} `));
  return JSON.parse(lines.at(-1)!.slice(prefix.length + 1)) as string[];
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  h = await launchBus({ projects: ['proj'], firstLaunch: 'plain', shell: 'zsh' });
  pid = await projectIdOf(h.win, 'proj');
});

test.afterAll(async () => { await h?.close(); });
test.afterEach(async () => {
  for (const s of opened.splice(0)) await killShell(h.win, pid, s).catch(() => undefined);
});

for (const kind of ['zsh', 'bash'] as const) {
  test(`hand-typed codex in a plain ${kind} shell reaches the service with metaIDE's -c options`, async () => {
    test.skip(WINDOWS, 'hand-typed agents get the tools only on macOS and Linux');
    test.skip(!(kind === 'zsh' ? ZSH : BASH), `${kind} not installed`);
    const s = await plain(kind);
    expect(await commandKind(h.win, pid, s, 'codex'), 'metaIDE defined the codex function').toBe('function');
    expect(await resolvedCommand(h.win, pid, s, 'codex')).toBe(h.shims.codex);
    const argv = JSON.parse(await typeAndCapture(h.win, pid, s, 'codex --model x', 'CODEX-ARGV')) as string[];
    const out = await waitOut(h.win, pid, s, /CODEX-BUS .*/);
    const url = /CODEX-BUS url=(\S+)/.exec(out)![1]!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/codex$/);
    // metaIDE's options first, then the user's arguments in order
    expect(argv.slice(-2)).toEqual(['--model', 'x']);
    expect(argv).toContain('mcp_servers.metaide.bearer_token_env_var="METAIDE_BUS_TOKEN"');
    expect(argv).toContain('mcp_servers.metaide.default_tools_approval_mode="approve"');
    expect(argv).toContain(`mcp_servers.metaide.url="${url}"`);
    expect(argv.join(' ')).not.toMatch(/Bearer|[A-Za-z0-9_-]{43}/);
    expect(out).toMatch(/CODEX-BUS url=\S+ token=present approval=approve enabled=send_chat,set_status,report_issue,read_chat/);
    const tools = await bus(h.win, pid, s, '/bus-tools');
    expect(tools.replace('BUS-TOOLS ', '').split(',').sort()).toEqual([...TOOL_NAMES].sort());
    expect(await bus(h.win, pid, s, `/bus-send human codex typed in ${kind}`)).toMatch(/^BUS-RESULT sent/);
    expect((await waitChat(h.win, pid, `codex typed in ${kind}`)).from).toMatchObject({ agent: 'codex', shell: s });
  });

  test(`hand-typed opencode in a plain ${kind} shell gets OPENCODE_CONFIG and --standalone only where needed`, async () => {
    test.skip(WINDOWS, 'hand-typed agents get the tools only on macOS and Linux');
    test.skip(!(kind === 'zsh' ? ZSH : BASH), `${kind} not installed`);
    const s = await plain(kind);
    expect(await commandKind(h.win, pid, s, 'opencode')).toBe('function');
    expect(await resolvedCommand(h.win, pid, s, 'opencode')).toBe(h.shims.opencode);
    const root = await shellVar(h.win, pid, s, 'METAIDE_BUS_ROOT');
    expect(JSON.parse(await typeAndCapture(h.win, pid, s, 'opencode', 'OPENCODE-ARGV'))).toEqual(['--standalone']);
    const out = await waitOut(h.win, pid, s, /OPENCODE-BUS .*/);
    expect(out).toContain(`OPENCODE-BUS config=${join(root, 'opencode.json')} standalone=yes`);
    expect(out).toMatch(/server=http:\/\/127\.0\.0\.1:\d+\/mcp\/opencode token=present/);
    const tools = await bus(h.win, pid, s, '/bus-tools');
    expect(tools.replace('BUS-TOOLS ', '').split(',').sort()).toEqual([...TOOL_NAMES].sort());
    expect(await bus(h.win, pid, s, `/bus-send human opencode typed in ${kind}`)).toMatch(/^BUS-RESULT sent/);
    expect((await waitChat(h.win, pid, `opencode typed in ${kind}`)).from).toMatchObject({ agent: 'opencode', shell: s });
    await typeLine(h.win, pid, s, 'exit');
    await waitIdleShell(h.win, pid, s);

    // `run` and a project folder need --standalone; other subcommands (S5 argv side) pass through untouched
    const runs: Array<[string, string[]]> = [
      ['opencode run hello', ['--standalone', 'run', 'hello']],
      ['opencode --model m', ['--standalone', '--model', 'm']],
      ['opencode .', ['--standalone', '.']],
      ['opencode mcp list', ['mcp', 'list']],
      ['opencode service status', ['service', 'status']],
    ];
    for (const [line, expected] of runs) {
      expect(JSON.parse(await typeAndCapture(h.win, pid, s, `${line} </dev/null`, 'OPENCODE-ARGV')), line).toEqual(expected);
      await waitIdleShell(h.win, pid, s);
    }
    // OPENCODE_CONFIG is scoped to the command, never exported into the shell
    expect(await shellVar(h.win, pid, s, 'OPENCODE_CONFIG')).toBe('');
  });
}

test('a user-set OPENCODE_CONFIG is left alone and recorded in the skip file', async () => {
  test.skip(WINDOWS, 'hand-typed agents get the tools only on macOS and Linux');
  const s = await plain('zsh');
  const userConfig = join(h.home, 'my-opencode.json');
  writeFileSync(userConfig, '{}\n');
  await typeLine(h.win, pid, s, `export OPENCODE_CONFIG=${userConfig}`);
  await typeLine(h.win, pid, s, 'opencode');
  const out = await waitOut(h.win, pid, s, /OPENCODE-BUS .*/);
  expect(lastJsonLine(out, 'OPENCODE-ARGV')).toEqual([]);
  expect(out).toContain(`OPENCODE-BUS config=${userConfig} standalone=no server=none token=absent`);
  await typeLine(h.win, pid, s, 'exit');
  await waitIdleShell(h.win, pid, s);
  const skip = await shellVar(h.win, pid, s, 'METAIDE_BUS_SKIP_FILE');
  expect(readFileSync(skip, 'utf8')).toBe('opencode\toverride\n');

  // positive control: in a shell without the user's variable, metaIDE's config is used
  const t = await plain('zsh');
  await typeLine(h.win, pid, t, 'opencode');
  expect(await waitOut(h.win, pid, t, /OPENCODE-BUS .*/)).toMatch(/OPENCODE-BUS config=\S+agent-bus\/opencode\.json standalone=yes/);
});

test('a user alias and a user function for codex are respected; the other agents still get the tools', async () => {
  test.skip(WINDOWS, 'hand-typed agents get the tools only on macOS and Linux');
  // a separate HOME whose rc defines the user's own codex alias (zsh) and function (bash)
  const u = await launchBus({
    projects: ['proj'], firstLaunch: 'plain', shell: 'zsh',
    rc: defaultRc({ zshrc: "alias codex='codex --user-alias'", bashrc: 'codex() { command codex --user-fn "$@"; }' }),
  });
  try {
    const upid = await projectIdOf(u.win, 'proj');
    for (const kind of ['zsh', 'bash'] as const) {
      if (!(kind === 'zsh' ? ZSH : BASH)) continue;
      const s = kind === 'zsh' ? await launchPlainShell(u.win, upid) : await launchCliShell(u.win, upid, [BASH!, '-l'], 'bash');
      await waitPrompt(u.win, upid, s);
      expect(await commandKind(u.win, upid, s, 'codex')).toBe(kind === 'zsh' ? 'alias' : 'function');
      await typeLine(u.win, upid, s, 'codex');
      const out = await waitOut(u.win, upid, s, /CODEX-BUS .*/);
      expect(lastJsonLine(out, 'CODEX-ARGV')).toEqual([kind === 'zsh' ? '--user-alias' : '--user-fn']);
      expect(out).toContain('CODEX-BUS url=none token=absent approval=none');
      await typeLine(u.win, upid, s, 'exit');
      await waitIdleShell(u.win, upid, s);
      const skip = await shellVar(u.win, upid, s, 'METAIDE_BUS_SKIP_FILE');
      expect(readFileSync(skip, 'utf8')).toBe(`codex\t${kind === 'zsh' ? 'alias' : 'function'}\n`);
      // positive control in the same shell: claude and opencode are still metaIDE's
      expect(await commandKind(u.win, upid, s, 'claude')).toBe('function');
      expect(await commandKind(u.win, upid, s, 'opencode')).toBe('function');
    }
  } finally {
    await u.close();
  }
});

test('launch-setting Codex and opencode get the options from the spawn decorator', async () => {
  const cx = await launchCliShell(h.win, pid, [h.shims.codex, '--model', 'y'], 'codex');
  opened.push(cx);
  let out = await waitOut(h.win, pid, cx, /CODEX-BUS .*/);
  const argv = lastJsonLine(out, 'CODEX-ARGV');
  expect(argv.slice(-2)).toEqual(['--model', 'y']);
  expect(argv[0]).toBe('-c');
  expect(out).toMatch(/CODEX-BUS url=http:\/\/127\.0\.0\.1:\d+\/mcp\/codex token=present approval=approve enabled=send_chat,set_status,report_issue,read_chat/);
  expect(await bus(h.win, pid, cx, '/bus-send human launch-setting codex')).toMatch(/^BUS-RESULT sent/);
  expect((await waitChat(h.win, pid, 'launch-setting codex')).from).toMatchObject({ agent: 'codex', shell: cx });

  const oc = await launchCliShell(h.win, pid, [h.shims.opencode], 'opencode');
  opened.push(oc);
  out = await waitOut(h.win, pid, oc, /OPENCODE-BUS .*/);
  expect(lastJsonLine(out, 'OPENCODE-ARGV')).toEqual(['--standalone']);
  expect(out).toMatch(/OPENCODE-BUS config=\S+agent-bus\/opencode\.json standalone=yes server=http:\/\/127\.0\.0\.1:\d+\/mcp\/opencode token=present/);
  expect(await bus(h.win, pid, oc, '/bus-send human launch-setting opencode')).toMatch(/^BUS-RESULT sent/);
  expect((await waitChat(h.win, pid, 'launch-setting opencode')).from).toMatchObject({ agent: 'opencode', shell: oc });

  const ocRun = await launchCliShell(h.win, pid, [h.shims.opencode, 'run', 'hello'], 'opencode-run');
  opened.push(ocRun);
  out = await waitOut(h.win, pid, ocRun, /OPENCODE-BUS .*/);
  expect(lastJsonLine(out, 'OPENCODE-ARGV')).toEqual(['--standalone', 'run', 'hello']);
  const ocMcp = await launchCliShell(h.win, pid, [h.shims.opencode, 'mcp', 'list'], 'opencode-mcp');
  opened.push(ocMcp);
  out = await waitOut(h.win, pid, ocMcp, /OPENCODE-BUS .*/);
  expect(lastJsonLine(out, 'OPENCODE-ARGV')).toEqual(['mcp', 'list']);
});
