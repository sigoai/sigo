---
status: accepted
---

# Stateful Subscription CLI Provider Adapter and Quota-Aware Coalescing

> **Amended 2026-12-26 by [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md).** `BotTask` and `Run` are replaced by Task and **Attempt**. An agent at its limit keeps its Attempt, shown as `Waiting for agent limit`. The brain and hand split stays.

Sigo Bots treat model access as orthogonal to the runtime environment: users can power a Bot with API keys/hosted models or with personal subscription CLIs (`Claude Agent SDK`, `codex app-server`, `Antigravity ACP`). On the Bot brain path, `@earendil-works/pi-ai` expects a stateless `Provider.stream(model, TranscriptContext, options)` contract where `pi-durable` owns tool definitions, transcripts, and compaction, whereas subscription CLIs are stateful local agent processes with built-in shell/file-editing tools and strict rolling quota windows (such as 5-hour or weekly caps).

## Decision

- **Brain/Hand tool separation.** Coding `Run`s spawned for a `BotTask` run unmodified coding CLIs inside `herdr-core` PTYs and Git worktrees with full native tools; when a `Run` reports `Needs you` (`Request` via OSC 7501), `Companion` intercepts it, escalating `Guardrail`s and out-of-policy questions to a `DecisionCard` and answering authorized routine questions via a logged, correctable `DelegatedAnswer`. Conversely, when a subscription CLI drives the **Bot brain** inside `@sigo/pi-brain-adapter`, built-in coding tools (bash, file write/edit) are explicitly disabled and only Sigo's `BotToolPack` is exposed via SDK custom tools or a loopback Unix-socket MCP bridge, ensuring no brain turn can bypass Sigo `Guardrail`s.
- **The Bot brain may use exactly Sigo's tools (amended by SIGO-1320).** Nobody can answer a permission prompt of a headless CLI, so Sigo allows the tools of its own MCP server on the command line: `--allowedTools mcp__sigo` for Claude Code, and `mcp_servers.sigo.*` with `default_tools_approval_mode="approve"` for Codex. The bridge serves only the tools of the turn. Sigo does not change the permission mode, and native tools stay off as before. When the owner's own Claude Code settings deny a tool of Sigo, the turn fails and names the tool instead of going on without it.
- **Ephemeral `(botId, compactionEpoch) -> cliSessionId` delta cursor.** Inside `@sigo/pi-brain-adapter`, the CLI `Provider` adapter tracks the live `cliSessionId` and `lastSyncedEntryId` keyed by `(botId, compactionEpoch)`. Consecutive turns within the same `compactionEpoch` append only delta messages and tool results to the existing CLI session to preserve upstream prompt caches and minimize subscription quota burn. Whenever `pi-durable` completes a `CompactionTask` (`compactionEpoch + 1`), rewinds/aborts, restarts `Companion`, or migrates the Bot across environments, the adapter discards the stale `cliSessionId` and seeds a fresh CLI session from `pi-durable`'s compacted `ContextView`.
- **Environment-scoped `QuotaWindowState` and `Waiting: quota` suspension.** When either a brain turn or a `herdr-core` `Run` hits a subscription quota window limit, `@sigo/model-access` records `QuotaWindowState(exhausted, resetsAt)` at the environment level (falling back to bounded exponential probe intervals when `resetsAt` is not machine-readable) and arms one wake timer (on Cloud environments, registering a `CloudEnvironmentDO` alarm and immediately hibernating the container). Affected `BotTask`s move to `Waiting` (`waitingReason: "quota"`), appearing under `In progress` in `Inbox` ([Design Decision 0049](../design/decisions/0049-bot-model.md)) rather than raising false errors.
- **Anti-storm inbox coalescing.** While an environment's `QuotaWindowState` is exhausted, a local computer is offline, or a Cloud environment is waking, repeated webhooks, condition hits, and `Run` events targeting the same `(botId, routineId | taskId)` coalesce in place by `(source, entityKey)` into a single batch delivery carrying the latest payload and event count. When quota resets or the environment reconnects, each affected target wakes at most one consolidated `BotTurn` instead of replaying a backlog storm into the fresh quota window.

