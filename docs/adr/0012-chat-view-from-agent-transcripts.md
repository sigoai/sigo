---
status: accepted
---

# Chat View: Always a View of a Core Terminal, Fed by Transcripts or a Chat Bridge

Sigo positions itself as an AI workbench built on Herdr ([ADR-0055](./0055-ai-workbench-positioning.md); originally framed as an "ADE"). Agent terminals can switch between the terminal view (TUI) and a [Chat view](../../GLOSSARY.md) with message bubbles, Markdown, collapsible tool calls, and a bottom composer. This matters most on mobile, where a 40-column terminal plus IME is cramped. Products like t3code and Orca get a richer chat by having the app itself run the agent through a structured protocol. This ADR decides how far Sigo follows them. The deciding constraints are each vendor's rules for third-party products, and the preference for a stable, efficient design over feature parity: gaps that follow from these physical limits are accepted.

Facts verified locally and against vendor docs (2026-11-27, see [agent chat sources research](../research/agent-chat-sources.md); updated 2026-12-08/09, with the [chat view prototype findings](../prototypes/chat-view/FINDINGS.md)):

- **Status already exists**: terminals carry OSC 7501 `status` (`state`, `kind`, `progress`, `msg`, `title`), `turn`, and `foreground.pid`, projected into Inbox per [ADR-0007](./0007-agent-status-inbox.md).
- **Core does not know a terminal's conversation**: `herdr-core` 0.1.23 still has no `conversation` field. Herdr App's own hooks report session IDs to the Herdr App socket, not to core. A program launched as a single command is the terminal's `foreground.pid` (a compound command leaves the shell there), and core accepts OSC 7501 status from any `app` name (verified).
- **Claude Code** writes `~/.claude/projects/<escaped-cwd>/<id>.jsonl` and maps `foreground.pid` -> `~/.claude/sessions/<pid>.json` -> session ID; that file switches within 0.2 s of `/clear` or resume (verified on 2.1.339). Anthropic forbids third-party products from driving Claude with a user's Pro/Max login (Agent SDK or `claude -p`); a user running the unmodified `claude` binary with their own login is allowed, including when a platform hosts it.
- **Codex 0.174** writes `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and does not keep it open. Lifecycle hooks are stable: every hook receives `session_id` and `transcript_path`. A `SessionStart` hook and its trust hash passed only with `-c` run with no review prompt and no `config.toml` write (verified). The hook fires only when a message is submitted, never while idle: on the first message (`source: "startup"`) and on the first message after `/new` (`startup`), `/clear` (`clear`), resume (`resume`, same ID), or fork (`fork`); the rollout file already exists by then (verified). `codex app-server` supports several clients on one thread, but OpenAI states "App-server authentication has never been permitted for commercial or hosted services".
- **Antigravity (`agy` 1.5.27)** offers `agy acp`, an ACP server over stdio with one client per process; it has no supported shared server a TUI could also join. `session/load` in a fresh process replays the history and keeps the context. Two processes on one conversation see nothing of each other, and the later writer silently drops the other's turn; the TUI opens a held conversation without warning and the last writer wins there too (verified). ACP sessions start in mode `default`, which sends `session/request_permission` with Allow-once and Deny-once options before edits; replies stream as sentence-sized chunks about every 115 ms after separate thought chunks; `session/cancel` ends a turn as `cancelled` within milliseconds and keeps its partial text (verified). Account and service errors arrive as ordinary message text with `end_turn`. Google's terms (clause 6) allow wrapping the unmodified CLI in a third-party UI via ACP and running it headless, and forbid using its OAuth tokens outside the official runtime.

## Decision

- **A Chat view is always a view of a core terminal.** Each conversation has exactly one agent process, and that process runs in a terminal whose lifecycle core owns. Layout, Inbox, takeover, and multi-device access therefore work for Chat exactly as for terminals.
- **Vendor rules decide each agent's path.** If a vendor supports a path for third-party products, Sigo may use it; if a vendor forbids it, or its docs do not cover Sigo's case, Sigo does not.
- **A Chat view has one of two sources:**
  - **Transcript**: Sigo reads the agent's own transcript read-only, and the composer sends input through the same terminal (`terminal.send`, paste + Enter). It never scrapes screen text. Stop asks core to press the agent's own stop key (`terminal.interrupt`), and the stopped turn shows from the transcript ([decision 0108](../design/decisions/0108-chat-stop.md)).
  - **Chat bridge**: Sigo's own program `sigo chat <agent>` runs as the terminal's program and drives the agent through the vendor's protocol (ACP). It shows a minimal text interface in the terminal view, reports status via OSC 7501, and serves live content to Companion, which finds it by `foreground.pid`. The composer talks to the bridge: Stop cancels the turn through ACP, and Chat shows the agent's own settings and slash commands as it reports them ([decision 0109](../design/decisions/0109-chat-agent-settings-and-commands.md)).
- **Agents in V1:**

  | Agent                               | Source                     | Which terminals get Chat                                                     |
  | ----------------------------------- | -------------------------- | ---------------------------------------------------------------------------- |
  | Claude Code                         | Transcript                 | Any terminal running `claude` (PID lookup)                                   |
  | Codex                               | Transcript                 | Only Codex terminals Sigo launches; a user-typed `codex` shows Chat disabled |
  | Antigravity (`agy`)                 | Chat bridge over `agy acp` | Only bridge terminals; a user-typed `agy` shows Chat disabled                |
  | Others (opencode, other ACP agents) | None                       | Disabled with a reason                                                       |

  The bridge is a generic ACP client: adding another ACP agent takes a check of that vendor's terms and one configuration entry.

- **Conversation mapping is exact or absent.** Core remains the intended authority (see the upstream request below). Until it ships:
  - Claude: `foreground.pid` -> `~/.claude/sessions/<pid>.json`.
  - Codex: Sigo launches Codex with a `SessionStart` hook and its trust hash passed via `-c`. The hook reports `session_id` and `transcript_path` to Companion for that terminal when the first message is submitted, and again on the first message after `/new`, `/clear`, resume, or fork. Before the first message Chat shows that no conversation has started; after a switch, Chat keeps the previous conversation until the next message. The hook writes its input to a report file named by a random launch token, and the terminal carries the token as the label `sigo.codex-chat`. The label, not the hook's parent process, ties the report to the terminal: an npm-installed `codex` runs the native binary as a child, so the hook's parent would not be core's `foreground.pid`, and a token cannot be reused the way a process ID can. A paginated fork's rollout starts where its parent's lines end (`history_base`), so Chat reads the start of the parent's rollout before the fork's own lines.
  - Bridge: the bridge creates its conversation with `session/new`, so it knows the ID. The create menu gives each bridge terminal a new id in its command, under which the bridge records its conversation (`<state>/chat-bridges/conversations/<id>.json`); when the same command runs again, after a rerun or a restart, it reopens that conversation with `session/load`, which replays the history. It opens no other conversation: Sigo offers no way into a conversation agy already has, because a second writer would silently drop turns. Account and service errors show as the agent's messages; a signed-out agy (ACP `auth_required`) leaves Chat unavailable while the bridge's terminal asks the user to sign in by running `agy`, and Chat opens once they have. The bridge drives agy 1.5 up to the next major, from `agy --version`; outside that, Chat is unavailable and the terminal still works. An image pasted into Chat goes to the agent as image content when it declares image input in `initialize`; otherwise Chat greys out attaching images (decision 0107). It listens on a local socket named by its own process ID (`<state>/chat-bridges/<pid>.sock`, private to the user), so Companion finds it from `foreground.pid` once the terminal reports the bridge's app (`agy`); the agent's own TUI reports `antigravity` and has no Chat. The bridge sends the conversation so far when Companion connects, then each entry as the agent streams it; a streamed chunk is marked `continues` and joins the message or thinking before it. The create menu runs the bridge with the host's own runtime (the CLI's Node, or Desktop's Electron binary as Node) and labels the terminal `sigo.chat-bridge`, which tells clients without the raw app, such as the phone, that Chat is available.

  Sigo launches Codex and the bridge as a single command (no `&&`, `;`, or pipes), so core's `foreground.pid` is the program itself. Sigo never guesses by directory and time. A wrong conversation is worse than none. Both transitional mappings are deleted once core exposes `conversation`.

- **One writer per agy conversation.** agy has no lock, so Companion keeps at most one bridge per conversation, and a bridge opens only conversations it created; Sigo never offers to open an agy conversation started elsewhere. If a user opens a bridge's conversation with `agy` outside Sigo, turns can still be lost, and Sigo cannot detect it.
- **New shared `conversations` context** at the same layer as `terminals`:
  - `/contract`: wire message models and stream events.
  - `/server`: per-agent transcript adapters, the bridge's ACP client, and a React-free projection service.
  - `/client`: subscription, pagination, and merge logic.

  It depends on `terminals` (`TerminalAddress`, `status.app`, `foreground`), with no reverse dependency.

- **Unified message model**: both sources normalize into ordered entries: user message, assistant text, thinking (collapsed by default), tool call + result (one-line summary, expandable), and system notice. Unknown records are dropped and counted, not fatal. Each entry has a stable source ID for incremental deduplication.
- **Streaming without polling**: opening Chat returns the latest `N` entries, scrolling up paginates by cursor, and updates stream incrementally (transcripts are watched from the last read offset; the bridge pushes protocol events). Streams travel as NDJSON over the end-to-end encrypted relay channel, never in `PresenceSnapshot`, push payloads, or client disk storage.
- **Fidelity follows the source**:
  - Transcript Chat renders block by block. Agents append whole blocks, so in-progress work shows through `status=working` and `progress`, never fake typing.
  - Bridge Chat renders message chunks as the protocol delivers them, and the protocol's structured permission requests. A request can be answered from any device; the first answer wins and settles it everywhere. The bridge reports a waiting request as `blocked`, `kind=permission`, with the question as `msg`, and reads one key per option in its terminal; Chat's card sends that key through Quick reply, whose request identity settles it on every other device ([decision 0106](../design/decisions/0106-bridge-permission-card.md)).
- **V1 interface scope** (both sources): Markdown, code highlighting, collapsed tool calls and thinking, the request card, upward pagination, "New conversation" dividers, inline diffs for file edits, `@` file references, image paste ([ADR-0027](./0027-terminal-image-paste.md)), and nested subagent summaries.
- **Follow conversation switches**: when `/clear` or resume changes the conversation, Chat switches to it and inserts a "New conversation" divider; older entries stay scrollable above.
- **Requests in transcript Chat**: when a terminal is `blocked`, a request card shows `status.msg` with the quick-reply keys (`1`-`9`, `enter`, `esc`). It verifies request identity per [ADR-0007](./0007-agent-status-inbox.md) before sending. When options cannot be inferred, it offers "Open in terminal".
- **Fail safe**: adapters and the bridge declare supported agent versions. Unsupported versions or repeated parse failures make Chat unavailable with a reason, and the pane falls back to the terminal view.
- **View mode stored locally per device** (never in `LayoutSnapshot`):
  - Desktop and Web restore the pane's saved view. New panes use the most recent Terminal or Chat choice on this device. A command that opens the terminal affects only its own pane.
  - Before the first choice, transcript terminals open in Terminal on Desktop and Web. Bridge terminals and mobile default to Chat.
  - Terminals without Chat show a disabled toggle with the reason rather than hiding it.
- **Availability**: Chat works on every environment where Companion runs (local computers, self-hosted servers, cloud environments). Remote machine targets wait for core's `conversation.path`, since their files are on another machine.
- **No hand-off between a bridge and the agent's own TUI in V1.** Moving a conversation from `sigo chat agy` to `agy --conversation <id>` would leave that terminal without Chat, and two runtimes on one agy conversation silently drop turns.

## Requested upstream `herdr-core` capabilities

1. **Conversation reference**: `conversation: { app, id, path? }` on `Terminal` with change events. This unlocks user-typed Codex and agy terminals and remote machines, and lets Sigo delete its transitional mappings.
2. **Structured request options**: choice labels and key bindings on `blocked` requests, so transcript Chat and Quick Reply can render native buttons.

## Considered options

- **Sigo runs protocol sessions itself, outside core** (the t3code/Orca model). Rejected: the agent process would live in Companion, so quitting Sigo or restarting Companion would cut running turns. It could not sit in `LayoutSnapshot`, which takes only standard fields. Inbox would need a second source, and remote machines could not run it. A Chat bridge inside a core terminal gets all of these from existing terminal machinery.
- **Attach Sigo to `codex app-server` as a second client beside the Codex TUI.** Technically supported, but rejected: OpenAI does not permit app-server authentication for commercial or hosted services, and Sigo's official service is paid and hosts cloud environments. Revisit through OpenAI's Sign in with ChatGPT partner program.
- **Claude Agent SDK or `claude -p`.** Forbidden with subscription logins. With API keys it is allowed but serves few users and carries branding rules, so it is dropped.
- **Map Codex terminals through `logs_2.sqlite` process IDs.** Rejected: it is a private, pruned schema, and a plain `codex` attaches to the shared daemon, so the process ID identifies the daemon rather than the terminal.
- **Install hooks into users' agent configuration.** Rejected: Sigo would own their install and upgrade, and Herdr App's own hooks already occupy that place.
- **Guess the conversation by directory and timestamp.** Rejected: showing the wrong conversation is worse than showing none.

## Consequences

- Each transcript format needs an adapter tested against anonymized real fixtures. New Codex rollouts use a paginated format with an `ordinal` field per line.
- The Codex trust hash mirrors Codex's internal hook fingerprint and must be rechecked on each Codex upgrade. A mismatch shows Codex's own hook review prompt rather than failing silently. Codex launched this way runs in its own process instead of the shared app-server daemon. `codex-hook-trust.mjs selftest` checks the hash against Codex's own fixture.
- Sigo maintains the Chat bridge: an ACP client, its minimal text interface, and a local endpoint for Companion. Because agy reports account and service errors as message text, the bridge shows them as agent messages rather than detecting them. During probing, Google once gated the account ("Verify your account to continue") after several ACP sessions in quick succession; it cleared once the user used agy normally, and the user, not Sigo, resolves such gates in a browser. Untested (see the [findings](../prototypes/chat-view/FINDINGS.md)): whether agy ever offers allow-always or reject-always options.
- Vendor terms change; recheck the cited sources before adding an agent or changing a path.
- Transcripts and bridge streams contain code, command output, and potentially secrets, so they inherit terminal security guarantees: end-to-end encrypted in transit, invisible to the service, never persisted on clients.
- The device-local view mode preference is a new key to register in the [Storage Dictionary](../agents/storage-dictionary.md).
- Switching views keeps the pane card shell (header, status, position, size) unchanged and does not count as taking control.
- **Sending from Chat does not resize the PTY.** Chat view has no terminal viewport, and resizing to 40 columns when sending from mobile would crush a TUI open on desktop. Sending acquires input ownership but keeps the current PTY size; the first input after switching back to the terminal view resizes per [ADR-0004](./0004-terminal-experience.md). This is an exception to fold into ADR-0004 when it is finalized.
