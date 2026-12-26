# IDE Chat + Collaboration — Design

**Date:** 2026-12-25
**Owner:** Willie
**Status:** Draft — awaiting approval before planning

## Intent

Make metaIDE the place where a team of humans and AI agents develops a large project together. Chat, presence, and project hand-over stop being three separate tools and become one spine the IDE is built around.

The current Chat tab works, but it sits off to the side like a bolted-on messenger. The project-transfer flow we just shipped works, but you have to leave the chat to use it. Agents running in shells don't appear anywhere in the chat at all. Over the next three ship cycles, the IDE grows a collaboration layer where branches, people, agents, chat, and project state are visible in one view, and handing a project over is one click inside that view.

## Why now

- The team-of-humans-plus-agents working style is new, and no IDE is built for it. Live-share-style shared cursors fight the way agents work — agents emit changes in bursts, and a shared-cursor model turns every refactor into conflict theater. The right unit of collaboration is the **branch**, not the keystroke.
- The P2P plumbing for file + git-state transfer already exists (`drops.upload*` + `projects.importFromStaged`). We can reuse it instead of inventing it.
- The agent chat bus already exists in `.metaide/chat.jsonl`. It can become the inbound half of @-mentioning an agent.

## Goals

- **One place to see what's happening.** A persistent left-side panel shows every active branch in the current project, who's on it, which agents are running on it, how far ahead/behind main it is, and its unread chat count — in that order, at a glance.
- **Hide it whenever you want.** The panel is collapsible to a thin icon strip, fully dismissible via shortcut and View menu, and remembers its last state per window. Heads-down coding without the panel in view is a first-class mode, not an edge case.
- **Chat belongs inside, not beside.** Project, branch, and global channels live in the same panel; clicking a row opens the thread in the main area or a right-side pane, not in a separate window.
- **Create channels in-IDE.** A dev can make a project channel, a branch channel, or a global channel without leaving the IDE.
- **Hand-over is one action.** "Take over this branch" transfers the project state (files + git + agent memory) to the receiver using the existing P2P bundle pipe. The previous owner's local copy of that branch becomes read-only until they ask to resume.
- **Agents are chat members.** Each Claude agent running on a user's machine appears as a real metaproject user. @-mentioning an agent on a branch re-tasks it through the same chat bus the agent already reads.
- **Mix of channel scopes.** Branch-scoped (default home for work on that branch), project-scoped (design decisions, standups), and global/personal (coffee, announcements, DMs).

## Non-goals

- Live cursors or operational-transform co-editing. Not in this project. Agents and humans editing the same file at the same time is out of scope; we route around the problem by making the branch the unit of ownership.
- Replacing GitHub/GitLab for code review. Merges and PR review still happen on the forge. This spine informs who's working on what before merge; it doesn't replace merge review.
- Replacing Slack for the team's general chatter. Project/branch channels are what we're building; a general-purpose team messenger is not the mission.
- A WebRTC voice/video layer. Not now.

## Anti-goals (what would make this a failure even if it technically works)

- A chat UI that duplicates what Slack and Linear already do but worse. If a user would rather alt-tab to Slack than talk in metaIDE, we've failed.
- A collaboration layer that only works when every dev is on the same local network. The P2P fallback uses the existing relay; cross-WAN pairs must work.
- A presence view that shows stale information. If the branch panel says "Claude is working on auth" and Claude stopped two hours ago, the panel is a lie and the user will stop trusting it.
- Forcing a workflow change. Devs should still be able to work the normal git-branch way and merge on the forge; this just makes the group-of-humans-and-agents case easy on top.

## Constraints

- **Branch-centric, not keystroke-centric.** The unit of work is a branch. Presence, chat scope, and hand-over all pivot off the branch name.
- **Reuse, don't duplicate.** The P2P upload/import pipe (from the project-transfer feature we just shipped), the agent chat bus (`.metaide/chat.jsonl`), the fleet presence system, and the metaproject chat server are all reused. We extend them, we don't replace them.
- **Agents are real metaproject accounts.** Each running Claude agent on a device is provisioned a metaproject user (`claude-willie-macbook-auth` for a Claude on `willie-macbook` currently assigned to the `auth` branch). The user list, @-mention autocomplete, and routing all flow through the real server.
- **Workspace grant is the gate.** Receiving a hand-over, taking a branch over, and letting agents send on your behalf all require the existing P2P workspace grant. No new permission dialogs on top of that.
- **Ship order is A → B → C.** Each phase lands on main, is useful alone, and sets the next phase up.

## The design, in parts

### Phase A — Branch panel, channel creation, chat polish

The visible foundation. After this ships, the IDE has a new left-side panel and the Chat tab is replaced by a smoother chat view opened from that panel.

