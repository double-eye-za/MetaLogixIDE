/**
 * Codex options for a launch metaIDE starts: the shared `CODEX_BUS_ARGS` with the literal base URL.
 * Codex reads the token itself from `METAIDE_BUS_TOKEN` (`bearer_token_env_var`), so argv never
 * carries it. Pure.
 */
import { CODEX_BUS_ARGS } from '../contract';

/** The `-c` list for base URL `baseUrl` (the value of `METAIDE_BUS_URL`). */
export function codexArgs(baseUrl: string): string[] {
  return CODEX_BUS_ARGS(baseUrl);
}
