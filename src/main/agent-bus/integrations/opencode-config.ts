/**
 * Generates opencode's private config (`OPENCODE_CONFIG` points at it) and the argv rule for
 * `--standalone`. The config declares only the `metaide` remote server, with URL and token as
 * `{env:}` references, and no permission rules: opencode's default policy already allows the tools.
 * Pure; no I/O.
 */
import { BUS_ENV, OPENCODE_STANDALONE, SERVER_NAME, familyUrl, opencodeNeedsStandalone, type BusFile, type BusPaths } from '../contract';

/** The variable opencode reads its extra config file from. */
export const OPENCODE_CONFIG_ENV = 'OPENCODE_CONFIG';

/** The config file at `paths.opencodeConfig`, mode 0600. */
export function opencodeConfigFile(paths: BusPaths): BusFile {
  const server = {
    type: 'remote',
    url: familyUrl(`{env:${BUS_ENV.url}}`, 'opencode'),
    headers: { Authorization: `Bearer {env:${BUS_ENV.token}}` },
    oauth: false,
  };
  const doc = { $schema: 'https://opencode.ai/config.json', mcp: { servers: { [SERVER_NAME]: server } } };
  return { path: paths.opencodeConfig, content: `${JSON.stringify(doc, null, 2)}\n`, mode: 0o600 };
}

/**
 * Adds `--standalone` right after argv[0] when `opencodeNeedsStandalone(argv)` holds (also before
 * `run`; opencode reads it there). Subcommands and an argv that already has the flag are returned
 * unchanged. Returns a new array.
 */
export function opencodeArgv(argv: readonly string[]): string[] {
  if (!opencodeNeedsStandalone(argv)) return [...argv];
  return [...argv.slice(0, 1), OPENCODE_STANDALONE, ...argv.slice(1)];
}
