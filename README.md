# MetaLogix IDE

A CLI-agent-first workspace for working with Claude Code, Codex, Ollama, and
every other coding CLI that lives in a terminal. metaIDE wraps those agents
with the IDE layer they've been missing: a shared project view, live file
editor, structured activity log across shells, P2P discovery of your other
dev machines, and a built-in bridge to [metaproject].

Built on Electron 43, React 18, and TypeScript. The desktop app requires macOS 12 or later on Mac.

## What it does

### Terminal-first project workspace
- Multi-tab shells per project, each running Claude, OpenAI Codex or
  opencode, or a custom command you save per-project. Agent shells resume
  their last session in the project when reopened.
- On desktop, Settings → Terminal lets you choose xterm.js
  (the default) or Ghostty (WASM). The choice applies when you open or
  reopen a terminal view. If Ghostty fails, the view falls back to
  xterm.js without restarting the shell.
- Project switcher, file finder, prompt library, cross-shell scrollback
  search, port detection, hot/hanging shell watchdog.
- Shared agent memory: every CLI tool call, user prompt, and turn-end is
  appended to `<project>/.metaide/activity.jsonl` so multiple shells on
  one project see each other's work in a single live timeline. Tail it
  from any terminal with `tail -f .metaide/activity.jsonl`. On by default;
  turn it off with Settings > Agents > "Record agent activity",
  which stops new log lines and hides the Activity tab (existing logs are kept).
- Chat tools for agents: Claude Code, Codex and opencode in a metaIDE shell
  get four tools (send chat, set status, report a bug or idea, read chat)
  from a local service. metaIDE does not write into `CLAUDE.md` or
  `AGENTS.md`. Agents typed by hand get the tools in zsh and bash on macOS
  and Linux. See [docs/agent-bus.md](docs/agent-bus.md).

### Rich file viewers
- Markdown editor + preview with `⌘+` / `⌘-` / `⌘0` zoom and
  `⌘⇧Enter` native fullscreen.
- Image viewer (PNG / JPG / GIF / SVG / WebP / AVIF / BMP / ICO) — fit-to-
  window, wheel zoom, drag to pan, checkerboard transparency.
- PDF viewer backed by pdfjs — themed toolbar, continuous scroll, lazy
  render per page, page-number nav.

### Fleet view
Top-level pane showing every machine you've paired with — your own, every
remote, the lot. Click a live shell to jump; the local ones switch project
and shell, the remote ones open a remote pane.

### P2P across your machines
- Pair two metaIDE instances with a short code (via the embedded relay or
  your own `mrsignald`).
- WebRTC data channels carry RPC between paired peers; keepalive + request
  timeout + auto-reconnect keep links alive through NAT and sleep cycles.
- Long-lasting connections: known devices are dialled eagerly on startup
  with exponential backoff; one side revoking is an explicit `peer_revoked`
  wire message.
- Agent notifications follow you. When Claude needs input or finishes on one
  machine, the notification appears on the paired machine you used most
  recently, and clicking it opens that remote shell.
- Remote terminals behave like local ones for the clipboard. Text a program
  copies (OSC 52, as Claude Code does on Linux) lands on your clipboard, and
  Option+drag selects while a program tracks the mouse. Dropping a file or
  pasting an image sends it to that machine (up to 50 MB; files over 10 MB
  ask first) and types its path there.

### Mobile companion
A React Native app in [`mobile/`](mobile/README.md) pairs with your machines as a
viewer by scanning a QR code. Swipe between machines, see each one's active
projects, tap a project to open its terminal, and dictate into it by voice.

### Metaproject integration

The IDE connects to `https://metaproject.co.za` by itself. An installed copy that still has one of the earlier addresses moves over once, when it first starts after the update. You can enter another address in Metaproject settings.

1. Open **Project Settings** for the local folder. Under **Metaproject assignment**, select a project and save the link.
2. Select **Board** to open the Metaproject web Board in the IDE. It fills the panel with the project's tabs on top and follows the light or dark of the IDE. Everything else of Metaproject waits behind the menu button. Escape closes what is open in the Board, and with nothing open it leads back to the IDE. Use **Open in Browser** for the same project in your default browser. The browser has its own sign-in.

The IDE also knows your tickets:

- When the current branch names a ticket, as in `feat/mpe-633-short-title`, the status bar shows its number, title and status. In a narrow window the title and the status make room first, and the number stays. Click it to open the ticket in the Board panel. Right-click it to open the ticket in your browser, to move it to In progress or to copy its number or link.
- **Branches** shows the title and the status of the ticket under each local branch that names one. Click or right-click that line for the same as in the status bar.
- **From a ticket** in **Branches** lists your open tickets and finds others by number or title. It suggests a branch name, creates the branch in its own worktree folder and, if you leave the box ticked, moves the ticket to In progress. Changes you have not committed stay in the folder you have open. A ticket that already has a local branch says so and opens that branch instead.
- If another company uses the same project letters, a number in a branch name means the ticket of the project this folder is linked to.

Board, Chat, and the assignment picker use one IDE sign-in. Select **Remember me** to restore it on restart through the OS credential store. Without it, access ends when you quit the IDE. Sign in with your email address, and with a code if you turned on the second step. Company sign-in and passkeys work in the browser only. Old saved passwords require re-entry. **Sign out and forget** in Metaproject settings clears local access even when the service is offline.

