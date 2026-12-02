import { describe, expect, it } from 'vitest';
import { codexArgs } from '@main/agent-bus/integrations/codex-args';

describe('codexArgs', () => {
  it('is the exact -c list from the spike, with the literal codex route', () => {
    expect(codexArgs('http://127.0.0.1:4321/mcp')).toEqual([
      '-c', 'mcp_servers.metaide.url="http://127.0.0.1:4321/mcp/codex"',
      '-c', 'mcp_servers.metaide.bearer_token_env_var="METAIDE_BUS_TOKEN"',
      '-c', 'mcp_servers.metaide.enabled_tools=["send_chat","set_status","report_issue","read_chat"]',
      '-c', 'mcp_servers.metaide.default_tools_approval_mode="approve"',
    ]);
  });

  it('never carries a token value, only the env var name', () => {
    const args = codexArgs('http://127.0.0.1:1/mcp').join(' ');
    expect(args).not.toMatch(/Bearer/);
    expect(args).toContain('bearer_token_env_var="METAIDE_BUS_TOKEN"');
  });

  it('pre-approves only the four bus tools', () => {
    const enabled = codexArgs('http://x/mcp').find((a) => a.includes('enabled_tools'))!;
    const list = JSON.parse(enabled.slice(enabled.indexOf('=') + 1)) as string[];
    expect(list).toEqual(['send_chat', 'set_status', 'report_issue', 'read_chat']);
  });
});
