# Chat View Prototype Findings

Measured 2026-12-09 on macOS with Antigravity `agy` 1.5.27 (ACP `protocolVersion` 1, agent "Antigravity ACP Server"), `codex-cli` 0.174.0, Claude Code 2.1.339, and `hc` 0.1.23, to settle the open questions in [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md). **`agy acp` restores a conversation's history and context in a fresh process, streams sentence-sized chunks, asks Allow/Deny before edits, and cancels cleanly, but any two writers on one conversation (two ACP processes, or the TUI and ACP) silently lose a turn. A Codex SessionStart hook passed only through `-c` runs without a review prompt or config write and reports every conversation switch, but only once the next message is submitted. Claude's PID file follows `/clear` and resume within 0.2 s. A program launched as a single command is core's `foreground.pid`, and core accepts OSC 7501 status from any app name.**

## Antigravity ACP: history restore

Probe: `agy-acp-probe.mjs`. One conversation was created in a fresh empty folder with `session/new` and one prompt ("Remember the word PELICAN. Reply only OK."), then the process was stopped.

| Step in a fresh `agy acp` process         | Observed                                                                                                                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize`                              | `agentCapabilities.loadSession: true`; `sessionCapabilities` lists `resume`, `close`, `load`, `list`, `additionalDirectories`, `fork`                                                               |
| `session/load <id>`                       | Before the response, replays the history as one `user_message_chunk` and one `agent_message_chunk` per turn, text verbatim; then `available_commands_update`, `usage_update`, `session_info_update` |
| `session/prompt` "What word did I ask..." | Answers `PELICAN`: context carries over                                                                                                                                                             |
| `session/resume <id>` (another process)   | Same result shape as load, but replays no messages                                                                                                                                                  |
| `session/list { cwd }`                    | Returned 4 conversations, only 1 in that `cwd`: the filter is ignored. Entries carry `sessionId`, `cwd`, `title`, `updatedAt`                                                                       |

## Antigravity ACP: two processes on one conversation

P1 and P2 each opened the same conversation with `session/load` (both replayed the same 3 turns). A fresh process (S) reloaded it after each step.

| Step                                                 | Observed                                                                            |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| P1 prompts "Also remember the word OTTER."           | P2 receives 0 updates                                                               |
| S reloads                                            | 4 turns, the last one is OTTER                                                      |
| P2 prompts "List every word I asked you to remember" | `end_turn`, no error or lock warning; answers `PELICAN` only. P1 receives 0 updates |
| S reloads, and again after P1 and P2 exit            | 4 turns: P1's OTTER turn is gone and P2's turn sits in its place                    |

A second run gave the same result. Inference: each process holds the conversation in memory and writes all of it after a turn, with no lock or merge, so an ACP client cannot detect another writer.

The interactive TUI (`agy --conversation <id>`) opened a conversation that an ACP process held without any lock or in-use warning. A TUI that only loaded the conversation and exited did not overwrite the ACP process's turn. When both wrote, the last writer won again: the TUI's turn (HERON) was visible in a fresh reload until the ACP process sent its own turn (OTTER), after which every reload, including after both exited, showed OTTER and no HERON.

## Antigravity ACP: modes, auth, and errors

- `session/new` starts in mode `default` ("Ask before edits and commands"); the other modes are `accept-edits`, `auto`, and `plan`, and `session/set_mode` switches them (emits `current_mode_update` and `config_option_update`). The TUI instead defaults to Auto.
- `authMethods`: `oauth-personal` (Log in with Google), `oauth-business` (Gemini Enterprise), `gemini-api-key`, `agent-platform`; `agentCapabilities.auth` offers `logout`.
- Midway through the second probe run, Google gated the account: prompts in new conversations returned a single `agent_message_chunk` "Verification Required" with `stopReason: end_turn`, while the agy log showed `HTTP 403 PERMISSION_DENIED, reason VALIDATION_REQUIRED` and the TUI showed "Account ineligible". Account and service errors therefore arrive as ordinary message text, not as protocol errors. The cause of the gate is unknown; it cleared after the user used agy normally, and a later paced run (one session, prompts 20 s or more apart) saw no 403.

## Antigravity ACP: streaming, permissions, and cancel

One session in mode `default`, prompts 20 s or more apart.

| Check                                  | Observed                                                                                                                                                                                                                                             |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A 300-word prose reply                 | 3 `agent_thought_chunk` first (160-315 chars, at 5.7-11.9 s), then 15 `agent_message_chunk` of 118-157 chars about every 115 ms (13.6-15.2 s); no `plan` updates                                                                                     |
| "Create a file named hello.txt..."     | `session/request_permission` with `toolCall` (`toolCallId`, `name: "write_file"`, `kind: "edit"`, `title`, `locations`, `rawInput`, `content: [{ type: "diff", path, newText }]`) and options `allow` (`allow_once`) and `deny` (`reject_once`) only |
| Deny                                   | The tool call ends `failed` ("user denied permission"), the turn ends `end_turn` with no text, no file                                                                                                                                               |
| Allow                                  | The tool call ends `completed` with the diff, the file contains `hi`, the agent replies with a link to it                                                                                                                                            |
| `session/cancel` during "Count to 400" | `stopReason: "cancelled"` 13 ms later, no chunks afterwards; the partial turn stays in the conversation and the TUI shows it as "Interrupted"                                                                                                        |

## Codex: SessionStart hook through `-c`

Probe: `codex-hook-trust.mjs`, driven by `pty-drive.py`. `args` prints two `-c` overrides: the hook definition, and its trust state as an inline table (Codex splits `-c` keys on every `.`, and the state key `/<session-flags>/config.toml:session_start:0:0` contains one). The trust hash is `sha256:` plus the hex SHA-256 of compact, key-sorted JSON of `{event_name, hooks: [{type, command, timeout, async}]}`; `selftest` reproduces Codex's own fingerprint fixture. Codex ran under a PTY in fresh empty folders.

| Check                      | Observed                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prompts at startup         | No hook review prompt and no folder trust prompt                                                                                                        |
| When the hook fires        | Never while idle (12-15 s checked after each switch); only when the next message is submitted                                                           |
| First message              | `source: "startup"`, `session_id`, `transcript_path` = `~/.codex/sessions/<date>/rollout-<time>-<id>.jsonl`; the rollout `session_meta` has the same ID |
| `/new`                     | `source: "startup"`, new ID                                                                                                                             |
| `/clear`                   | `source: "clear"`, new ID                                                                                                                               |
| `codex resume <id>`        | `source: "resume"`, same ID and rollout path                                                                                                            |
| `/fork`, `codex fork <id>` | `source: "fork"`, new ID; the new rollout's `session_meta.forked_from_id` is the parent ID                                                              |
| Rollout file at hook time  | Already exists every time (it is created when the message is submitted, just before the hook runs)                                                      |
| Process                    | The hook's parent is the launched `codex` process, not the shared app-server daemon                                                                     |
| Wrong trust hash           | Screen shows "Hooks need review / 1 hook is new or changed"; after skipping it and sending a message, the hook never ran                                |
| `~/.codex/config.toml`     | SHA-256 identical before and after every run                                                                                                            |

## Claude Code: PID file

Claude Code ran under `pty-drive.py` in an already trusted folder; only the keys and `sessionId` of `~/.claude/sessions/<pid>.json` were read.

| Moment                            | Observed                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Launch                            | PID file exists within 0.2 s with a `sessionId`; no transcript file yet                                    |
| First message                     | Same `sessionId`; `<sessionId>.jsonl` appears about 1 s after Enter                                        |
| `/clear`                          | The same PID file switches to a new `sessionId` 0.07 s after Enter, and the new transcript appears at once |
| `/resume <id>`                    | The PID file switches back 0.2 s after Enter; the old transcript grows                                     |
| Exit, then `claude --resume <id>` | The old PID file is deleted; the new process's PID file holds the resumed ID within 0.24 s                 |

## Core: foreground process and OSC 7501

Measured on a throwaway core (random `HC_SESSION`, temporary `HOME`), launched like ADR-0008 with `hc run -- $SHELL -l -c <command>`.

- A single command (`sleep 300`, `node -e ...`) replaces the shell: `foreground.pid` and `argv` are the program's. A compound command (`sleep 300 && true`) leaves the shell as `foreground.pid`, the process group leader.
- A program emitting `ESC]7501;app=agy:state=...:kind=...:msg=<base64>ESC\` sets `status`: `app` is free-form (`agy`, `My.App_v2` stored as sent), `kind` accepts only `permission`, `question`, `auth` (others dropped), and unknown states are ignored. `turn` increments whenever the state leaves `working`.
- While a terminal is `blocked`, `hc send` is refused (`kind: "blocked"`) unless forced.
- The terminal schema has no `conversation` or session-ID field.

## Replaying

Run from the repository root. The probes use the signed-in CLIs and spend a few short prompts.

```sh
# agy: steps all | new | restore <id> | resume <id> | concurrent <id> | tui <id> | tuiprompt [id] | caps | chunks | tools | cancel
AGY_BIN=agy PROBE_CWD="$(mktemp -d)" node docs/prototypes/chat-view/agy-acp-probe.mjs all

