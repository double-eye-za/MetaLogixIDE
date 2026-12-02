/**
 * Generates the static zsh/bash text that defines the `claude`, `codex` and `opencode` shell functions
 * for hand-typed agents. Each function adds metaIDE's options (from the contract constants) only when
 * `METAIDE_BUS_TOKEN` is set, and always reaches the real binary through `command`. A name the user
 * already has as an alias or function is left alone and recorded in `$METAIDE_BUS_SKIP_FILE`.
 * Pure: no I/O, and no path or user data is interpolated; every expansion happens in the shell.
 */
import { relative } from 'node:path';
import { BUS_ENV, CLAUDE_BUS_ARGS, CODEX_BUS_ARGS, OPENCODE_PASSTHROUGH_SUBCOMMANDS, OPENCODE_SERVER, OPENCODE_STANDALONE, busPaths } from '../contract';

/** The two shells that get the integration. */
export type ShellDialect = 'zsh' | 'bash';

/** The functions the integration defines, in definition order. */
export const AGENT_FUNCTION_NAMES = ['claude', 'codex', 'opencode'] as const;
type AgentName = (typeof AGENT_FUNCTION_NAMES)[number];

const PROBE_FUNCTION: Record<ShellDialect, string> = { zsh: 'typeset -f', bash: 'declare -F' };
/** zsh's `>>` refuses to create a file under NO_CLOBBER; `>>|` always may. bash has no `>>|`. */
const APPEND: Record<ShellDialect, string> = { zsh: '>>|', bash: '>>' };

const ROOT_REF = '${METAIDE_BUS_ROOT-}';
const URL_VAR = BUS_ENV.url;
const TOKEN_SET = `[ -n "\${${BUS_ENV.token}-}" ]`;

/** One argument, double-quoted; `$<URL_VAR>` and `${METAIDE_BUS_ROOT-}` stay live, everything else is literal. */
function quoteArg(arg: string): string {
  const escaped = arg.replace(/[\\"$`]/g, '\\$&')
    .split(`\\$${URL_VAR}`).join(`\${${URL_VAR}}`)
    .split(`\\${ROOT_REF}`).join(ROOT_REF);
  return `"${escaped}"`;
}

/** A path under the bus root, as the contract lays it out, relative to that root. */
function underRoot(pick: (p: ReturnType<typeof busPaths>) => string): string {
  const p = busPaths('/');
  return `${ROOT_REF}/${relative(p.root, pick(p))}`;
}

function skipLine(dialect: ShellDialect, name: string, reason: string): string {
  const file = BUS_ENV.skipFile;
  return `[ -z "\${${file}-}" ] || printf '%s\\t%s\\n' ${name} ${reason} 2>/dev/null ${APPEND[dialect]} "$${file}"`;
}

function call(name: AgentName, args: string[], trailing = ' "$@"'): string {
  return ['command', name, ...args.map(quoteArg)].join(' ') + trailing;
}

function guarded(name: AgentName, tokenBody: string[]): string[] {
  return [
    `  function ${name} {`,
    `    if ${TOKEN_SET}; then`,
    ...tokenBody.map((line) => `      ${line}`),
    '    else',
    `      command ${name} "$@"`,
    '    fi',
    '  }',
  ];
}

/** `opencodeNeedsStandalone` in shell form: a passthrough subcommand, or `--standalone` or `--server` anywhere, leaves argv alone. */
function opencodeBody(dialect: ShellDialect): string[] {
  const cfg = `OPENCODE_CONFIG="${underRoot((p) => p.opencodeConfig)}" command opencode`;
  return [
    'if [ -n "${OPENCODE_CONFIG-}" ]; then',
    `  ${skipLine(dialect, 'opencode', 'override')}`,
    '  command opencode "$@"',
    'else',
    '  case "${1-}" in',
    `    ${OPENCODE_PASSTHROUGH_SUBCOMMANDS.join('|')}) ${cfg} "$@" ;;`,
    '    *)',
    '      local _metaide_arg',
    '      for _metaide_arg in "$@"; do',
    `        case "$_metaide_arg" in ${quoteArg(OPENCODE_STANDALONE)}|${quoteArg(OPENCODE_SERVER)}|${quoteArg(`${OPENCODE_SERVER}=`)}*) ${cfg} "$@"; return ;; esac`,
    '      done',
    `      ${cfg} ${quoteArg(OPENCODE_STANDALONE)} "$@" ;;`,
    '  esac',
    'fi',
  ];
}

function tokenBody(name: AgentName, dialect: ShellDialect): string[] {
  if (name === 'claude') return [call('claude', CLAUDE_BUS_ARGS(underRoot((p) => p.claudePlugin)))];
  if (name === 'codex') return [call('codex', CODEX_BUS_ARGS(`$${URL_VAR}`))];
  return opencodeBody(dialect);
}

function definition(name: AgentName, dialect: ShellDialect): string {
  return [
    `if alias ${name} >/dev/null 2>&1; then`,
    `  ${skipLine(dialect, name, 'alias')}`,
    `elif ${PROBE_FUNCTION[dialect]} ${name} >/dev/null 2>&1; then`,
    `  ${skipLine(dialect, name, 'function')}`,
    'else',
    ...guarded(name, tokenBody(name, dialect)),
    'fi',
  ].join('\n');
}

/**
 * The function definitions for `dialect`, to run after the user's startup files. Uses the
 * `function name {` form so a user alias of the same name cannot break parsing of the skipped branch.
 */
export function agentFunctions(dialect: ShellDialect): string {
  return `${AGENT_FUNCTION_NAMES.map((name) => definition(name, dialect)).join('\n')}\n`;
}