**The branch panel (new):**

- Lives on the left edge of the main window, between the activity bar and the file tree. Collapsible to a thin icon strip, and fully hideable via shortcut (⌘⇧C) or View menu. The hidden/collapsed/expanded state is remembered per window.
- Header: project name + a `+` button for creating a channel or starting a new branch.
- Body: one row per branch in the project, ordered by recent activity.
  - Row: branch name (bold if you own it), **your own** avatar if you're on it, ahead/behind main (from local git).
  - Row click → opens the project chat thread filtered by that branch's name (a client-side filter in Phase A), plus the branch ref in the header so you know which one you're reading.
- Below the branch list: **Project channels** (design, standups, random). Below that: **Global / DMs**.
- Unread sort pushes rows with new chat to the top of their group. A `★` marker lets a user pin a row to the top.

**Phase A presence scope (my call):** rows show local git branches + your own avatar only. Multi-user avatars, agent dots, and cross-machine presence land in Phase B — they depend on the agent-account work and the per-branch presence RPC. If the panel shipped with real agent dots in Phase A, we'd have to pull most of Phase B forward, which defeats the ship-in-three-phases plan.

**Phase A branch-channel data (my call):** channels remain project-scoped (as the server models them today). Branch-rows get per-branch unread counts in Phase B, once we introduce either a `branch_name` field server-side or a convention (channel name `proj/<project>/<branch>`). Phase A users still get the panel, the branch list, project chat, and channel creation — just not a dedicated chat room per branch.

**Old Chat tab (my call):** the existing Chat tab stays alongside the new panel through Phase A (one menu entry, both surfaces). The tab is removed in Phase B when the new panel's feature set is a strict superset.

**Channel creation:**

- `+` menu offers "New project channel" and "New global channel". Form fields: name, description, private/public, which project it's attached to (if any). Branch-scoped channels are **Phase B**, not A — they depend on the agent-account work, and server-side they may need a new `branch_name` concept.
- Calls a new `metaproject:create-channel` IPC route against `POST /api/projects/<pid>/chat/channels/` — **confirmed to exist on the server** (`markdown-editor/app/routes/desktop_chat.py:146`). The IDE client (`src/main/metaproject/client.ts`) just never called it; Phase A adds the client method + IPC + UI. No server-side work needed.

**Chat view polish:**

- Hover actions on each message: reply, edit (own), delete (own), copy link.
- @-mention autocomplete already works; extend it to match the users surfaced by the new panel.
- Composer gains Shift-Enter hint and markdown preview toggle.
- **Attachment upload works in Phase A.** The server already has `POST /api/projects/<pid>/chat/channels/<cid>/messages/<mid>/attachments/` (`markdown-editor/app/routes/desktop_chat.py:769`); the IDE just hasn't wired an upload path yet. Phase A adds a client method + a drop-target on the composer. (Earlier draft wrongly pointed this at the P2P `drops.upload*` pipe, which is a different transport; corrected.)
- Edit/delete your own message: the server endpoints exist (`PATCH` / `DELETE` on the message route); the client needs methods for them.
- Error states stop reading "Could not load chat channels" and read the actual cause (session restoring, server offline, no origin configured) with a one-click retry.

**What's visible after A ships:**

- You open metaIDE, the panel is there, you see every branch and channel in your project, you glance at the unread badges to see where the day's energy is, you click into a channel and use it like a real messenger.

### Phase B — Agent accounts, hand-over flow, @-tasking

The collaboration teeth. After this ships, agents are first-class chat members and project hand-over happens from the chat.

**Agent accounts:**

- On first run per device, the IDE registers one Claude account per running agent against metaproject. Account name convention: `claude-<device-shortname>-<branch-shortname>` (e.g. `claude-willie-macbook-auth`).
- The account is tied to the device's workspace grant. If the grant is revoked, the account's token is revoked.
- Account shows the agent's current status in its presence (active / idle / stopped), matching the branch panel's dot color.

**@-tasking an agent:**

- @-mentioning an agent in a branch channel appends the message to that agent's `.metaide/chat.jsonl` as an inbound stanza. The agent's shell already watches this file.
- The agent posts back to the same channel as itself; the branch panel's dot pulses when it's typing.

**Hand-over flow:**

- A branch row has a "Hand over…" menu item. It picks a receiver from the fleet (reusing the peer picker we built for the P2P transfer).
- Hand-over = send the project bundle (existing `drops.upload*` + `projects.importFromStaged`) to the receiver's chosen root, post a chat message in the branch channel saying "Willie handed `auth` to Thabo", and mark the sender's local copy of that branch as observer-only. The sender can still read; agents on their side of that branch are paused.
- Receiver gets a notification in the branch channel. On accept, their IDE opens the imported project and the branch loads.
- "Take over" is the receiver-initiated inverse: anyone with the workspace grant can request a hand-over from the current owner.

