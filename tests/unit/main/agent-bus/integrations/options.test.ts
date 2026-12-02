import { describe, expect, it } from 'vitest';
import { optionsFor } from '@main/agent-bus/integrations/options';
import { busPaths, type AgentOptionsContext } from '@main/agent-bus/contract';

const paths = busPaths('/home/u');
const BASE = 'http://127.0.0.1:4321/mcp';

function ctx(env: Record<string, string | undefined> = {}, platform: NodeJS.Platform = 'linux'): AgentOptionsContext {
  return { paths, baseUrl: BASE, platform, env };
}

describe('optionsFor — claude', () => {
  it('adds --plugin-dir <root>/claude-plugin and no env', () => {
    expect(optionsFor('claude', ctx())).toEqual({ args: ['--plugin-dir', '/home/u/.metaide/agent-bus/claude-plugin'], env: {} });
  });

  it('is the same on Windows (launch setting is the only path there)', () => {
    expect(optionsFor('claude', ctx({}, 'win32'))!.args).toEqual(['--plugin-dir', paths.claudePlugin]);
  });
});

describe('optionsFor — codex', () => {
  it('adds the -c list with the literal base URL and no env', () => {
    const opts = optionsFor('codex', ctx())!;
    expect(opts.env).toEqual({});
    expect(opts.args).toHaveLength(8);
    expect(opts.args[1]).toBe('mcp_servers.metaide.url="http://127.0.0.1:4321/mcp/codex"');
  });

  it('ignores OPENCODE_CONFIG', () => {
    expect(optionsFor('codex', ctx({ OPENCODE_CONFIG: '/x.json' }))).not.toBeNull();
  });
});

describe('optionsFor — opencode', () => {
  it('sets OPENCODE_CONFIG to the private config and adds no argv-independent args', () => {
    expect(optionsFor('opencode', ctx())).toEqual({ args: [], env: { OPENCODE_CONFIG: '/home/u/.metaide/agent-bus/opencode.json' } });
  });

  it('returns null when the user already set OPENCODE_CONFIG', () => {
    expect(optionsFor('opencode', ctx({ OPENCODE_CONFIG: '/home/u/my-opencode.json' }))).toBeNull();
  });

  it.each([[undefined], ['']])('treats OPENCODE_CONFIG=%j as unset', (value) => {
    expect(optionsFor('opencode', ctx({ OPENCODE_CONFIG: value }))).not.toBeNull();
  });
});

describe('optionsFor — returns fresh objects', () => {
  it('a caller mutating the result does not affect the next call', () => {
    const first = optionsFor('claude', ctx())!;
    first.args.push('--evil');
    first.env.X = '1';
    expect(optionsFor('claude', ctx())).toEqual({ args: ['--plugin-dir', paths.claudePlugin], env: {} });
  });
});
