# Agent bus

The agent bus gives coding agents in a metaIDE shell four tools. With these
tools an agent can talk in the project chat, set its status badge, report a
metaIDE bug or idea, and read recent chat messages. The agents are Claude
Code, Codex and opencode.

The agent bus replaces the old `# metaide-chat-bus@vN` block. Older metaIDE
versions wrote that block into the project's `CLAUDE.md` or `AGENTS.md`.
metaIDE no longer writes into project files when an agent starts.

Incoming messages do not change. metaIDE still types each message into the
agent's terminal as one line:

```
[metaide-chat from=@claude@mymac reply=<id>] <body>
```

## The four tools

The service exposes only these four tools (`TOOL_NAMES` in `src/main/agent-bus/contract.ts`).
Each tool has a strict input schema. A schema has no field for the caller's
name, shell or project. metaIDE gets these values from the request, not from
the agent (see [Identity](#identity)).

| Tool | Input | What it does | Limits |
|---|---|---|---|
| `send_chat` | `to`, `body`, optional `reply_in` | Posts a message to the project chat. metaIDE handles it in the same way as an outbox line: both go through `chat.append`. | `to`: 1 to 16 recipients. Each recipient is `{"agent": "<name>"}` with an optional `shell` number (0 to 9999). `body`: 1 to 8192 characters. An empty body or a longer body is refused. `reply_in`: 1 to 128 characters from `A-Z a-z 0-9 . _ -`. |
| `set_status` | `text` | Sets the agent's status badge in the Agents pane. The latest value wins. | An empty text is refused. The text is trimmed and shortened to the badge limit. A project that is not open in metaIDE is refused. |
| `report_issue` | `type` (`bug` or `idea`), `title`, optional `description` | Files a report for the metaIDE team, the same as a line in `feedback-outbox.jsonl`. | 3 reports per 10 minutes for each agent family. The tool and the outbox file share one budget. |
| `read_chat` | optional `limit` | Returns recent chat messages, oldest first. | `limit`: 1 to 100. The default is 20. |

Sources: `SCHEMAS` and the `READ_*`/`MAX_RECIPIENTS` constants in
`src/main/agent-bus/tools.ts` (schemas and limits), `sendChat` in `tools.ts`
(body checks), `CHAT_BODY_MAX` in `src/shared/chat.ts` (8192),
`AGENT_LIMIT` in `src/main/feedback/rate-limit.ts` (3 per 10 minutes), and
`services.feedbackLimiter` in `src/main/index.ts` (one limiter for the
outbox watcher and the tools).

`read_chat` returns one line for each message:

```
<ts> @<from>#<shell> → @<to>, @<to2>: <body>
```

A message with no recipient shows `@all`. Line breaks in the body become
spaces (`chatLine` in `tools.ts`).

A refusal comes back as text that starts with `refused:`. The tool result has
`isError: true`. If a tool fails for another reason, the agent gets
`failed: metaIDE could not complete this call`. metaIDE logs the error
(`runTool` in `src/main/agent-bus/mcp-handler.ts`).

### Instructions for agents

The service sends a short instruction text to every agent as the MCP
`instructions` (`BUS_INSTRUCTIONS` in `src/main/agent-bus/instructions.ts`). The text tells
the agent how chat lines arrive, how to answer with `send_chat`, when to use
the other tools, and the chat writing style.

Claude Code can defer MCP tools behind its tool search. Then the four tools
are not in Claude's first tool list. The instructions tell Claude to search
for "metaide" to find them. The tools are still pre-approved after the
search.

## The service

The service is an MCP server inside the metaIDE main process. It uses the
Streamable HTTP transport.

- It listens on `127.0.0.1` on a free port that the system picks
  (`listen` in `src/main/agent-bus/http-server.ts`). It does not listen on any other
  network interface.
- The base URL is `http://127.0.0.1:<port>/mcp`. Each agent family has its
  own route: `/mcp/claude`, `/mcp/codex` or `/mcp/opencode`.
- It accepts both MCP protocol versions that the tested agents use. Claude
  Code and opencode use 2026-07-28. Codex uses 2025-06-18
  (seen on the wire during testing, Claude Code 2.1.332, opencode 2.4.3 and
  codex-cli 0.172.0).

Each request goes through these checks, in this order
(`admit`, `readBody` and `assertJson` in `http-server.ts`):

1. The method must be `POST`. Else: 405.
2. The path must be `/mcp/<family>` for a known family. Else: 404.
3. The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`.
   Else: 403.
4. The request must not have an `Origin` header. Else: 403. This stops
   requests from web pages (DNS rebinding).
5. The bearer token must belong to a live shell. Else: 401, with the same
   body for every failure.
6. The shell must make no more than 20 requests per second. Else: 429.
7. The body must be 64 KiB or less. Else: 413.
8. The body must be JSON. Else: 400.

Other limits: a 10 s request timeout, a 5 s header timeout and 64
connections at most (`DEFAULT_BUS_LIMITS` in `http-server.ts`).

The service never logs the token or a request body.

## Identity

metaIDE knows which shell and which agent calls a tool without asking the
agent.

- **Token.** Each time metaIDE starts a shell process, it makes a new random
  256-bit token (`issue` in `src/main/agent-bus/identity-registry.ts`). The token is
  bound to that shell and to that start of the shell (its generation).
- **Where the token is.** The token is only in the shell's environment, as
  `METAIDE_BUS_TOKEN`. It is never in argv, in a file or in a log. Each agent
  reads it from the environment: Claude through `${METAIDE_BUS_TOKEN}` in
  the plugin's `.mcp.json`, Codex through `bearer_token_env_var`, and
  opencode through `{env:METAIDE_BUS_TOKEN}` in its config.
- **Family.** The agent family comes from the URL path (`/mcp/<family>`).
- **Refused after exit or restart.** As soon as a shell is told to close (and again when its process exits), metaIDE
  removes its token (`revoke` in `identity-registry.ts`). The registry is only in
  memory, so a metaIDE restart refuses all old tokens. A token is also
  refused before the shell process has started (`resolve` in `identity-registry.ts`).

metaIDE sets these variables for every shell it starts on this machine
(`busEnv` in `src/main/agent-bus/bus-decorator.ts`):

| Variable | Value |
|---|---|
| `METAIDE_BUS_URL` | The base URL, `http://127.0.0.1:<port>/mcp`. |
| `METAIDE_BUS_TOKEN` | The shell's token. |
| `METAIDE_BUS_ROOT` | `~/.metaide/agent-bus`. |
| `METAIDE_BUS_SKIP_FILE` | The shell's skip file under `~/.metaide/agent-bus/run/`. See [Your own alias or function](#your-own-alias-or-function). |

These values replace any value of the same name that the user set.

Only shells that run on this machine get the tools. Viewing a paired
device's shells adds nothing to them.

## How each agent gets the tools

metaIDE adds options to the agent's command line, right after the program
name (`withAgentOptions` in `bus-decorator.ts`). metaIDE does not change the user's global
agent configuration (`~/.claude`, `~/.codex`, `~/.config/opencode`).

### Claude Code

metaIDE starts Claude with `--plugin-dir ~/.metaide/agent-bus/claude-plugin`.
The plugin is named `metaide` and has three files
(`claudePluginFiles` in `src/main/agent-bus/integrations/claude-plugin.ts`):

- `.claude-plugin/plugin.json`: the plugin manifest.
- `.mcp.json`: the `metaide` HTTP server, with the URL
  `${METAIDE_BUS_URL}/claude` and the header
  `Authorization: Bearer ${METAIDE_BUS_TOKEN}`.
- `hooks/hooks.json`: a `PreToolUse` hook that allows the four tools without
  a prompt.

The hook matcher is anchored and names exactly the four tools
(`CLAUDE_TOOL_MATCHER` in `claude-plugin.ts`):

```
^mcp__plugin_metaide_metaide__(send_chat|set_status|report_issue|read_chat)$
```

The hook prints an `allow` decision. On Windows the hook runs in PowerShell;
on macOS and Linux it runs `printf`.

metaIDE uses `--plugin-dir` and not the `CLAUDE_CODE_PLUGIN_DIRS` variable.
The `env` block in a user's `~/.claude/settings.json` can replace that
variable, so the plugin would not load (spike check C1).

When metaIDE also adds its Claude hooks file, the command is
`claude --plugin-dir <dir> --settings <file> <your arguments>`.

### Codex

metaIDE adds four `-c` options (`CODEX_BUS_ARGS` in `src/main/agent-bus/contract.ts`):

```
-c mcp_servers.metaide.url="<base URL>/codex"
-c mcp_servers.metaide.bearer_token_env_var="METAIDE_BUS_TOKEN"
-c mcp_servers.metaide.enabled_tools=["send_chat","set_status","report_issue","read_chat"]
-c mcp_servers.metaide.default_tools_approval_mode="approve"
```

`enabled_tools` limits Codex to the four tools. `approve` lets Codex call
them without a prompt.

### opencode

metaIDE sets `OPENCODE_CONFIG=~/.metaide/agent-bus/opencode.json`. This
private config declares only the `metaide` remote server, with the URL
`{env:METAIDE_BUS_URL}/opencode` and the token header
(`opencodeConfigFile` in `src/main/agent-bus/integrations/opencode-config.ts`). It has no
permission rules, because opencode's default policy already allows the
tools.

metaIDE also adds `--standalone` when opencode starts a session: with no
arguments, with a first argument that is a flag, with `run`, or with a
project folder such as `opencode .` or `opencode ~/proj`
(`opencodeNeedsStandalone` in `contract.ts`). Without `--standalone`, opencode can send the
session to its shared background service. That service does not see the
shell's environment, so it does not get the tools (spike, surprise 2).

The rule needs no file system check. opencode reads any first word that is
not one of its subcommands as the folder to open, so metaIDE treats every
such word as a folder. The subcommands come from `opencode --help` of
opencode 2.4.3 (`OPENCODE_PASSTHROUGH_SUBCOMMANDS` in `contract.ts`). They are
not changed, for example `opencode mcp list` or `opencode models`. `mini` is
one of them, so `opencode mini` does not get the tools.

metaIDE puts `--standalone` right after `opencode`, for example
`opencode --standalone run "hello"`. It does not add it a second time if you
typed it yourself. It also leaves it out when you pass `--server <url>` (or
`--server=<url>`), because opencode refuses `--server` and `--standalone`
together; that session uses the server you named.

### When you set `OPENCODE_CONFIG` yourself

If `OPENCODE_CONFIG` is already set (not empty) in the environment, metaIDE
keeps your value and does not add its options. That opencode session does
not get the tools. metaIDE logs this:

- For an opencode launch setting: `[agent-bus] opencode in shell N:
  OPENCODE_CONFIG is set by the user; metaIDE tools not added`
  (`withAgentOptions` in `bus-decorator.ts`).
- For opencode typed by hand: the shell function writes an `override` line
  to the skip file. After 30 s, metaIDE logs the reason
  `user-set OPENCODE_CONFIG` (see [Diagnostics](#diagnostics)).

## Agents typed by hand (shell integration)

An agent that a launch setting starts gets its options from metaIDE
directly. An agent that you type in a plain shell (for example `codex`)
gets them from metaIDE's shell integration.

The shell integration works only for zsh and bash, on macOS and Linux.

### When metaIDE uses it

metaIDE changes a shell launch only when all these conditions are true
(`rewriteShellLaunch` and `plainShell` in `src/main/agent-bus/shell-integration/shell-launch.ts`):

- The `agent_bus_shell_integration` setting is on.
- The platform is not Windows.
- The service is running.
- The command is the shell alone, or the shell with `-l`.
- The shell program is `zsh` or `bash`.

All other launches start as before.

### zsh

1. metaIDE sets `ZDOTDIR` to `~/.metaide/agent-bus/shell/zsh`. It keeps your
   own `ZDOTDIR` in `METAIDE_USER_ZDOTDIR`. The shell's argv does not change.
2. zsh reads metaIDE's `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin` in its
   usual order and under its usual conditions.
3. Each of these files puts your `ZDOTDIR` back and runs your file of the
   same name. If your file changes `ZDOTDIR`, metaIDE keeps the change.
4. The last file that zsh reads leaves your `ZDOTDIR` in place, removes
   `METAIDE_USER_ZDOTDIR` and defines the `claude`, `codex` and `opencode`
   functions.

Your files see the same `ZDOTDIR` that they see without metaIDE, including
"not set". The exit status of your files is kept.

Known difference: if you have no zsh startup files, zsh does not offer its
new-user setup wizard (`zsh-newuser-install`).

### bash

Some distributions build bash so that it reads a system bashrc
(`/etc/bash.bashrc` on Arch Linux and Debian) before any `--init-file`.
For a login shell, `/etc/profile` reads that file again later. To keep plain
bash's order, metaIDE starts the two kinds of shell in different ways
(`bashLaunch` in `src/main/agent-bus/shell-integration/shell-launch.ts`):

1. A shell without `-l` starts as
   `bash --init-file ~/.metaide/agent-bus/shell/bash/init.bash`. bash reads
   the system bashrc and then the init file, which runs `~/.bashrc`. This is
   the same order as plain `bash`.
2. A login shell (`-l`) starts as `bash --posix`, with `ENV` set to the init
   file and `METAIDE_BASH_LOGIN=posix`. In posix mode bash reads only the file
   in `ENV`, so it skips the system bashrc. Your own `ENV`, if any, is kept in
   `METAIDE_BASH_USER_ENV`, and an exported `BASHOPTS` in
   `METAIDE_BASH_USER_BASHOPTS`.
3. The init file turns posix mode off first. It puts back what posix mode
   changed: `ENV`, `POSIXLY_CORRECT`, `shopt inherit_errexit` (kept on when
   your exported `BASHOPTS` turns it on), and the
   defaults of `HISTFILE` (`~/.bash_history`) and `MAILCHECK` (60), unless
   these two came from the environment.
4. It then runs `/etc/profile` (which reads the system bashrc where the
   distribution does that) and the first readable file of
   `~/.bash_profile`, `~/.bash_login` and `~/.profile`. This is the same
   order as plain `bash -l`.
5. The init file then defines the agent functions and gives back the exit
   status of your files.

So `PROMPT_COMMAND`, the prompt, `PATH`, the environment, aliases,
functions, completions and `shopt` options are the same as in the same bash
without metaIDE. Bash completion loads once.

Known differences for bash:

- `shopt login_shell` is off, and `$0` is `bash`, also when you asked for a
  login shell (module docblock of `src/main/agent-bus/shell-integration/bash.ts`).
- In two rare cases a login shell falls back to `--init-file` with
  `METAIDE_BASH_LOGIN=1`, because posix mode would change the shell:
  - the environment exports a bash function that posix mode cannot import,
    such as one named `my-fn` or `eval`;
  - the init file's path contains `$`, `` ` `` or `\`, which bash would
    expand in `ENV`.

  The fallback has the old order: the system bashrc runs before
  `/etc/profile` and again from it. If your rc file then assigns
  `PROMPT_COMMAND` as a plain value (`PROMPT_COMMAND="my_hook"`), it
  replaces the distribution's first entry, such as the one that sets the
  terminal title. Add to the list instead (`PROMPT_COMMAND+=("my_hook")`)
  to avoid this.
- If `POSIXLY_CORRECT` is set in the environment, plain bash runs in posix
  mode, but the metaIDE login shell turns posix mode off.

### The agent functions

Each function (`src/main/agent-bus/shell-integration/functions.ts`) does
this:

- If `METAIDE_BUS_TOKEN` is set, it runs the real program with metaIDE's
  options, for example `command claude --plugin-dir <dir> "$@"`.
- If the token is not set, it runs `command <name> "$@"` with no change.
- The `opencode` function sets `OPENCODE_CONFIG` for that one command only.
  It adds `--standalone` by the same rule as a launch setting.

### Your own alias or function

If you already have an alias or a function named `claude`, `codex` or
`opencode`, metaIDE does not replace it (`definition` in `functions.ts`). That agent
does not get the tools when you type its name. metaIDE writes one line,
`<name>` and `alias` or `function`, to the shell's skip file. After 30 s
without a connection, metaIDE logs the reason (see
[Diagnostics](#diagnostics)).

### Turn the shell integration off

The setting `agent_bus_shell_integration` controls the shell integration. It
is on by default (`DEFAULT_SETTINGS` in `src/main/repos/settings-repo.ts`). There is no control
for it in the Settings dialog.

To turn it off:

1. Quit metaIDE.
2. Run this command:

   ```sh
   sqlite3 ~/.metaide/metaide.db "INSERT INTO settings (key, value) VALUES ('agent_bus_shell_integration', 'false') ON CONFLICT(key) DO UPDATE SET value = excluded.value"
   ```

3. Start metaIDE.

metaIDE reads the setting each time it starts a shell. Shells that are
already open do not change. To turn it on again, use the same command with
`'true'`.

When the setting is off, metaIDE starts zsh and bash without its startup
files. Agents that a launch setting starts still get the tools. Agents that
you type by hand do not.

## Turn agent chat off

Agent chat can be turned off for the whole IDE and for each project. Agent
chat is the agents dock, chat typed into agent shells, the outbox files, the
four tools and group-chat rounds.

- **IDE setting.** Settings > Agents has an "Agent chat"
  switch. It is on by default and stored per machine as
  `agent_chat_enabled`.
- **Project setting.** A project's settings tab has an "Agent chat" choice:
  "Use IDE setting (On/Off)", "On" or "Off". The default is Use IDE setting.
  On and Off override the IDE setting in both directions.

A change applies without a restart. In a project where agent chat is off:

1. The agents dock, its ActivityBar button and its two shortcuts are hidden
   or do nothing.
2. metaIDE does not type chat messages into the project's shells, and the
   chat composer refuses new messages.
3. metaIDE does not read the three outbox files, and agent chat does not
   create them.
4. New shells start without the `METAIDE_BUS_*` variables, the agent
   options and the shell integration.
5. A tool call from a shell that already holds a token returns
   `refused: agent chat is off for this project`.
6. New group-chat rounds are refused. A running round is stopped, and its
   log ends with "Stopped by agent chat being turned off".
7. The host refuses `chat.append` from a paired machine with `forbidden`
   and returns no entries for `chat.sync_since`.

Agents that are already running keep their tool list. A shell that was
opened while agent chat was off gets the tools only after you open a new
shell. The story narrator, the team chat, the Send feedback dialog and the
old-block offer are not affected. Chat history is never deleted.

When agent chat is turned on again, metaIDE watches the outbox files from
their current end. Lines written while it was off are not read.

## Platforms and shells

| Case | Tools |
|---|---|
| Launch setting (Claude, Codex, opencode), Linux | Yes. Tested. |
| Launch setting, macOS | Yes. Not yet verified on a Mac. |
| Launch setting, Windows | Yes. Not yet verified on Windows. Exception: if the launch goes through `cmd.exe /c` and an option has a space (for example a plugin folder under `C:\Users\Jane Doe`), metaIDE leaves the options out and logs a warning (`cmdWouldSplit` in `bus-decorator.ts`). |
| Typed by hand in zsh or bash, Linux | Yes, through the shell integration. Tested. |
| Typed by hand in zsh or bash, macOS | Yes, through the shell integration. Not yet verified on a Mac. |
| Typed by hand on Windows | No. |
| Typed by hand in fish, sh, PowerShell or any other shell | No. |

In the cases with "No", start the agent through a launch setting to get the
tools.

## Minimum versions

The agent bus was tested with these versions
(`MIN_AGENT_VERSION` in `src/main/agent-bus/connect-watch.ts`):

| Agent | Version |
|---|---|
| Claude Code | 2.1.332 |
| Codex (`codex-cli`) | 0.172.0 |
| opencode | 2.4.3 |

Older versions were not tested. They can fail to load the tools.

## Diagnostics

The agent-status tracker reports when a shell runs Claude, Codex or
opencode. If that agent has not connected to the service after 30 s,
metaIDE logs one warning for that start of the shell
(`onAgentState` in `connect-watch.ts`, wired in `wireEvents` in `install.ts`):

```
[agent-bus] <family> in shell N has not connected to metaIDE tools: <reason>
```

The reason is the first that applies, in this order
(`reasonFor` in `connect-watch.ts`):

1. The skip file has a line for this agent: `user alias for <family>`,
   `user function for <family>` or `user-set OPENCODE_CONFIG`.
2. The agent was typed by hand in a shell without the integration (not zsh
   or bash, Windows, or the setting is off): `not started through metaIDE
   options (non-zsh/bash shell, or Windows hand-typed)`.
3. Else: `agent older than <minimum version> or user config overrides`.

metaIDE reads the skip file only at the 30 s mark, and deletes it when the
shell exits.

## Files

metaIDE writes its private files only under `~/.metaide/agent-bus/`
(`busPaths` in `src/main/agent-bus/contract.ts`):

| Path | Content |
|---|---|
| `claude-plugin/` | The Claude Code plugin. |
| `opencode.json` | The opencode config. |
| `shell/zsh/` | The four zsh startup files. |
| `shell/bash/init.bash` | The bash init file. |
| `run/` | One skip file for each shell, named with a random id. |

metaIDE writes these files once at start
(`writeBusFiles` in `src/main/agent-bus/files.ts`):

- It refuses to write a file outside `~/.metaide/agent-bus/`.
- Folders get mode 0700 and files get mode 0600. This applies also to
  folders and files that already exist.
- Each file is written to a temporary file and then renamed, so a reader
  never sees a half-written file.
- No file contains a token. The files refer to the environment variables.

metaIDE overwrites these files at each start. Do not edit them.

## Security model

The service trusts every process that runs as your user, for these reasons:

- A process that runs as your user can read the environment of your shells,
  and with it their tokens.
- The same process can already append lines to the `.metaide/*-outbox.jsonl`
  files, which have the same effect as the tools.

So the agent bus does not change the trust boundary. It protects against
other users and against web pages:

- The service listens only on `127.0.0.1`.
- It refuses a wrong `Host` header and any `Origin` header.
- Each token works only for one live start of one shell.
- The private files are readable only by your user.

## Old chat blocks in CLAUDE.md and AGENTS.md

Older metaIDE versions added a block that starts with
`# metaide-chat-bus@v1` to `# metaide-chat-bus@v4` at the end of a project's
`CLAUDE.md` or `AGENTS.md`. Agents do not need this block any more.

metaIDE offers to remove it. It never removes it without your consent.

1. metaIDE checks `CLAUDE.md` and then `AGENTS.md` of each visible local
   project when a window finishes loading. It checks a project that is
   added later when its first shell starts
   (`installLegacyBlockOffer` in `src/main/agent-bus/legacy-offer.ts`).
2. If a file has a block, a banner shows the project and the file.
3. Select one of these:
   - **Remove**: metaIDE deletes the block. The rest of the file stays as it
     is, byte for byte.
   - **Keep**: metaIDE keeps the block and does not ask again for this
     project. It records the project's path in the setting
     `agent_bus_legacy_declined` (`declineLegacyBlock` in `legacy-offer.ts`).
   - **Not now** (the X button): the banner closes until the next time the
     window loads.

metaIDE removes a block only when it is an exact copy of a block that a
metaIDE version wrote (`classifyLegacyBlock` in `src/main/agent-bus/legacy-block.ts`):

- The block runs from the marker line to the end of the file.
- It must match one of the four known versions, or a v1 block followed by a
  v2 block. CRLF line ends are treated as LF for this comparison only.
- metaIDE checks the file again when you select Remove.
- If you changed the block, the banner shows "Remove it by hand" and has no
  Remove button.
- metaIDE does not read a file larger than 1 MiB.

## Outbox files (deprecated)

The `.metaide/chat-outbox.jsonl`, `.metaide/intent-outbox.jsonl` and
`.metaide/feedback-outbox.jsonl` files still work. metaIDE still reads them,
so an agent that uses an old block still reaches the chat. They are a
fallback only. New agents use the tools, and metaIDE does not describe the
files to agents any more. A later release can remove them.

## When the service does not start

If the service cannot start, metaIDE logs an error and continues
(`installAgentBus` in `src/main/agent-bus/install.ts`):

- Shells start as usual, with no bus variables and no changed options.
- Agents do not get the tools.
- The outbox files still work.

The log line is `[agent-bus] not started; agents keep the outbox files`.

To test this case, start metaIDE with `METAIDE_AGENT_BUS_FAIL=1`. The
service then does not start, and metaIDE logs
`[agent-bus] not started` with the reason `METAIDE_AGENT_BUS_FAIL=1`.

## Where the code is

| File | Responsibility |
|---|---|
| `src/main/agent-bus/contract.ts` | Shared names, paths, environment variables and option lists. |
| `src/main/agent-bus/install.ts` | Starts the service, connects it to shell start and exit events. |
| `src/main/agent-bus/http-server.ts` | The loopback HTTP server and its request checks. |
| `src/main/agent-bus/mcp-handler.ts` | The MCP protocol layer (`@modelcontextprotocol/server`). |
| `src/main/agent-bus/tools.ts` | The four tools. |
| `src/main/agent-bus/instructions.ts` | The instruction text for agents. |
| `src/main/agent-bus/identity-registry.ts` | Tokens and their shells. |
| `src/main/agent-bus/bus-decorator.ts` | Adds the variables and agent options to each shell launch. |
| `src/main/agent-bus/integrations/` | The Claude plugin, the Codex options and the opencode config. |
| `src/main/agent-bus/shell-integration/` | The zsh and bash startup files and the agent functions. |
| `src/main/agent-bus/files.ts` | Writes the private files. |
| `src/main/agent-bus/connect-watch.ts` | The 30 s connection warning. |
| `src/main/agent-bus/legacy-block.ts`, `legacy-blocks.ts`, `legacy-offer.ts` | The offer to remove old blocks. |
| `src/renderer/components/LegacyBlockPrompt.tsx` | The banner for the removal offer. |