## CLI isolation (SIGO-1387, ADR-0105)

Each launch starts in a new private empty directory and keeps the login home. Claude Code keeps another sign-in for each value of `CLAUDE_CONFIG_DIR`, so Sigo passes the variable only when the owner set it. Sigo consumes a resume cursor before the CLI can change the session and saves the next cursor only after a successful step. The new cursor hash invalidates sessions created before these restrictions. CLI text stays private until the turn finishes. An unexpected tool event ends the turn, stops the process group and discards the answer and stderr. The Bot conversation continues to support all three adapters.

Sigo writes the prompt of a turn as texts and the pictures between them, on a fresh session and on a resume alike, and hands it over in the form each CLI reads (amended by SIGO-1488, SIGO-1495 and SIGO-1496, [ADR-0124](./0124-a-bot-conversation-takes-images-and-files.md)):

| CLI         | How it gets the prompt                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `--input-format stream-json`: one line on stdin with one `user` message, with text blocks and, after each message, an image block for each of its pictures |
| Codex       | Plain text on stdin, and `--image=<name>` for each picture, in order, on `exec` and `exec resume`                                                          |
| Antigravity | The `--print=<prompt>` argument                                                                                                                            |

The input form changes no isolation flag.

Claude Code gets pictures from version 2.1.0. In 2.1.0 and 2.1.358 each picture was seen to reach the model API at its place. A Bot with an older version, or one that says no version, is told that it cannot see the picture. The version is the one of the last detection. Claude Code writes a copy of each picture to its folder for temporary files and leaves it there, so Sigo sets `CLAUDE_CODE_TMPDIR` to the directory of the turn, which is removed after it. Like every text, the picture also stays in the session file that Claude Code keeps in the owner's home.

Codex gets pictures from version 0.180.0. Versions 0.140.0, 0.170.0, 0.175.0, 0.177.0, 0.178.0 and 0.179.0 were tried and do not start with the arguments of Sigo. Sigo writes each picture into the directory of the turn, where Codex starts, and names it `<Attachment id>.<type>`. Codex puts the pictures before the text and tells the model that name, so the model can match a picture with the line in the text that gives its id. The argument is the name alone, because Codex splits its value at commas. `view_image` stays off. The copies are removed with the directory. The session file that Codex keeps in the owner's home holds the pictures too.

No text of a prompt makes a CLI read a file (SIGO-1513). The prompt holds the words of other people: group messages, quotes, forwarded messages and tool results. Claude Code replaces `@path` in it with that file or a listing of that folder, although no tool is listed. Sigo sets the documented variable `CLAUDE_CODE_DISABLE_ATTACHMENTS=1` over whatever the owner's shell sets, so the model reads the same characters and no file. The text is not rewritten, so `@name` and mail addresses stay as they are. The variable also turns off reminders that Claude Code adds by itself, such as the instructions of MCP servers; Sigo's bridge has none. The cursor hash was changed once more, because an older session can still hold such a file.

Each CLI was asked with the arguments of Sigo, a disposable home and a local fake model API on 2026-12-30. The prompt named an absolute path, a quoted one, a relative one, one in `~`, a folder and a range of lines, in a fresh session and in a resumed one:

| CLI                 | A file or folder named with `@` in the request                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| Claude Code 2.1.358 | Sent without the variable, never with it. Tool results of the bridge are not expanded in either case         |
| Claude Code 2.1.0   | The same for an absolute path in a fresh session. 2.0.14 and 1.0.88 do not start with the arguments of Sigo  |
| Codex 0.180.0       | Never sent. The `SKILL.md` of a skill that the prompt names is sent without the setting below, never with it |
| Antigravity 1.6.5   | Never sent. Its own file tools stay listed, as the table below says                                          |

