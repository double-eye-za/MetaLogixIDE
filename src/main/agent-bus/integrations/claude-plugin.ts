/**
 * Generates the private Claude Code plugin metaIDE passes with `--plugin-dir`: a plugin named
 * `metaide` whose `.mcp.json` points at the bus's Claude route, and a PreToolUse hook that
 * pre-approves exactly the four bus tools. The URL and token are `${}` env references that Claude
 * expands at load time, so no file ever holds a token. Pure; no I/O.
 */
import { join } from 'node:path';
import { BUS_ENV, SERVER_NAME, TOOL_NAMES, familyUrl, type BusFile } from '../contract';

const FILE_MODE = 0o600;

/** Anchored PreToolUse matcher for the four bus tools as Claude names a plugin's MCP tools. */
export const CLAUDE_TOOL_MATCHER = `^mcp__plugin_${SERVER_NAME}_${SERVER_NAME}__(${TOOL_NAMES.join('|')})$`;

const ALLOW_DECISION = JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
});

interface AllowHook {
  type: 'command';
  command: string;
  shell?: 'powershell';
}

function allowHook(platform: NodeJS.Platform): AllowHook {
  if (platform === 'win32') {
    return { type: 'command', command: `[Console]::Out.Write('${ALLOW_DECISION}')`, shell: 'powershell' };
  }
  return { type: 'command', command: `printf '%s' '${ALLOW_DECISION}'` };
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** The plugin's three files under `pluginDir`; the hook command is PowerShell on Windows, `printf` elsewhere. */
export function claudePluginFiles(pluginDir: string, platform: NodeJS.Platform): BusFile[] {
  const server = {
    type: 'http',
    url: familyUrl(`\${${BUS_ENV.url}}`, 'claude'),
    headers: { Authorization: `Bearer \${${BUS_ENV.token}}` },
  };
  const hooks = { hooks: { PreToolUse: [{ matcher: CLAUDE_TOOL_MATCHER, hooks: [allowHook(platform)] }] } };
  const manifest = { name: SERVER_NAME, version: '1.0.0', description: 'metaIDE chat tools (send_chat, set_status, report_issue, read_chat)' };
  return [
    { path: join(pluginDir, '.claude-plugin', 'plugin.json'), content: json(manifest), mode: FILE_MODE },
    { path: join(pluginDir, '.mcp.json'), content: json({ [SERVER_NAME]: server }), mode: FILE_MODE },
    { path: join(pluginDir, 'hooks', 'hooks.json'), content: json(hooks), mode: FILE_MODE },
  ];
}