**What's visible after B ships:**

- The team-of-humans-and-agents experience: you can see what an agent on another machine is doing, @-mention it to redirect it, hand a branch off between humans without losing the agent context.

### Phase C — Preview, DMs, reactions, search, polish

The things you only notice after you live in it. All of these ride on existing server endpoints — no server work.

- **Live branch preview.** Clicking a branch row (on someone else's machine) streams a read-only tree of their current state so you can review files before deciding to take the branch over. Uses the P2P file tree RPCs already in `src/shared/p2p-contract.ts`.
- **DMs.** Server has a full `chat/dms/<thread_id>/` surface (participants, messages, reactions, attachments — all already there). The IDE wires the client, and the panel gets a DMs section at the bottom.
- **Reactions.** Server exposes `POST .../messages/<mid>/reactions/`; wire + hover-menu reaction picker.
- **Search.** Keyword search across channels (server exposes this; the IDE just needs the UI).
- **Scheduled messages & forum/thread channels.** Server has both (`desktop_scheduled.py`, `chat_forum_posts`). Decide at the start of Phase C whether to expose them or scope them out.
- **⌘K channel/DM jumper.** Fuzzy over everything in the panel.

## What's left to the builder

- The exact visual rhythm of a branch row: how tight, how much metadata before it becomes noise. Builder picks, we iterate on the first mockup.
- The default width and the resize/collapse behavior of the panel.
- Keyboard shortcuts for jumping between rows and opening the chat side-by-side with code.
- The exact copy and visual treatment of the "Hand over" confirmation and "Observer mode" affordance.
- How the agent account's display name is formatted when the branch changes (rename, follow the branch, or stable identity per shell).
- Error and reconnect states for the branch panel (relay down, peer offline, grant revoked).
- Whether branch rows show commits or only the branch summary (commits probably Phase C; need to check density).

## Open questions the builder should answer before coding

- **Agent account provisioning:** we have not yet looked at whether the metaproject server allows an automated client to register a user. If it requires a human-approved signup, the builder should design a one-time per-device flow where the human confirms in the browser. If it allows programmatic signup with a device token, that's simpler.
- **Branch scope and the metaproject channel model:** server channels have a `project_id`. A "branch channel" is new vocabulary — most naturally a channel with `project_id` set and a `branch_name` field we add, or a convention like channel name `proj/<project>/<branch>`. Builder picks after reading `src/main/metaproject/client.ts`.
- **Observer mode enforcement:** the post-hand-over read-only state on the sender's side — do we enforce via git (detach HEAD, no commits allowed) or in the IDE's UI only (users can still commit if they override). Recommend UI-only for Phase B, upgrade to git-level in Phase C.

## Success criteria

- Phase A: a user who uses metaIDE for a day can glance at the panel to see every branch in their project + every project channel's unread state, create a channel without leaving the IDE, and prefers using the new chat view over the old Chat tab. Full "no need for Slack" feel is a Phase B success criterion once presence is real.
- Phase B: a two-person team hands a branch back and forth at least twice in one workday without a merge conflict or a lost agent context.
- Phase C: ⌘K and search are used daily by someone on the team within a week of landing.

## References

- Existing P2P transport: `src/main/p2p/transport.ts`, `src/main/p2p/rpc.ts`, `src/shared/p2p-contract.ts`.
- Project bundle + transfer (shipped this week): `src/shared/project-bundle.ts`, `src/main/project-bundle/*`, `src/main/ipc/register.ts` (`projects:send-to-peer`).
- Agent chat bus: `.metaide/chat.jsonl`, intent-watcher in `src/main/`.
- Current chat UI: `src/renderer/components/ChatTab.tsx`, `src/renderer/metaproject/chat-state.ts`.
- Metaproject client: `src/main/metaproject/client.ts`, `src/main/metaproject/ipc-handlers.ts`.
- **Metaproject server (external repo at `~/Documents/Projects/markdown-editor`).** Key surfaces already implemented:
  - Channels CRUD, membership, moderation: `app/routes/desktop_chat.py:135-337`.
  - Messages CRUD + attachments + reactions + read receipts: `app/routes/desktop_chat.py:460-779`.
  - DMs (threads, participants, messages, reactions, attachments): `app/routes/desktop_chat.py:401-676`.
  - Scheduled messages: `app/routes/desktop_scheduled.py`.
  - Forum channels (`chat_forum_posts` table): `app/models/chat.py:1659`.
  - The IDE client surface in `client.ts` wires a small fraction of this; most of Phase A and all of Phase C is "expose what the server already does."