# Codex: check the hash, launch with the hook in an empty folder, send one message, exit, read the report
PROBE="$PWD/docs/prototypes/chat-view/codex-hook-trust.mjs"; OUT="$(mktemp)"
node "$PROBE" selftest
ARGS="$(node "$PROBE" args "node $PROBE report $OUT")"
(cd "$(mktemp -d)" && node -e 'require("node:child_process").spawnSync("codex", JSON.parse(process.argv[1]), { stdio: "inherit" })' "$ARGS")
cat "$OUT"
```

`pty-drive.py <dir> -- <command>` runs a TUI under a PTY and types each line written to `<dir>/in`, for scripted runs of `codex` or `claude`. The core checks reuse the throwaway-core setup of [dual-viewer/replay.py](../dual-viewer/replay.py).

## Scope of evidence

- Not verified for agy: whether `allow_always` or `reject_always` options ever appear, and the reverse write order (ACP turn first, then the TUI).
- Not verified for Codex: `/resume` from inside the TUI, `resume --last`, and other Codex versions.
- Not verified for Claude Code: the resume picker, fork, and other versions.
- Not verified for core: `records` sub-records, `progress`, `title`, the events stream, and the raw JSON-RPC `run` (the CLI was used).
- Each probe used one machine, one account, and a few trivial prompts. None ran through Sigo, Host daemon, or the relay.
