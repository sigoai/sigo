---
status: accepted (amended by ADR-0087, ADR-0099 and ADR-0102)
---

# Chat View Is Always a View of the Agent's Own Interactive Program

> Amended by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): on Desktop, the Chat view is native TSX inside the pane backed by `sigo-conversation-client` snapshots; Web retires the workbench and has no Chat view.

> Amended by [ADR-0099](./0099-agent-command-lists-from-short-lived-processes.md): the Host daemon may start a short-lived agent process (Claude Code's control protocol, `codex app-server`) only to read the agent's list of commands and skills. It opens, resumes and writes no **Conversation**, so "never starts a second agent process for a **Conversation**" stands, and a protocol process per conversation stays rejected.

> Amended by [ADR-0102](./0102-one-chat-state-computed-by-the-host.md): the Host daemon computes one Chat state for every client (`ChatService` replaces `ConversationsService/Channel`), Web and Mobile have the Chat view, and what Sigo cannot read is a live panel in Chat instead of `Needs the terminal`.

A **Chat view** used to depend on how the agent was started ([ADR-0012](./0012-chat-view-from-agent-transcripts.md)). Claude Code always had one, Codex had one only when Sigo started it with its hook, and Antigravity had one only inside a **Chat bridge**: a Sigo program driving `agy acp`, which replaced agy's own terminal interface. When the Host daemon moved to Rust (SIGO-874), the Create menu stopped starting the bridge, so no agy terminal has a Chat view now. The rules were also impossible to explain to users: a hand-typed `agy` never had Chat, a bridge conversation could not move into agy's own interface, and the bridge's terminal view was not the agent's.

We decided that **every agent terminal runs the agent's own unmodified interactive program, and Chat is only a second view of it**, like the terminal view. Sigo never starts a second agent process for a **Conversation**, never hands a conversation from one process to another, and never forks one. Any terminal with a supported agent can switch between the two views at any time on Desktop or Mobile (amended by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md); Web has no workbench or Chat view), however the agent was started. The Chat bridge is removed.

## How each agent is read

The **Chat view** is fed by reading the **Transcript** the agent writes on its environment. Messages go in as a paste plus Enter, and requests are answered with the agent's own keys. Each agent is one adapter in the Host daemon behind one interface: **resolve** the terminal's conversation, **read** its transcript, **detect** a pending request, and **answer** it.

| Agent       | Conversation resolved from                                                | Transcript                                                          | Requests and questions                                                                                    |
| ----------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Claude Code | Its PID file (`~/.claude/sessions/<pid>.json`)                            | Its project JSONL                                                   | PermissionRequest hook when Sigo launched it; `AskUserQuestion` from the transcript; otherwise the screen |
| Codex       | The newest rollout its own process holds open                             | Its rollout JSONL                                                   | PermissionRequest hook when Sigo launched it; `request_user_input` from the rollout; otherwise the screen |
| Antigravity | The presence lock its process holds open (`presence/<conversation>.lock`) | `brain/<conversation>/.system_generated/logs/transcript_full.jsonl` | The screen only; its prompt text is stable and digit keys answer it                                       |

Measured on agy 1.5.32 and codex-cli 0.177.4; the probes and their findings (`docs/prototypes/chat-view-over-tui/FINDINGS.md`) are kept on branch `prototype/chat-view-over-tui`, commit `e85e3433f`.

## Rules

- **One way to resolve per agent, for every launch.** A conversation is found from the agent's process, not from how it was started. A conversation that cannot be resolved for certain shows Chat as unavailable with its reason; Sigo never guesses by folder or time. Hooks only add what the process cannot show (Claude Code and Codex permission requests), and they go in per launch (`--settings`, `-c`), never into the user's global agent configuration. agy gets no hooks: its only per-launch path, `--add-dir`, would also show the agent an extra folder, and its `PreToolUse` fires on every call, so it cannot tell whether a prompt will appear.
- **Codex starts with `--no-daemon`.** In its default mode a shared app-server daemon holds every rollout, so the terminal's own process cannot be matched to its conversation. Sigo launches Codex with `--no-daemon`, which herdr-core already requires. A hand-typed Codex in daemon mode shows Chat as unavailable, with the reason.
- **Never type blind.** Before every send or answer, the adapter reads the screen and confirms the agent is at its normal input or at a request it recognizes. Anything else, such as an update prompt, a trust dialog, a picker or an unknown request, makes Chat show `Needs the terminal`. One tap switches to the terminal view, and the view switches back once Chat's own detour is resolved. During probing, typed text accepted a Codex self-update prompt.
- **Never report an unsent message as sent.** When the agent does not start on a message, the Host daemon looks at the agent's input again. If the message is still there, it presses Enter once more; if it stays there, the send fails and Chat says that the terminal has unsent text. A panel the user or a command such as `/status` opened takes the keyboard, so Chat needs the terminal until it is closed.
- **Never drop the user's typing.** If the agent's own input holds text that Chat did not put there, Chat asks before sending: `Replace and send` or `Open terminal`. A message the agent handed back after Stop is already in the composer ([decision 0119](../design/decisions/0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §8), so it is cleared without asking.
- **Strict version gate.** Each adapter declares the version range it has verified (agy `>=1.5.32 <1.6.0`, a patch range inside one minor version), and recorded transcript and screen fixtures guard it in CI. Outside the range Chat is unavailable and the terminal view still works.
- **The view is per device.** Each device remembers the view per terminal. Phones open Chat by default, Desktop opens the terminal view (with Chat rendered natively inside the same pane per [ADR-0087](./0087-native-desktop-workbench-on-nsh.md)), Web has no Chat view, and the choice is never synced.
- **Remote machines wait for core.** Terminals on a **Remote machine** keep only the terminal view until herdr-core can report a terminal's conversation and read its files. Only the adapter's resolve step changes then. Running discovery and file reads over SSH from the Host daemon is ruled out.

## Considered Options

- **Keep a protocol process per conversation (ACP, `codex app-server`, Claude stream-json), as Orca's structured sessions do.** It gives token streaming, structured permission options and settings. Rejected: the agent's interface and a protocol process cannot write one conversation at once (both [ADR-0012](./0012-chat-view-from-agent-transcripts.md) and Orca verified that the later writer silently drops the other's turn). Switching views would therefore mean closing one process and resuming or forking in the other. Hand-typed agents would have no Chat, and the terminal view would not be the agent's own.
- **Keep the bridge for agy only.** Rejected: two mechanisms for one feature, and agy would remain the agent whose terminal is not its own.
- **Match a hand-typed daemon-mode Codex to a rollout by folder and start time.** Rejected: a wrong match shows another conversation in Chat, which is worse than no Chat.

## Consequences

- **Chat depends on undocumented agent files** (PID files, presence locks, transcript formats) that change without notice. The version gate, fixtures and the `Needs the terminal` fallback contain the damage; each agent release needs a fixture refresh before its range widens.
- **Chat is coarser than a protocol client.** Transcripts update per step: agy's final reply trails the screen by about 0.7 s, and agy records no thinking, so its Chat shows none. Agent settings follow [decision 0114](../design/decisions/0114-chat-agent-settings-and-text-size.md): read from what the agent keeps, changed by running the agent's own command in the terminal.
- **Removed with the bridge:** `sigo chat`, the bridge runner and its socket and conversation store, the `sigo.chat-bridge` label, the `agy` bridge app and `bridge` source, `agent_signed_out`, the bridge-only RPC paths (`SetConfig`, bridge images and commands), and their tests. The unused TypeScript Host daemon conversation server goes too.
- **Supersedes** [ADR-0012](./0012-chat-view-from-agent-transcripts.md). [Decisions 0106](../design/decisions/0106-bridge-permission-card.md) and [0107](../design/decisions/0107-chat-images-for-bridge-agents.md) are superseded. [Decision 0109](../design/decisions/0109-chat-agent-settings-and-commands.md) is superseded where the bridge reports settings and commands. [Decision 0119](../design/decisions/0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §8 is revised: the agent's input is no longer emptied unconditionally.
