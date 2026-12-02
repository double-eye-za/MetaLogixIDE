# Agent bus protocol replay fixtures

These files hold the HTTP request flows that the three supported agent CLIs send to the metaIDE agent bus. `tests/unit/main/agent-bus/protocol-replay.test.ts` replays each flow through the MCP handler and checks that every response contains what the real client needs.

| File | Client | Protocol era | Flow |
|---|---|---|---|
| `claude-2.1.332.json` | Claude Code 2.1.332 | 2026-07-28 | `server/discover`, `tools/list`, `tools/call` |
| `opencode-2.4.3.json` | opencode 2.4.3 | 2026-07-28 | `server/discover`, `tools/list`, `tools/call` |
| `codex-0.172.0.json` | codex-cli 0.172.0 | 2025-06-18 (legacy) | `initialize`, `notifications/initialized`, `tools/list`, `tools/call` |

Every request is a `POST` to the `path` given in the file. The test replaces `<TOKEN>` in the file with a test bearer token. Each step has a `source` field:

- `captured`: the headers and body are exactly what the client sent to a logging server on 2026-11-30, with the bearer token removed. Hop-by-hop headers (`host`, `connection`, `content-length`) are left out because the test sets them itself.
- `reconstructed`: this request was not recorded in full. The method, the protocol version, the `MCP-Protocol-Version` header and the `User-Agent` match what the Phase 0 spike logged (`.claude/reports/spike/server.log*` and `RESULTS.md`). The rest is the smallest body that the spec for that era defines.

## Where each step comes from

**Claude 2.1.332.** `server/discover` and `tools/list` were captured by running `claude --plugin-dir <spike plugin> mcp list` against a copy of the spike server that also logged headers and bodies. This needs no model call. Claude sends `Accept: application/json, text/event-stream`, `Mcp-Method`, `MCP-Protocol-Version: 2026-07-28`, and the per-request `_meta` envelope (`protocolVersion`, `clientInfo`, `clientCapabilities`). The `tools/call` step is reconstructed. It uses the same envelope and adds `Mcp-Name: <tool>`, which SEP-2243 requires. The Claude binary contains the `Mcp-Name` header name, but no `tools/call` was recorded.

**opencode 2.4.3.** The spike logged `server/discover` and `tools/list` with `MCP-Protocol-Version: 2026-07-28`, the matching `_meta` protocol version, and the user agent `opencode/latest/2.4.3/cli`. It did not log full headers or bodies, so all three steps are reconstructed with the same envelope shape as Claude. The `clientInfo` (`opencode`/`2.4.3`) and the empty `clientCapabilities` are placeholders. The `Mcp-Method` and `Mcp-Name` headers are assumed: the opencode binary contains both header names, but no request carrying them was recorded.

**codex-cli 0.172.0.** The spike logged `initialize` with protocol version `2025-06-18`, then `notifications/initialized`, `tools/list` and `tools/call`, with `MCP-Protocol-Version: 2025-06-18` on the requests after `initialize`. All bodies are reconstructed as the minimal 2025-06-18 shapes. Per that spec, `initialize` carries no protocol-version header. `clientInfo` is a placeholder.

## Known gap

The 2026-07-28 SDK rejects a modern request that has no `Mcp-Method` header, and a `tools/call` that has no `Mcp-Name` header (HTTP 400, JSON-RPC `-32020`). Claude sends `Mcp-Method`; that was captured. Neither client has yet been recorded sending `Mcp-Name` on `tools/call`, and opencode has not been recorded sending `Mcp-Method`. Before release, record one real `tools/call` from each 2026-07-28 client and replace the reconstructed steps with the captured ones.
