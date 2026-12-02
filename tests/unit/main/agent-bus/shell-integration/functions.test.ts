import { describe, expect, it } from 'vitest';
import { agentFunctions, AGENT_FUNCTION_NAMES, type ShellDialect } from '@main/agent-bus/shell-integration/functions';
import { OPENCODE_PASSTHROUGH_SUBCOMMANDS } from '@main/agent-bus/contract';

const DIALECTS: ShellDialect[] = ['zsh', 'bash'];

/** The text between `function <name> {` and the matching closing line `  }`. */
function body(script: string, name: string): string {
  const start = script.indexOf(`function ${name} {`);
  expect(start, `function ${name} defined`).toBeGreaterThanOrEqual(0);
  const end = script.indexOf('\n  }\n', start);
  expect(end).toBeGreaterThan(start);
  return script.slice(start, end);
}

/** Removes single- and double-quoted strings (with backslash escapes inside double quotes). */
function stripQuoted(text: string): string {
  return text.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'Q');
}

describe('agentFunctions', () => {
  it('names exactly the three agents', () => {
    expect([...AGENT_FUNCTION_NAMES]).toEqual(['claude', 'codex', 'opencode']);
  });

  describe.each(DIALECTS)('%s', (dialect) => {
    const script = agentFunctions(dialect);

    it.each(['claude', 'codex', 'opencode'])('defines %s only when no alias or function of that name exists', (name) => {
      const aliasProbe = `if alias ${name} >/dev/null 2>&1; then`;
      const fnProbe = dialect === 'zsh'
        ? `elif typeset -f ${name} >/dev/null 2>&1; then`
        : `elif declare -F ${name} >/dev/null 2>&1; then`;
      const a = script.indexOf(aliasProbe);
      const f = script.indexOf(fnProbe, a);
      const def = script.indexOf(`function ${name} {`, f);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(f).toBeGreaterThan(a);
      expect(script.slice(f, def)).toContain('\nelse\n');
      expect(def).toBeGreaterThan(f);
    });

    it.each(['claude', 'codex', 'opencode'])('records a skipped %s as alias or function in the skip file', (name) => {
      const redirect = dialect === 'zsh' ? '>>|' : '>>';
      const line = (reason: string): string =>
        `[ -z "\${METAIDE_BUS_SKIP_FILE-}" ] || printf '%s\\t%s\\n' ${name} ${reason} 2>/dev/null ${redirect} "$METAIDE_BUS_SKIP_FILE"`;
      const aliasAt = script.indexOf(`if alias ${name} `);
      const fnAt = script.indexOf(`typeset -f ${name} `) + script.indexOf(`declare -F ${name} `) + 1;
      expect(script.indexOf(line('alias'))).toBeGreaterThan(aliasAt);
      expect(script.indexOf(line('alias'))).toBeLessThan(fnAt);
      expect(script.indexOf(line('function'))).toBeGreaterThan(fnAt);
    });

    it('uses no redirect operator another dialect would misread', () => {
      if (dialect === 'bash') expect(script).not.toContain('>>|');
      else expect(script).not.toMatch(/>> /);
    });

    it.each(['claude', 'codex', 'opencode'])('%s runs the real binary unchanged without a token', (name) => {
      const b = body(script, name);
      expect(b).toContain('if [ -n "${METAIDE_BUS_TOKEN-}" ]; then');
      expect(b).toMatch(new RegExp(`\\n    else\\n      command ${name} "\\$@"\\n    fi$`));
    });

    it.each(['claude', 'codex', 'opencode'])('%s always reaches the binary through `command`', (name) => {
      const calls = body(script, name).split('\n').slice(1)
        .filter((line) => new RegExp(`\\b${name}\\b`).test(line) && !line.includes('printf'));
      expect(calls.length).toBeGreaterThan(1);
      for (const call of calls) expect(call).toMatch(new RegExp(`command ${name}( |$)`));
    });

    it('claude adds the plugin dir from METAIDE_BUS_ROOT before the user arguments', () => {
      expect(body(script, 'claude')).toContain('command claude "--plugin-dir" "${METAIDE_BUS_ROOT-}/claude-plugin" "$@"');
    });

    it('codex adds the four -c options with the URL expanded at call time', () => {
      expect(body(script, 'codex')).toContain([
        'command codex',
        '"-c" "mcp_servers.metaide.url=\\"${METAIDE_BUS_URL}/codex\\""',
        '"-c" "mcp_servers.metaide.bearer_token_env_var=\\"METAIDE_BUS_TOKEN\\""',
        '"-c" "mcp_servers.metaide.enabled_tools=[\\"send_chat\\",\\"set_status\\",\\"report_issue\\",\\"read_chat\\"]"',
        '"-c" "mcp_servers.metaide.default_tools_approval_mode=\\"approve\\""',
        '"$@"',
      ].join(' '));
    });

    it('opencode scopes OPENCODE_CONFIG to the one command and adds --standalone per the argv rule', () => {
      const b = body(script, 'opencode');
      const cfg = 'OPENCODE_CONFIG="${METAIDE_BUS_ROOT-}/opencode.json" command opencode';
      expect(b).toContain([
        '      else',
        '        case "${1-}" in',
        `          ${OPENCODE_PASSTHROUGH_SUBCOMMANDS.join('|')}) ${cfg} "$@" ;;`,
        '          *)',
        '            local _metaide_arg',
        '            for _metaide_arg in "$@"; do',
        `              case "$_metaide_arg" in "--standalone"|"--server"|"--server="*) ${cfg} "$@"; return ;; esac`,
        '            done',
        `            ${cfg} "--standalone" "$@" ;;`,
        '        esac',
        '      fi',
      ].join('\n'));
      expect(b).not.toMatch(/export|typeset -x|declare -x/);
    });

    it('opencode takes the passthrough subcommands from the contract, without run', () => {
      const pattern = /case "\$\{1-\}" in\n\s+([a-z|]+)\)/.exec(body(script, 'opencode'))?.[1];
      expect(pattern?.split('|')).toEqual([...OPENCODE_PASSTHROUGH_SUBCOMMANDS]);
      expect(pattern?.split('|')).not.toContain('run');
    });

    it('opencode defers to a user OPENCODE_CONFIG and records the override', () => {
      const b = body(script, 'opencode');
      const redirect = dialect === 'zsh' ? '>>|' : '>>';
      expect(b).toContain([
        'if [ -n "${OPENCODE_CONFIG-}" ]; then',
        `        [ -z "\${METAIDE_BUS_SKIP_FILE-}" ] || printf '%s\\t%s\\n' opencode override 2>/dev/null ${redirect} "$METAIDE_BUS_SKIP_FILE"`,
        '        command opencode "$@"',
      ].join('\n'));
      expect(b.indexOf('OPENCODE_CONFIG-}')).toBeLessThan(b.indexOf('opencode.json'));
    });

    it('quotes every expansion', () => {
      expect(stripQuoted(script)).not.toContain('$');
    });

    it('changes nothing but the three functions', () => {
      expect(script).not.toMatch(/\bexport\b|\bPATH=|\bPS1\b|\bPROMPT|\bsetopt\b|\bshopt\b|\bprecmd\b|\balias [a-z]+=|\bset -o/);
    });
  });
});
