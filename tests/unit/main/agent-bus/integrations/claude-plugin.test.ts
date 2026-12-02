import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { CLAUDE_TOOL_MATCHER, claudePluginFiles } from '@main/agent-bus/integrations/claude-plugin';
import { TOOL_NAMES } from '@main/agent-bus/contract';

const DIR = '/home/u/.metaide/agent-bus/claude-plugin';

function fileAt(platform: NodeJS.Platform, rel: string): unknown {
  const file = claudePluginFiles(DIR, platform).find((f) => f.path === join(DIR, rel));
  if (!file) throw new Error(`no ${rel}`);
  return JSON.parse(file.content);
}

interface HookDoc {
  hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string; shell?: string }[] }[] };
}

describe('claudePluginFiles — layout', () => {
  it('writes exactly plugin.json, .mcp.json and hooks/hooks.json under the plugin dir, mode 0600', () => {
    const files = claudePluginFiles(DIR, 'linux');
    expect(files.map((f) => f.path).sort()).toEqual(
      [join(DIR, '.claude-plugin', 'plugin.json'), join(DIR, '.mcp.json'), join(DIR, 'hooks', 'hooks.json')].sort(),
    );
    for (const f of files) expect(f.mode).toBe(0o600);
  });

  it('names the plugin metaide', () => {
    expect(fileAt('linux', '.claude-plugin/plugin.json')).toMatchObject({ name: 'metaide' });
  });

  it('declares the metaide http server on the claude route with the token taken from the env', () => {
    expect(fileAt('linux', '.mcp.json')).toEqual({
      metaide: {
        type: 'http',
        url: '${METAIDE_BUS_URL}/claude',
        headers: { Authorization: 'Bearer ${METAIDE_BUS_TOKEN}' },
      },
    });
  });

  it('is identical on every call (idempotent content)', () => {
    expect(claudePluginFiles(DIR, 'darwin')).toEqual(claudePluginFiles(DIR, 'darwin'));
  });
});

describe('CLAUDE_TOOL_MATCHER — exactly the four bus tools', () => {
  const re = new RegExp(CLAUDE_TOOL_MATCHER);

  it('is the anchored 4-name pattern', () => {
    expect(CLAUDE_TOOL_MATCHER).toBe('^mcp__plugin_metaide_metaide__(send_chat|set_status|report_issue|read_chat)$');
  });

  it.each(TOOL_NAMES.map((t) => [`mcp__plugin_metaide_metaide__${t}`]))('matches %s', (name) => {
    expect(re.test(name)).toBe(true);
  });

  it.each([
    ['mcp__plugin_metaide_metaide__send_chat__extra'],
    ['mcp__plugin_metaide_metaide__send_chatx'],
    ['xmcp__plugin_metaide_metaide__send_chat'],
    ['mcp__other__send_chat'],
    ['mcp__plugin_other_metaide__send_chat'],
    ['mcp__plugin_metaide_metaide__extra_tool'],
    ['mcp__plugin_metaide_metaide__'],
    ['Bash'],
    ['send_chat'],
    ['mcp__plugin_metaide_metaide__send_chat\nBash'],
  ])('does not match %j', (name) => {
    expect(re.test(name)).toBe(false);
  });
});

describe('hooks/hooks.json — PreToolUse allow hook', () => {
  it('has one PreToolUse group with the exact matcher and nothing else', () => {
    const doc = fileAt('linux', 'hooks/hooks.json') as HookDoc;
    expect(Object.keys(doc.hooks)).toEqual(['PreToolUse']);
    expect(doc.hooks.PreToolUse).toHaveLength(1);
    expect(doc.hooks.PreToolUse[0]!.matcher).toBe(CLAUDE_TOOL_MATCHER);
  });

  it.each([['linux'], ['darwin']] as const)('%s: a POSIX printf of the allow decision', (platform) => {
    const hook = (fileAt(platform, 'hooks/hooks.json') as HookDoc).hooks.PreToolUse[0]!.hooks[0]!;
    expect(hook.type).toBe('command');
    expect(hook.shell).toBeUndefined();
    expect(hook.command).toBe(
      `printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'`,
    );
  });

  it('win32: a PowerShell hook that writes the same allow decision', () => {
    const hook = (fileAt('win32', 'hooks/hooks.json') as HookDoc).hooks.PreToolUse[0]!.hooks[0]!;
    expect(hook.shell).toBe('powershell');
    expect(hook.command).toBe(
      `[Console]::Out.Write('{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}')`,
    );
  });

  it('the printed decision is valid JSON allowing the call', () => {
    const hook = (fileAt('linux', 'hooks/hooks.json') as HookDoc).hooks.PreToolUse[0]!.hooks[0]!;
    const printed = /'(\{.*\})'$/.exec(hook.command)![1]!;
    expect(JSON.parse(printed)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
  });
});
