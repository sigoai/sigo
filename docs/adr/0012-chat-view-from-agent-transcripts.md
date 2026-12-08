---
status: proposed
---

# Chat View: Projected from Agent Transcripts While the Terminal Remains the Source of Truth

Sigo positions itself as an ADE built on Herdr. Beyond displaying the raw TUI inside a pane card, agent terminals should be able to toggle into a Chat view (message bubbles, Markdown, collapsible tool calls, and a bottom composer)—especially on mobile, where a 40-column terminal plus IME is cramped. This ADR defines where Chat view data comes from, how terminals map to conversations, which context owns it, and how users return to the terminal.

Verified on 2026-11-27 against `herdr-core` 0.1.22 (71 live local terminals; see [agent chat sources research](../research/agent-chat-sources.md)):

- **Status is already available**: terminals carry OSC 7501 `status` (`state`, `kind`, `progress`, `msg`, `title`), `turn`, and `foreground.pid`, already projected into Inbox per [ADR-0007](./0007-agent-status-inbox.md).
- **All three agents persist structured local transcripts**:
  - Claude Code: `~/.claude/projects/<escaped-cwd>/<id>.jsonl` (append-only JSONL with `text`, `thinking`, `tool_use`, `tool_result` blocks).
  - Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, indexed by `threads` (`rollout_path`, `cwd`) in `~/.codex/state_5.sqlite`.
  - opencode: `~/.local/share/opencode/opencode.db` (`session` / `message` / `part`); the TUI is an HTTP client of a local `opencode serve --service`.
- **Core does not yet know which conversation a terminal is running**:
  - Herdr App's Claude/Codex hooks call `pane.report_agent_session` to report conversation IDs (and `transcript_path` for Claude), visible in `herdr pane list`, but `hc`'s Terminal schema lacks a matching field.
  - Outside core: Claude can reliably map `foreground.pid` → `~/.claude/sessions/<pid>.json` → conversation ID; Codex does not hold rollout files open and `threads` lacks a PID (requiring guesswork by directory + time); opencode shares a single service process so external mapping is impossible.

## Decision

- **The terminal is the single source of truth; Chat view is strictly a projection**: Chat view reads the agent's own transcript files—never scraping screen text and never spawning a parallel SDK or headless process (which would split the TUI and Chat view into two separate conversations and violate "core owns terminal lifecycles").
- **Input goes through the same terminal**: the Chat composer sends via `terminal.send` (paste + Enter), implicitly taking control just like [ADR-0004](./0004-terminal-experience.md), with zero private agent APIs. Draft preservation and unknown-outcome disconnect rules match ADR-0004.
- **Core is the authority for terminal-to-conversation mapping**: propose upstream to `herdr-core` a `conversation: { app, id, path? }` field on `Terminal` reported via OSC 7501 sub-records or equivalent, updated on `/clear` or resume and cleared on exit. Sigo reads only this field without guessing.
- **Transitional mapping until upstream ships**: Companion maps only Claude Code via `foreground.pid` → `~/.claude/sessions/<pid>.json` → `sessionId` → transcript file (reading an explicit mapping written by the agent, never guessing). Codex and opencode Chat views stay disabled rather than guessing by directory and timestamp—showing the wrong conversation is worse than showing none. Once core provides `conversation`, delete the PID lookup.
- **New shared `conversations` context** (at the same shared layer as `terminals`):
  - `/contract`: wire message models and stream events.
  - `/server`: per-agent transcript adapters plus a React-free conversation projection service (shared by Companion and local clients).
  - `/client`: subscription, pagination, and merge logic.
  - Depends on `terminals` (`TerminalAddress`, `status.app`, `foreground`) with no reverse dependency.
