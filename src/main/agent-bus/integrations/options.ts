/**
 * Per-agent options metaIDE adds to an agent launch (`AgentOptions` in the contract): Claude gets
 * `--plugin-dir`, Codex the `-c` list, opencode `OPENCODE_CONFIG` — unless the user already set
 * `OPENCODE_CONFIG`, in which case opencode gets nothing (null) and the caller logs the skip.
 * opencode's `--standalone` depends on the full argv, so callers apply `opencodeArgv` themselves.
 * Pure; every call returns fresh objects.
 */
import { CLAUDE_BUS_ARGS, type AgentOptions } from '../contract';
import { codexArgs } from './codex-args';
import { OPENCODE_CONFIG_ENV } from './opencode-config';

const NO_ENV = (): Record<string, string> => ({});

/** See the module docblock. */
export const optionsFor: AgentOptions = (agent, ctx) => {
  switch (agent) {
    case 'claude':
      return { args: CLAUDE_BUS_ARGS(ctx.paths.claudePlugin), env: NO_ENV() };
    case 'codex':
      return { args: codexArgs(ctx.baseUrl), env: NO_ENV() };
    case 'opencode':
      if (ctx.env[OPENCODE_CONFIG_ENV]) return null;
      return { args: [] as string[], env: { [OPENCODE_CONFIG_ENV]: ctx.paths.opencodeConfig } };
  }
};
