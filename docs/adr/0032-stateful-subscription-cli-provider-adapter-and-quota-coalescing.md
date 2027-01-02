---
status: accepted
---

# Stateful Subscription CLI Provider Adapter and Quota-Aware Coalescing

> **Amended 2026-12-26 by [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md).** `BotTask` and `Run` are replaced by Task and **Attempt**. An agent at its limit keeps its Attempt, shown as `Waiting for agent limit`. The brain and hand split stays.

Sigo Bots treat model access as orthogonal to the runtime environment: users can power a Bot with API keys/hosted models or with personal subscription CLIs (`Claude Agent SDK`, `codex app-server`, `Antigravity ACP`). On the Bot brain path, `@earendil-works/pi-ai` expects a stateless `Provider.stream(model, TranscriptContext, options)` contract where `pi-durable` owns tool definitions, transcripts, and compaction, whereas subscription CLIs are stateful local agent processes with built-in shell/file-editing tools and strict rolling quota windows (such as 5-hour or weekly caps).

## Decision

- **Brain/Hand tool separation.** Coding `Run`s spawned for a `BotTask` run unmodified coding CLIs inside `herdr-core` PTYs and Git worktrees with full native tools; when a `Run` reports `Needs you` (`Request` via OSC 7501), `Companion` intercepts it, escalating `Guardrail`s and out-of-policy questions to a `DecisionCard` and answering authorized routine questions via a logged, correctable `DelegatedAnswer`. Conversely, when a subscription CLI drives the **Bot brain** inside `@sigo/pi-brain-adapter`, built-in coding tools (bash, file write/edit) are explicitly disabled and only Sigo's `BotToolPack` is exposed via SDK custom tools or a loopback Unix-socket MCP bridge, ensuring no brain turn can bypass Sigo `Guardrail`s.
- **The Bot brain may use exactly Sigo's tools (amended by SIGO-1320).** Nobody can answer a permission prompt of a headless CLI, so Sigo allows the tools of its own MCP server: with `--allowedTools mcp__sigo` for Claude Code, and with `default_tools_approval_mode="approve"` in the thread for Codex. The bridge runs a tool only for the turn that is open (SIGO-1576). Sigo does not change the permission mode, and native tools stay off as before. When the owner's own Claude Code settings deny a tool of Sigo, the turn fails and names the tool instead of going on without it.
- **Ephemeral `(botId, compactionEpoch) -> cliSessionId` delta cursor.** Inside `@sigo/pi-brain-adapter`, the CLI `Provider` adapter tracks the live `cliSessionId` and `lastSyncedEntryId` keyed by `(botId, compactionEpoch)`. Consecutive turns within the same `compactionEpoch` append only delta messages and tool results to the existing CLI session to preserve upstream prompt caches and minimize subscription quota burn. Whenever `pi-durable` completes a `CompactionTask` (`compactionEpoch + 1`), rewinds/aborts, restarts `Companion`, or migrates the Bot across environments, the adapter discards the stale `cliSessionId` and seeds a fresh CLI session from `pi-durable`'s compacted `ContextView`.
- **Environment-scoped `QuotaWindowState` and `Waiting: quota` suspension.** When either a brain turn or a `herdr-core` `Run` hits a subscription quota window limit, `@sigo/model-access` records `QuotaWindowState(exhausted, resetsAt)` at the environment level (falling back to bounded exponential probe intervals when `resetsAt` is not machine-readable) and arms one wake timer (on Cloud environments, registering a `CloudEnvironmentDO` alarm and immediately hibernating the container). Affected `BotTask`s move to `Waiting` (`waitingReason: "quota"`), appearing under `In progress` in `Inbox` ([Design Decision 0049](../design/decisions/0049-bot-model.md)) rather than raising false errors.
- **Anti-storm inbox coalescing.** While an environment's `QuotaWindowState` is exhausted, a local computer is offline, or a Cloud environment is waking, repeated webhooks, condition hits, and `Run` events targeting the same `(botId, routineId | taskId)` coalesce in place by `(source, entityKey)` into a single batch delivery carrying the latest payload and event count. When quota resets or the environment reconnects, each affected target wakes at most one consolidated `BotTurn` instead of replaying a backlog storm into the fresh quota window.

## CLI isolation (SIGO-1387, ADR-0105)

