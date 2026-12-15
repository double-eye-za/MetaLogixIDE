/**
 * Electron's `ipcMain.handle` writes every handler throw to the console as
 * `Error occurred in handler for '<channel>': <error>`. For `p2p:rpc-call`
 * the renderer already catches these — they are expected states of a peer
 * connection (host offline, peer closed mid-call, grant missing, relay
 * unreachable, a stream that was already detached). Logging them at [error]
 * on every poll turns `main.log` into unreadable noise.
 *
 * We can't change ipcMain's logger directly, but every log line in main
 * flows through `console.error` after `Object.assign(console, log.functions)`
 * in index.ts. Wrapping `console.error` to drop exactly these expected
 * `p2p:rpc-call` failure lines keeps real errors visible and silences the
 * state-not-failure chatter.
 *
 * Expected error substrings we drop (every other p2p handler error — a
 * bug in the handler code itself, a Zod schema mismatch, an unknown RPC
 * method — still logs normally):
 *   - host offline
 *   - handshake_failed
 *   - rpc peer closed
 *   - workspace access requires a grant from the host
 *   - unknown_stream: stream not attached
 *   - relay_unreachable
 */

const EXPECTED_P2P_ERRORS = [
  'Error: host offline',
  'Error: handshake_failed',
  'RpcError: rpc peer closed',
  'RpcError: workspace access requires a grant from the host',
  'Error: unknown_stream: stream not attached',
  'Error: relay_unreachable',
];

const PREFIX = "Error occurred in handler for 'p2p:rpc-call':";

function shouldSuppress(args: readonly unknown[]): boolean {
  if (args.length === 0) return false;
  const first = typeof args[0] === 'string' ? args[0] : '';
  if (!first.startsWith(PREFIX)) return false;
  const joined = args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' ');
  return EXPECTED_P2P_ERRORS.some((needle) => joined.includes(needle));
}

/** Wrap `console.error` so expected p2p-rpc handler throws don't reach the file logger. */
export function installP2pHandlerNoiseFilter(): () => void {
  const prev = console.error.bind(console);
  console.error = ((...args: unknown[]) => {
    if (shouldSuppress(args)) return;
    prev(...args);
  }) as typeof console.error;
  return () => { console.error = prev as typeof console.error; };
}