- **Unified message model**: adapters normalize transcripts into ordered entries—user message, assistant text, thinking (collapsed by default), tool call + result (collapsed to a one-line summary, expandable), and system notice. Unknown records are dropped and counted rather than failing. Each entry carries a stable source ID for incremental deduplication.
- **Streaming without polling**: opening Chat view returns the latest `N` entries, scrolling up paginates by cursor, and live updates stream incrementally (watching JSONL files from the last read offset; re-reading SQLite on `turn` changes). Streams travel as NDJSON over the end-to-end encrypted relay channel, never entering `PresenceSnapshot`, push payloads, or client disk storage.
- **Block-by-block updates without fake streaming**: because agents append a block only when complete (verified on Claude), Chat view renders block-by-block and represents in-progress generation via core's `status=working` and `progress` instead of faking typewriter output.
- **Follow conversation switches**: when `/clear` or resume changes the terminal's conversation ID, the projection switches to the new conversation and inserts a "New conversation" divider; older entries remain scrollable above while input targets the current conversation.
- **Fail safe to TUI on unknown formats**: adapters declare supported agent versions; unsupported versions or repeated parse failures mark Chat view unavailable with a reason and fall back to the TUI.
- **Requests inside Chat view**: when a terminal is `blocked`, a request card appears at the bottom showing `status.msg`. For `permission` or `question` requests, it offers the same quick-reply keys (`1`–`9`, `enter`, `esc`), verifying request identity per [ADR-0007](./0007-agent-status-inbox.md) before sending; when options cannot be inferred, it shows an "Open in terminal" action switching to TUI.
- **View mode stored locally per device**: whether a pane shows TUI or Chat is stored locally per device and terminal address—never in `LayoutDocument`. Defaults: TUI on Desktop/Web, Chat on mobile. Terminals without a conversation (plain shells, `lazygit`, unsupported agents) show a disabled toggle with an explanation rather than hiding the control so pane headers stay consistent.
- **Local terminals first; remote targets later**: remote `hc machine` terminals (e.g., `tx/t5`) keep their transcripts on the remote machine. Core's `file.read` already supports `on` and `offset`, but without `conversation.path` from core we do not know which remote file to read. Remote Chat view therefore waits for upstream `conversation.path` rather than attempting cross-machine PID mapping.

## Requested upstream `herdr-core` capabilities

1. **Conversation reference**: `conversation: { app, id, path? }` on `Terminal` with change events—required for Codex, opencode, and remote machines.
2. **Structured request options**: explicit choice labels and key bindings on `blocked` requests so Chat view and Quick Reply can render native buttons beyond numeric keys.

## Terminology

To avoid colliding with `CoreSession`, `AccessSession`, and `AccountSession`, agent sessions are called **Conversation** rather than "session":

- **Conversation**: a context thread maintained by an agent program with an agent-assigned ID; one terminal can run multiple conversations sequentially.
- **Transcript**: the local file or database records written by an agent; Sigo reads it read-only.
- **Chat view**: the pane view rendering a transcript as messages while sending input through the underlying terminal (as opposed to Terminal view / TUI).

## Consequences

- Each agent needs its own adapter maintained against anonymized real transcript fixtures as formats evolve.
- V1 supports Chat view only for Claude Code; the UI must clearly state that Codex and opencode await upstream support.
- The transitional Claude PID lookup is explicitly tracked for deletion once core exposes `conversation`.
- Transcripts contain code, command output, and potentially secrets, so they inherit terminal security guarantees: end-to-end encrypted in transit, invisible to the service, never persisted on clients.
- Device-local view mode preference is a new persistence key to register in [Storage Dictionary](../agents/storage-dictionary.md).
- Switching between TUI and Chat keeps the pane card shell (header, status, position, size) unchanged and does not count as taking control.
- **Sending from Chat view does not resize the PTY**: Chat view has no terminal viewport; resizing the PTY to 40 columns when sending from mobile Chat would crush a TUI open on desktop. Sending from Chat acquires input ownership while keeping the current PTY dimensions; the first input after switching back to Terminal view resizes to that device's viewport per ADR-0004 (an exception to fold into ADR-0004 when finalized).