If the IDE cannot reach the service, it tries again by itself and signs you in once you are back online. **Retry remembered sign-in** does it right away. If the IDE cannot remove the saved sign-in, it still signs you out locally and reports the storage problem. Retry forgetting before relying on the next restart to stay signed out.

You can replace or remove the assignment in Project Settings. Removal changes only the local `.metaproject.yaml`; it does not delete the remote project. A link belongs to the service where you saved it. Links to the earlier addresses of Metaproject keep working. Changing the service signs you out and does not transfer the link to the other service.

### `.metaide/` project convention
Check into git to make the project "just work" on every teammate's machine:

```
<project-root>/.metaide/
├── env                    # dotenv overlay merged into every shell spawn
├── cli-profiles.json      # per-project CLI catalog (JSON array of {name, argv, env?, icon?})
└── activity.jsonl         # written by the IDE — append-only, agent-shared timeline (unless turned off in Settings)
```

Precedence: `inherited env < app settings < .metaide/env < template env <
project settings`. CLI profiles from `.metaide/cli-profiles.json` shadow
globals and are shadowed by per-user project profiles.

## Development

Use Node.js 24 and pnpm 12. The install step downloads Electron and prepares its native modules.

```bash
pnpm install            # one-time
pnpm dev                # dev + HMR
pnpm typecheck          # TypeScript check across node + web
pnpm test               # vitest
pnpm dist:mac           # package a DMG and ZIP (arm64 and x64)
```

### Releases

On an up-to-date `main`:

```bash
pnpm release patch          # or minor, major, 1.2.3: raises the version, commits and tags it
git push origin main v0.3.7 # the command it prints
```

The tag starts `.github/workflows/release.yml`. It builds the installers for Windows, macOS and Linux and publishes them as one GitHub Release, with notes from the merged pull requests. Started by hand under **Actions**, it only builds.

Installed copies look at the newest release after they start and every four hours. A newer version shows at the version number in the status bar, which also opens the dialog to look right away. Nothing is downloaded before somebody asks. The new version is installed when the IDE quits, so no shell ends because of it; **Restart and install now** names the running shells first. On macOS, as a portable program and as a `.deb`, the IDE can't replace itself and opens the download page instead. The installers aren't signed yet, so Windows may warn on the first installation, and whoever can push a tag can reach every installed copy.

On a Windows machine without the "Spectre-mitigated libs" of Visual Studio, `pnpm dist:win` stops at `node-pty`. Use the binary it brings along: `pnpm build`, then `pnpm exec electron-builder --win --x64 --config.npmRebuild=false --publish never`.

SQLite uses the platform binary included in `better-sqlite3`. Run `pnpm rebuild:electron`
to rebuild `node-pty` for the installed Electron version.

The macOS packaging step ad-hoc signs the app bundle so macOS can accept native
notifications. It does not use a Developer ID certificate, sign the DMG, or
notarize the artifacts.

## Project layout

```
src/
├── main/                  # Electron main process
│   ├── activity/          # Shared agent-memory log (hooks → .metaide/activity.jsonl)
│   ├── agent-bus/         # Loopback MCP service: chat tools for agents in metaIDE shells
│   ├── agent-status/      # Agent-state tracker (idle/thinking/needs-input)
│   ├── claude-hooks/      # Loopback receiver for Claude Code's `http` hooks
│   ├── db/                # better-sqlite3 handle + migrations
│   ├── domain/            # Pure logic (launch resolution, spawn env, …)
│   ├── drops/             # Drag-and-drop staging
│   ├── git/               # Git integration
│   ├── ipc/register.ts    # IPC channel wiring
│   ├── metaproject/       # Shared web session, assignment, Chat and hosted Board
│   ├── notifications/     # OS notifications for Claude needs-input / finished
│   ├── p2p/               # Relay client + RPC + WebRTC worker
│   ├── pty/               # node-pty management, keep-alive, scrollback
│   ├── repos/             # SQLite repositories
│   └── startup/           # Boot rescan + receivers
├── renderer/              # React 18 UI
│   ├── components/        # Views + shared UI
│   ├── hooks/             # Shared React hooks
│   ├── markdown/          # Markdown renderer + mermaid + math
│   └── p2p/               # Renderer-side p2p + remote-shell bridge
├── preload/               # contextBridge APIs
└── shared/                # Types + contracts used by both sides

migrations/                # SQLite schema migrations (0001..NNNN)
tests/                     # vitest unit + e2e
```

## Shortcut cheat sheet

| Keys          | Action                                        |
|---------------|-----------------------------------------------|
| `⌘K`          | Project switcher                              |
| `⌘P`          | Find file in project                          |
| `⌘⇧F`         | Find in project                               |
| `⌘⇧P`         | Command palette                               |
| `⌘⇧N`         | New project                                   |
| `⌘⇧K`         | Prompt library                                |
| `⌘T`          | New shell tab (with `⇧` → new window)        |
| `⌘W`          | Close active tab                              |
| `⌘⇧O`         | Search across every alive shell's scrollback  |
| `⌘F`          | Find in terminal                              |
| `⌘B`          | Toggle sidebar                                |
| `⌘⇧Enter`     | Toggle native fullscreen                      |
| `⌘=` `⌘-` `⌘0`| Zoom in / out / reset (shell + md + image + pdf) |
| `⌘,`          | Settings                                      |
| `⌘/`          | This cheat sheet (in-app)                     |

## License

Proprietary — © MetaLogix Solutions.