Each process starts in a new private empty directory and keeps the login home. Since SIGO-1576 a process of Claude Code can take many turns; what follows for the directory, the bridge and the cursor is in [The process between turns](#the-process-between-turns-sigo-1576). Since SIGO-1581 all conversations with Codex share one server, see [One server for Codex](#one-server-for-codex-sigo-1581). Claude Code keeps another sign-in for each value of `CLAUDE_CONFIG_DIR`, so Sigo passes the variable only when the owner set it. Sigo consumes a resume cursor before the CLI can change the session and saves the next cursor only after a successful step. The new cursor hash invalidates sessions created before these restrictions. The text of Codex and Antigravity stays private until the turn finishes, and an unexpected tool event ends the turn, stops the process group and discards the answer and stderr. Claude Code shows its text as it is written since SIGO-1579; what an unexpected tool does there is in [Text as it is written](#text-as-it-is-written-sigo-1579). The Bot conversation continues to support all three adapters.

Sigo writes the prompt of a turn as texts and the pictures between them, on a fresh session and on a resume alike, and hands it over in the form each CLI reads (amended by SIGO-1488, SIGO-1495 and SIGO-1496, [ADR-0124](./0124-a-bot-conversation-takes-images-and-files.md)):

| CLI         | How it gets the prompt                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | `--input-format stream-json`: for each turn one line on stdin with one `user` message, with text blocks and, after each message, an image block for each of its pictures       |
| Codex       | The `input` of `turn/start`: texts and, after each message, an `image` with a data URL for each of its pictures. The system prompt is in `developerInstructions` of the thread |
| Antigravity | The `--print=<prompt>` argument                                                                                                                                                |

The input form changes no isolation flag.

Claude Code gets pictures from version 2.1.0. In 2.1.0 and 2.1.358 each picture was seen to reach the model API at its place. A Bot with an older version, or one that says no version, is told that it cannot see the picture. The version is the one of the last detection. Claude Code writes a copy of each picture to its folder for temporary files and leaves it there, so Sigo sets `CLAUDE_CODE_TMPDIR` to the directory of the process and empties it after each turn. Like every text, the picture also stays in the session file that Claude Code keeps in the owner's home.

A Bot needs Codex 0.180.0 or newer, also for text (SIGO-1581). Older versions would ignore parts of what a thread is opened with in silence, so Sigo reads the version that the server names and refuses an older one with words that say what to do. No picture is written to a file of Sigo any more. The session file that Codex keeps in the owner's home holds the pictures too.

No text of a prompt makes a CLI read a file (SIGO-1513). The prompt holds the words of other people: group messages, quotes, forwarded messages and tool results. Claude Code replaces `@path` in it with that file or a listing of that folder, although no tool is listed. Sigo sets the documented variable `CLAUDE_CODE_DISABLE_ATTACHMENTS=1` over whatever the owner's shell sets, so the model reads the same characters and no file. The text is not rewritten, so `@name` and mail addresses stay as they are. The variable also turns off reminders that Claude Code adds by itself, such as the instructions of MCP servers; Sigo's bridge has none. The cursor hash was changed once more, because an older session can still hold such a file.

Each CLI was asked with the arguments of Sigo, a disposable home and a local fake model API on 2026-12-30. The prompt named an absolute path, a quoted one, a relative one, one in `~`, a folder and a range of lines, in a fresh session and in a resumed one:

| CLI                 | A file or folder named with `@` in the request                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code 2.1.358 | Sent without the variable, never with it. Tool results of the bridge are not expanded in either case                                            |
| Claude Code 2.1.0   | The same for an absolute path in a fresh session. 2.0.14 and 1.0.88 do not start with the arguments of Sigo                                     |
| Codex 0.180.0       | Never sent. The `SKILL.md` of a skill that the prompt names is sent when one text of the input holds the whole name, never with the split below |
| Antigravity 1.6.5   | Never sent. Its own file tools stay listed, as the table below says                                                                             |

Codex puts the `SKILL.md` of a skill from the owner's folders into the request when a text names it, as `$name` or with its path in `[$x](path)` (SIGO-1496). It has no switch for all of them: `skills.include_instructions=false` removes only the list, and `skills.bundled.enabled=false` covers only the skills that come with Codex. A folder without skills would need another `CODEX_HOME`, which also holds the sign-in. So Sigo ends a text of the input after each `$` with a name behind it, and the next text begins with the name (SIGO-1581). Codex looks for names in each text by itself and finds none, and the model reads the same characters. `skills.include_instructions=false` takes the list out of the request.

Codex gives its models an `exec` tool that runs JavaScript in a closed V8 isolate, and has no switch that turns it off (SIGO-1570). It starts no command, but inside it Codex 0.180.0 offered `apply_patch`, whose errors tell whether any file exists and whether a guessed line is in it, tools for MCP resources, and the tools of Sigo. Sigo starts the server with two settings against it:

- `features.code_mode.excluded_tool_namespaces=["functions"]` takes out `apply_patch` and the tools for MCP resources.
- `features.code_mode.direct_only_tool_namespaces=["mcp__sigo"]` offers the tools of Sigo beside `exec`, not inside it.

What is left in `exec` is a clock. `app-server` reports neither `exec` nor `wait`, so Sigo cannot watch what a script does, and it is harmless only while the two settings work. Codex does not start with a setting that it does not know, but it can change what one means. So run this after each update of Codex. It fails when a request to the model offers any other tool than it did in 0.180.0, in a new thread or a resumed one. It asks no model and reads nothing of the owner:

```sh
SIGO_TEST_CODEX="$(command -v codex)" cargo test -p sigo-bots --test connector_drivers codex_tools
```

The adapter declares its minimum verified version through `sigo_bots::minimum_isolated_cli_version`. A version requires a signed-in test with the real CLI, owner customization fixtures and Sigo's bridge, including a fresh turn and a resume. The following probes used a disposable home with an instruction file, settings, a plugin entry, a hook, an MCP server and an out-of-directory file. The test home had no active subscription login.

| CLI tried           | Launch restrictions and observed result                                                                                                                                                                                                             | Isolation | Minimum verified version |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------ |
| Codex 0.180.0       | As [One server for Codex](#one-server-for-codex-sigo-1581) says. `~/.codex/AGENTS.md` of the owner is still in the request.                                                                                                                         | Unproven  | None                     |
| Claude Code 2.1.358 | Uses empty setting sources, strict MCP, no native tools, no slash commands and no Chrome. Sigo checks explicit owner denials separately. Fresh init showed only the Sigo bridge tool before login failed. Resume rejected the synthetic session ID. | Unproven  | None                     |
| Antigravity 1.6.4   | The print adapter has no Sigo MCP integration or native tool switch. Fresh launch required login. Resume rejected the synthetic conversation ID.                                                                                                    | Unproven  | None                     |

The probes did not establish whether a signed-in model could read the file, see private instructions, or call the bridge on either turn. All three adapters return `None` for Outside conversations.

## The process between turns (SIGO-1576)

A conversation with Claude Code keeps its process for the next turn ([ADR-0133](./0133-a-bot-is-a-personal-agent-with-hands.md)). Codex has a thread in a server. Antigravity still gets a process for each turn, and it is the only one: its print mode takes the prompt as an argument, no way to give it a second message or Sigo's tools was found, and it never says whether a tool of its own ran. All three are used through one interface, `CliSession`: start a turn, stop it, close the session, and a stream of typed events that ends with the outcome of the turn. It hides which CLI keeps its process.

**Claude Code keeps a folder in `projects` for each directory it was started in,** so each process leaves one. Sigo deletes the one of its own private directory when the process ends or the session file in it is deleted, and only when it is empty. A Runtime that is killed leaves it.

**The process is a cache, and the cursor in `bots.sqlite` is the only word on what a session holds.** A turn first resolves and consumes its cursor, as before. Only then does Sigo look whether the process of the conversation holds just that session and was started with the same program, model, effort and tools. If so, the new messages go to it. If not, it is ended first, because two processes on one session are not safe, and another one resumes the session or begins a new one.

- **How long:** 10 minutes after its last turn. When the operating system reports that memory is short, the process that waited longest goes first and the last used one stays; when memory is critical, that one goes too. A waiting process keeps the Runtime awake, which would otherwise end after 7 idle minutes.
- **What ends a session:** another model, system prompt or set of tools. The tools are now part of the cursor hash, because a CLI reads them once and its session holds their calls. Another effort needs another process, and the session goes on.
- **Started ahead (SIGO-1586):** a new checkpoint ends the session of its conversation. When no answer is being written, Sigo ends the kept process then and starts the one of the next session, which waits for its first turn like any other. Codex gets the thread of the next session the same way. Messages and a stop do not wait for it. It costs no request to the model. It is not done for Claude Code when memory is short, or after a summary that the owner asked for. When this process is lost before its first turn, the turn starts another one.
- **Opening a conversation starts its process too** (SIGO-1569), new or resumed, before the owner writes. Claude Code 2.1.358 was resumed without a message for 15 seconds: it wrote nothing, its session file did not change, and it held 125 MB. So no model is asked, and the memory needs a limit: one process at most waits for its first turn, and the one before it ends. A process that had a turn stays as long as before.
- **A change of the memory does not end a session** (SIGO-1587). The session keeps the system prompt that it began with. The cursor holds the `MEMORY.md` in that prompt, the one that the session knows after its updates, and the last row of `bot_memory_changes` that it was told. The next message brings the later rows along, once: what no longer holds, by its words, and what is new or corrected. This also works for a session that is resumed, and for a thread of Codex. A new session starts instead, with the newest memory, when the update would be longer than 8000 characters, when a known note now stands under another heading (no change tells of that), and when the file is gone. Because a turn consumes the cursor before it sends anything, a crash before the next cursor is saved leads to a new session as well, so no change is lost or taken for known. A new session, and every request to an API model, reads a recap and old messages that can still say what was taken out. Of the last 100 notes that left the memory, those that a sentence there still says are named as no longer true.
- **A lost process:** one that ended between two turns is replaced by one that resumes. One that ends with a turn in it, or whose sign-in is no longer valid, gives the turn to a new session built from the record, once, and only when no tool was called and the owner read no text of it. After either the turn fails, and what the owner read stays.
- **A stop** is an `interrupt` request on stdin, not a signal. Claude Code ends the turn, keeps what it wrote until then in the session, and waits. The cursor is saved with the record of the stopped turn, unless a message joined the turn meanwhile. When the turn has not ended 3 s later, the process is ended and the next turn starts from the record.

The isolation rules hold for each turn of a process:

| What had the lifetime of a turn       | Now                                                                                                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Private directory, with the pictures  | Goes with the process. It is emptied after each turn; when that fails the process is ended                                                                                                                                      |
| Environment and launch arguments      | Those of the start of the process. The owner's deny rules are read again before each turn                                                                                                                                       |
| Bridge, its token and its config file | Go with the process. The bridge lists the same tools for all its turns, because other tools need another process                                                                                                                |
| The right to run a tool               | Only while a turn is open, and only on a connection that was made in it. A late call gets an error. Before a turn opens, the bridge has accepted every earlier connection, so none of them can be taken for one of the new turn |
| Check for unexpected tools            | For every event of every turn, see [Text as it is written](#text-as-it-is-written-sigo-1579). A tool that ran ends the process and withdraws the answer                                                                         |
| Session file                          | In use as long as the process lives. When an Attachment, a conversation or a Bot is removed, also because the Bot moved, its process is ended before the file is deleted                                                        |

**No process outlives its Runtime.** A Runtime that stops ends them. For one that is killed, each process has a guard: a small `/bin/sh` that waits for the end of its input, which the Runtime holds, and then kills the process group. Claude Code also ends by itself when its input ends, but only after about 5 s, or after it finished the answer it works on.

Seen with Claude Code 2.1.358 on 2027-01-01, with the arguments of Sigo:

- From the message of the owner to the first text, with all that Sigo does before it: 0.89 s at the median in a kept process (12 turns, 0.76 to 1.22 s), 2.14 s in a new process that resumed the session (4 turns), on a computer with 12 cores and a load average of 28 to 47. `crates/sigo-bots/tests/first_words.rs` measures it again.
- A session that was killed right after the `result` event could be resumed with everything in it, so Sigo does not wait for the exit, which took up to 15 s.
- `usage` in `result` is the one of the turn, not of the process.
- An interrupt that is sent before the `init` event of a turn is confirmed, and the turn runs on. So Sigo sends it after `init`. It also waits for the confirmation, or the next turn would read it.
- The text that was written before a stop is in the session, down to the word at which it was cut off.
- Without the files in `CLAUDE_CODE_TMPDIR` the process goes on and still knows the pictures.

## Text as it is written (SIGO-1579)

The owner reads the answer of Claude Code while it is written. This relaxes a trust boundary: until now no text left the Runtime before the end of a turn, so that an unexpected tool could discard all of it. Two rules replace that.

**A call that Claude Code refused does not end the turn. Every other call of a tool that is not Sigo's does.** A call counts as refused only when all of this holds:

1. The `init` event of the same turn did not list the tool. Sigo starts Claude Code with no native tool (`--tools ""`), so the program has nothing to run.
2. The call has an ID, belongs to the turn itself and not to a subagent, and is a `tool_use`, not a tool that runs at the provider.
3. The result of this call has `is_error`, and the field `tool_result_meta`, which Claude Code writes beside the message, says `"call_ended": "target_unavailable"` for its ID and has no `permission_decision`. What a tool gives back is inside of the message, so a tool cannot write this field.
4. The result comes before the next message of the model and before the end of the turn.

Where 1 or 2 does not hold, the process is killed as soon as the call begins. Where 3 or 4 does not hold, nobody can tell, so the call counts as one that ran. A program that does not write the field, such as an older or a later version, therefore ends the turn as before.

Seen with Claude Code 2.1.358 and the arguments of Sigo on 2027-01-01 and 2027-01-02. The calls that ran needed `--tools Bash`, which Sigo never passes:

| The call                                     | `is_error` | `tool_result_meta`                                                    |
| -------------------------------------------- | ---------- | --------------------------------------------------------------------- |
| `Bash`, which was not offered                | `true`     | `call_ended: target_unavailable`                                      |
| `mcp__sigo__missing`, which the bridge lacks | `true`     | `call_ended: target_unavailable`                                      |
| A tool of the bridge that ran                | absent     | `permission_decision: accept`                                         |
| `Bash` that ran                              | `false`    | `permission_decision: accept`                                         |
| `Bash` that ran and ended with code 1        | `true`     | `permission_decision: accept`                                         |
| `Bash` that was offered and not allowed      | `true`     | `non_execution_kind: user-rejected` and `permission_decision: reject` |

The result of a refused call came within 0.1 s. Its text, `No such tool available`, is not used as proof.

**Text that was shown is never replaced.** It stays as it is, or it is stored as `withdrawn` when a tool ran. Withdrawn text is another kind of part, not a text with a mark, so whatever reads what a Bot said leaves it out without knowing of it: the next prompt, a summary, the search through the history, a chat app and the lists. Only the owner sees it, struck through.

- **Before any device gets text, it is in `bots.sqlite`** (`bot_turns.shown_text`), in pieces of what came within 100 ms. So after a `SIGKILL` of the Runtime everything that was on a screen is still there. What the program had written in those last 100 ms, and was not shown, is lost. After a loss of power the last commits of SQLite can be missing too.
- **A lost process is not replaced in silence once text was shown.** A new session would write a second answer under the first. The turn fails, the text stays and the owner can try again.
- **A turn that waits for its owner** leaves its text in the conversation and goes on with another one.
- **Nothing changes what a Bot wrote.** No secret was ever taken out of a finished answer, and the taint of a turn follows its tools, not its text. So live text needs no step of its own. It goes only where the finished answer goes among the owner's devices, inside the encrypted tunnel. Chat apps, notifications and the encrypted snapshots get nothing that is still being written.

Whether text can be shown is a property of each adapter (`SHOWS_TEXT_AS_WRITTEN`). Antigravity has it off.

### Codex (SIGO-1585)

The text of Codex is shown under the same rules, with these differences:

- **Codex reports no call that it refused.** The model gets `unsupported call` and the turn goes on. So each tool in the events that is not Sigo's is one that ran: it ends the server and withdraws the text. What a script in `exec` does is not reported at all, so showing text rests on the test that compares the tools of the real Codex by name (`connector_drivers/codex_tools.rs`).
- **Codex begins an answer again without saying so.** When the connection to the model breaks, or a message joins while it writes, the first `agentMessage` never completes and another one begins. While the new one only repeats what was shown, nothing is said, and the owner reads on where it goes further. In other words it becomes a paragraph of its own under the part that was shown, as with Claude Code, because shown text is never replaced. Then a part of the answer can be there in two wordings. A message that joins always begins another text: what was shown before it goes into the conversation above it, as an item of its own, and a chat app, which gets one reply, gets both parts.
- **The question tools are off, and one tool for messages is left.** `request_user_input` and `request_user_input_async` come back as `unsupported call`. `send_message_to_user_async` takes one text and returns at once. Codex reports it as an `agentMessage` like any other and sends no request, so it is a paragraph of the answer. Codex started no program for it, and the owner's `notify` did not run.

Seen with Codex 0.180.0 on 2027-01-02. With a scripted model: a connection that broke, a message that joined, a stop, and the tools for questions. With the signed-in model, 4 turns: the first text was shown 0.001 s after Codex wrote it and 4.45 s before the end of the turn.

Codex keeps every thread in the history under `~/.codex`, as `codex exec` did. Its `thread/list` names the threads of Bots too, so a program that shows this history can show them.

## One server for Codex (SIGO-1581)

All conversations with Codex run in one `codex app-server`, one thread for each, and so do the summaries. `codex exec` is no longer used. The process is a cache like the ones above, and the cursor stays the only word on what a session holds.

- **One process, because of the sign-in.** Codex renews it once for each process and not across them, as the next section says. The server ends when it has had no thread for a minute, or as soon as memory is short. Sigo closes its input and it ends by itself. Only one that does not end within 3 s is ended by force.
- **Opening a conversation opens its thread,** new or resumed, before the owner writes. No model is asked. The turn waits for a thread that is being opened, and opens it itself when that failed.
- **A stop** is `turn/interrupt`. Codex then forgets what it had written of the answer and what a running tool gave back, so Sigo closes the thread and the next turn starts from the record. The text stays in the conversation.
- **A message during a tool** is `turn/steer`. Codex names it when the model gets it. During the answer it would cut the text off and write it again, so Sigo waits for the end of the answer.
- **A server that is gone** is replaced, as a lost process is. After a sign-in that is no longer valid, or a limit, the next turn gets a new server, because the owner can have signed in with another account.

**Threads are apart.** Each one has its own bridge with its own address and token, which Codex gets in the `config` of `thread/start` and `thread/resume` and not in its environment. With the real Codex 0.180.0 and a scripted model, two threads of one server were offered only their own tools, new and resumed. A call of a tool of the other one came back as `unsupported call` and reached no bridge, and a tool that both have went to the bridge of the thread that called it. No token was in a file that Codex keeps. `mcp_connection_sharing` is off.

**What the server takes from the owner's Codex setup.** `app-server` reads `~/.codex/config.toml` and has no argument against it. So Sigo sets everything that would reach a Bot:

| Of the owner                                     | What Sigo does                                                                                                                                                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| MCP servers                                      | Reads the settings in force before each thread and turns each server off by its name. One that starts all the same ends the turn                                                                                                                       |
| Plugins, apps, hooks, `notify`                   | Off for the whole server                                                                                                                                                                                                                               |
| Sub-agents                                       | `agents.enabled=false`                                                                                                                                                                                                                                 |
| `instructions`, `developer_instructions`         | Replaced by those of the Bot                                                                                                                                                                                                                           |
| Endpoint and provider                            | The provider of Codex itself under the name `sigo`, because `openai_base_url` can be changed and not reset                                                                                                                                             |
| List of models, model, effort, service tier      | The list that Codex comes with when the owner has another one, and the defaults of that list                                                                                                                                                           |
| `~/.codex/AGENTS.md`                             | No setting stops it. The system prompt is now a developer message, which stands above it, and begins with the rule that only it decides role and language. A summary runs in a thread with `isolatedDynamicTools`, which gets no such file and no tool |
| Other preferences, such as the format of the log | Stay in force                                                                                                                                                                                                                                          |

An MCP server of the owner that is also named `sigo` keeps the Bot from starting, with an error that names it.

**An unexpected tool ends the server for all conversations.** It means that a restriction did not hold, and the restrictions are those of the process. The others go on with their next message.

**Why Codex was slow to start.** It watches the folders of the owner's skills, and macOS did not confirm the watch for seconds: a stack sample shows it in `FSEventStreamStart`. `CODEX_EXEC_SERVER_URL=none` gives Codex no place to run commands, which Sigo wants anyway, and then it watches nothing. To resume a thread in a new process took 3.4 to 18.6 s without it and 0.05 to 0.13 s with it, six times each, one after the other on the same busy computer.

Seen with the signed-in Codex 0.180.0 (`gpt-6.3-astra`) through Sigo on 2027-01-02, 15 turns, on a computer with 12 cores and a load average of 65 to 72:

- From the message of the owner to the first text that Codex writes: 2.03 s at the median in a kept thread (12 turns, 1.58 to 2.72 s). `crates/sigo-bots/tests/first_words.rs` measures it again.
- The very first turn took 8.2 s although its thread was ready, and the thread was ready 13.5 s after the conversation was opened. Codex itself needed about 2 s of that when it was measured alone, with the second start for the list of models. The rest was not looked into.
- The owner's `AGENTS.md` asks for Chinese also when the question is in English. All 12 answers to English questions were English, one to a German question was German, and the Bot gave its own name and said that it is no coding agent.

- Two threads worked at the same time, each with a tool of its own (5 more requests, with the same arguments but not through Sigo). Each call went to the bridge of its thread. The model of the second one was told to use the tool of the first and said that it is not available. A message that was sent while the tool of the first ran was named when the tool had ended, and the answer followed it.

The terms of use of a subscription behind another product are not judged here (SIGO-676 is open).

## The end of step 1, measured (SIGO-1589)

Measured through Sigo on 2027-01-02, after everything of SIGO-1569 was merged, with Claude Code 2.1.358 (`claude-opus-5-6`) and Codex 0.180.0 (`gpt-6.3-astra`, effort `medium`), one short question after another and no tool. The load average of the last minute was 9 to 14 at the start of each row (12 cores), and up to 37 while Claude Code ran. Seconds from the message of the owner to the first text:

| What                                                | Turns | Median | Nine of ten within | Slowest | Within 3 s |
| --------------------------------------------------- | ----- | ------ | ------------------ | ------- | ---------- |
| Claude Code, kept process                           | 30    | 0.64   | 0.76               | 0.77    | 30         |
| Claude Code, new process, same session              | 4     | 1.69   | 1.85               | 1.85    | 4          |
| Claude Code, new session, conversation opened first | 3     | 1.01   | 1.14               | 1.14    | 3          |
| Claude Code, new session, written to at once        | 4     | 3.79   | 4.89               | 4.89    | 2          |
| Codex, kept thread                                  | 30    | 3.35   | 5.43               | 11.03   | 11         |
| Codex, new process, same thread                     | 4     | 6.67   | 8.43               | 8.43    | 0          |
| Codex without Sigo, kept thread                     | 12    | 2.73   | 3.29               | 3.42    | 9          |

- **Claude Code meets the target** of 1.5 s at the median and 3 s for 90%. When 30 of 30 are soon enough, at least 90% of all are, with a confidence of 95%.
- **Codex does not, and the wait is in its service.** The day before, a kept thread without Sigo took 1.81 s. So the request of Sigo and a bare one were sent in turn, 12 each in two pairs of processes, with the same model, effort and service tier. Without the first turn of each: 2.57 s at the median with the request of Sigo and 2.39 s without (10 each, 1.74 to 5.31 s and 2.10 to 5.28 s). Sigo was 0.9 s slower on average in the first pair and 1.3 s faster in the second, so its request shows no clear effect; 10 turns cannot rule out a small one. It is the smaller of the two (5,700 tokens against 9,500), both were cached but for the last 40 tokens, and no tokens went to reasoning. The log of Codex has the request on its open WebSocket 0.03 s after the message, and the first word is what it waits for. What could save time takes something from the owner: a lower effort, or the tier `priority`. So nothing was changed.

**The network goes.** The CLI got its network through a proxy that the test closed:

- **For 20 s in the middle of an answer:** both CLIs went on by themselves, 32 and 34 s (Claude Code) and 47 and 60 s (Codex) after it was back, and the turn ended `done`. Claude Code writes the answer again from its beginning, and the part that was shown stays above it.
- **When a message is sent without a network:** Claude Code reports `api_retry` without an `error_status` and gives up after about 3 minutes. Codex sends `error` with `willRetry` and no `httpStatusCode`, and was still trying after 12 minutes. From the second such report on, Sigo says `Cannot reach the model, trying again` until the model answers. After 3 minutes Sigo ends the turn itself when the CLI has not, and the message has an error card with `Try again`. The server of Codex goes on for the other conversations. An error with a status is not one of these: the service was reached.
- **The Runtime is stopped while an answer is written:** the message has the card `Your message was interrupted`, and `Try again` answered it.
- **The note that each of these turns saved was in `MEMORY.md` once** at the end, also after `Try again`.

## Several sessions of one account at once (SIGO-1577)

Measured on 2027-01-01 on macOS with the signed-in CLIs of one owner and the arguments of Sigo, 37 model calls in all. `app-server` had the same features turned off. The arguments of Codex were those before SIGO-1570, which changes only the tools it is offered. **Claude Code, Codex and Antigravity may each run several sessions of one account at the same time, in different conversations. Within one conversation the turns stay in order.** What happens when a sign-in is renewed meanwhile is verified only as far as the last table says.

### What the lock of a Bot protected

Until SIGO-1584, `model_slots` in the turn engine gave a subscription CLI exclusive access for each step of a turn (SIGO-1339). It was a precaution: ADR-0105 could not test signed-in sessions.

- **It makes the conversations of one Bot take turns,** and it keeps a CLI and an API model apart while the model of the Bot changes. Nothing was found that needs either.
- **It does not protect the sign-in or the limits of the account.** Another Bot, a Task conversation, an Attempt and the owner's own terminals use the same account without it.
- **It does not protect a session file.** One turn at a time in each conversation does that, with the cursor, which has the conversation in its key and is consumed before a resume.
- **It costs summaries.** A summary waits for the lock inside its limit of 30 s, so a long step of another conversation leads to the fallback.

So SIGO-1584 removed it for all three CLIs. A lock for each conversation stays: its session, also a kept process, has one user at a time. A turn keeps the model that it began with.

**All threads of Codex end with their server.** Sigo ends it by force when one thread does what only a foreign tool can do, or does not close. A turn of another conversation then starts again by itself in a new server when none of its tools ran. When one ran, the turn fails and says that a problem in another conversation stopped Codex, and only the owner can try it again, so no tool runs twice by itself.

### What was seen

Three sessions in each row, each with its own code word, started together. In the rows marked with a star, Claude Code and Codex ran at the same time, six sessions in all.

| CLI                 | Way                                                 | Result                              |
| ------------------- | --------------------------------------------------- | ----------------------------------- |
| Claude Code 2.1.358 | New process, new session                            | 3 of 3 answered                     |
| Claude Code 2.1.358 | New process, `--resume` *                           | 3 of 3, each with its own code word |
| Claude Code 2.1.358 | Kept `stream-json` process, two turns *             | 6 of 6, each with its own code word |
| Codex 0.180.0       | `exec`, new session                                 | 3 of 3 answered                     |
| Codex 0.180.0       | `exec resume` *                                     | 3 of 3, each with its own code word |
| Codex 0.180.0       | One `app-server`, a turn on each of three threads * | 3 of 3                              |
| Codex 0.180.0       | `thread/resume` in a new `app-server` *             | 3 of 3, each with its own code word |
| Antigravity 1.6.6   | New, then `--conversation`                          | 9 of 9, each with its own code word |

- **Sign-in:** the date, size and hash of each sign-in file, and the date of the Keychain item of Claude Code, did not change while these sessions ran, and no CLI asked to sign in.
- **Session files:** every line of the twelve files of Claude Code and Codex is valid JSON, and no file has the code word of another session. Those of Antigravity were not opened.
- **Limits:** no limit was reached. Each new Claude Code process reports the use of the whole account in `rate_limit_event`; the second turn of a kept process sent none. `app-server` sends `account/rateLimits/updated` without a thread. `codex exec` reports nothing. So a limit belongs to the account and not to a conversation, and parallel turns reach it sooner and together.

**Two processes on one session are not safe.** Claude Code accepted both, and both answers hang on the same message in the file, so the next resume can follow only one of them. Codex refused the second with `already has an active writer`.

### Renewing the sign-in

| CLI         | How it is protected                                                                                                                                                                                                                                                                               | Seen with sessions in parallel                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | By a lock between processes, as its changelog says. Its source is not public. Races that signed out parallel sessions were fixed in 2.1.81, 2.1.129, 2.1.133 and 2.1.136, and later fixes reach up to 2.1.354                                                                                     | not verified                                                                                                                                                         |
| Codex       | In one process, one renewal at a time. Between processes, only the write to `auth.json` is locked and the request is not, so two processes can send the same one-time token. The one that loses gets an error, and reads the file again after the next 401. Read in the source of `rust-v0.180.0` | not verified                                                                                                                                                         |
| Antigravity | Not documented                                                                                                                                                                                                                                                                                    | another program of the owner renewed the sign-in, and three sessions that started in the next second all answered. Several sessions that renew at once: not verified |

No renewal was forced, because a failed one signs the owner out.

- **What is left for Claude Code:** versions before 2.1.136 have known faults. A newer one can still fail a request while another process renews; that error can be tried again.
- **What is left for Codex:** what its server does with a token that was sent twice is not known. Codex also loses a renewal when its process ends in the middle of it, which leaves a used token in `auth.json` ([openai/codex#62688](https://github.com/openai/codex/issues/62688), open, and the code of 0.180.0 still does not wait). Every process that Sigo ends by force has this risk, with or without the lock.
- **So one `app-server` for all threads of Codex is better than one for each conversation,** and it should end only when it is idle. That gives its threads one renewal at a time. It does not cover the owner's own Codex. The three threads of the test shared one set of Sigo's tools. SIGO-1581 proved a set for each thread.
- **The lock of a Bot changes none of this.** Other Bots, Attempts and the owner's terminals already renew the same sign-in beside it. Removing it adds processes, not a new kind of risk.

## Considered Options

- **Replay the full `TranscriptContext` into a fresh CLI process on every brain turn.** Rejected: destroys CLI session prompt caching and exhausts 5-hour personal subscription windows orders of magnitude faster on long conversations.
- **Let the subscription CLI own the Bot brain's session and native tools directly, bypassing `pi-durable`.** Rejected: forks the Bot architecture between CLI-backed and API-backed Bots, loses `pi-durable` crash recovery and `ToolPark` suspension, and lets built-in shell tools bypass Sigo `Guardrail`s.

## Consequences

- `pi-durable` remains the single authority for brain execution flow and compaction across all model drivers while subscription CLI users keep native prompt-cache efficiency.
- Quota exhaustion becomes a quiet, zero-compute pause (`Waiting: quota`) that automatically resumes with bounded token usage when the subscription window resets.