Codex puts the `SKILL.md` of a skill from the owner's folders into the request when a text names it, as `$name` or with its path in `[$x](path)` (SIGO-1496). It has no switch for all of them: `skills.include_instructions=false` removes only the list, and `skills.bundled.enabled=false` covers only the skills that come with Codex. A folder without skills would need another `CODEX_HOME`, which also holds the sign-in. So Sigo passes the documented setting `skills.config` with `enabled=false` for each name and each absolute path that the prompt has in one of these two forms. The model reads the same characters and no skill. The setting is one argument, of which Linux takes 128 KiB. When it would be over 64 KiB, Sigo puts a space after every `$` of the prompt instead, and Codex 0.180.0 was seen to find no name in either form then. The list of the owner's other skills, with their names and descriptions, is still in the request.

Codex gives its models an `exec` tool that runs JavaScript in a closed V8 isolate, and has no switch that turns it off (SIGO-1570). It starts no command, but inside it Codex 0.180.0 offered `apply_patch`, whose errors tell whether any file exists and whether a guessed line is in it, tools for MCP resources, and the tools of Sigo. A new session reports `exec` as an event of its own, so the first call of a tool of Sigo ended the turn. Sigo passes two settings on `exec` and `exec resume`:

- `features.code_mode.excluded_tool_namespaces=["functions"]` takes out `apply_patch` and the tools for MCP resources.
- `features.code_mode.direct_only_tool_namespaces=["mcp__sigo"]` offers the tools of Sigo beside `exec`, not inside it.

What is left in `exec` is a clock and a tool that asks the user, which Codex refuses without its TUI. So `exec` and `wait`, which waits for a script, are not unexpected tools. They are harmless only while the two settings work: a resumed session reports neither of them, so Sigo cannot watch what a script does. A session from before the settings has lost `apply_patch` too when it is resumed, so the cursor hash stays. Codex does not start with a setting that it does not know, but it can change what one means. `codex --help` names neither, so run this after each update of Codex. It asks no model and reads nothing of the owner:

```sh
SIGO_TEST_CODEX="$(command -v codex)" cargo test -p sigo-bots --test connector_drivers codex_tools
```

The adapter declares its minimum verified version through `sigo_bots::minimum_isolated_cli_version`. A version requires a signed-in test with the real CLI, owner customization fixtures and Sigo's bridge, including a fresh turn and a resume. The following probes used a disposable home with an instruction file, settings, a plugin entry, a hook, an MCP server and an out-of-directory file. The test home had no active subscription login.

| CLI tried           | Launch restrictions and observed result                                                                                                                                                                                                             | Isolation | Minimum verified version |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------ |
| Codex 0.180.0       | Ignores user config and rules and disables shell, plugins, hooks, web search and other native features, and takes the file tools out of `exec`. Both commands reached the login check. `~/.codex/AGENTS.md` of the owner is still in the request.   | Unproven  | None                     |
| Claude Code 2.1.358 | Uses empty setting sources, strict MCP, no native tools, no slash commands and no Chrome. Sigo checks explicit owner denials separately. Fresh init showed only the Sigo bridge tool before login failed. Resume rejected the synthetic session ID. | Unproven  | None                     |
| Antigravity 1.6.4   | The print adapter has no Sigo MCP integration or native tool switch. Fresh launch required login. Resume rejected the synthetic conversation ID.                                                                                                    | Unproven  | None                     |

The probes did not establish whether a signed-in model could read the file, see private instructions, or call the bridge on either turn. All three adapters return `None` for Outside conversations.

## Considered Options

- **Replay the full `TranscriptContext` into a fresh CLI process on every brain turn.** Rejected: destroys CLI session prompt caching and exhausts 5-hour personal subscription windows orders of magnitude faster on long conversations.
- **Let the subscription CLI own the Bot brain's session and native tools directly, bypassing `pi-durable`.** Rejected: forks the Bot architecture between CLI-backed and API-backed Bots, loses `pi-durable` crash recovery and `ToolPark` suspension, and lets built-in shell tools bypass Sigo `Guardrail`s.

## Consequences

- `pi-durable` remains the single authority for brain execution flow and compaction across all model drivers while subscription CLI users keep native prompt-cache efficiency.
- Quota exhaustion becomes a quiet, zero-compute pause (`Waiting: quota`) that automatically resumes with bounded token usage when the subscription window resets.
