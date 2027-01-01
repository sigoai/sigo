---
status: accepted
---

# Stateful Subscription CLI Provider Adapter and Quota-Aware Coalescing

> **Amended 2026-12-26 by [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md).** `BotTask` and `Run` are replaced by Task and **Attempt**. An agent at its limit keeps its Attempt, shown as `Waiting for agent limit`. The brain and hand split stays.

Sigo Bots treat model access as orthogonal to the runtime environment: users can power a Bot with API keys/hosted models or with personal subscription CLIs (`Claude Agent SDK`, `codex app-server`, `Antigravity ACP`). On the Bot brain path, `@earendil-works/pi-ai` expects a stateless `Provider.stream(model, TranscriptContext, options)` contract where `pi-durable` owns tool definitions, transcripts, and compaction, whereas subscription CLIs are stateful local agent processes with built-in shell/file-editing tools and strict rolling quota windows (such as 5-hour or weekly caps).

## Decision

- **Brain/Hand tool separation.** Coding `Run`s spawned for a `BotTask` run unmodified coding CLIs inside `herdr-core` PTYs and Git worktrees with full native tools; when a `Run` reports `Needs you` (`Request` via OSC 7501), `Companion` intercepts it, escalating `Guardrail`s and out-of-policy questions to a `DecisionCard` and answering authorized routine questions via a logged, correctable `DelegatedAnswer`. Conversely, when a subscription CLI drives the **Bot brain** inside `@sigo/pi-brain-adapter`, built-in coding tools (bash, file write/edit) are explicitly disabled and only Sigo's `BotToolPack` is exposed via SDK custom tools or a loopback Unix-socket MCP bridge, ensuring no brain turn can bypass Sigo `Guardrail`s.
- **The Bot brain may use exactly Sigo's tools (amended by SIGO-1320).** Nobody can answer a permission prompt of a headless CLI, so Sigo allows the tools of its own MCP server on the command line: `--allowedTools mcp__sigo` for Claude Code, and `mcp_servers.sigo.*` with `default_tools_approval_mode="approve"` for Codex. The bridge runs a tool only for the turn that is open (SIGO-1576). Sigo does not change the permission mode, and native tools stay off as before. When the owner's own Claude Code settings deny a tool of Sigo, the turn fails and names the tool instead of going on without it.
- **Ephemeral `(botId, compactionEpoch) -> cliSessionId` delta cursor.** Inside `@sigo/pi-brain-adapter`, the CLI `Provider` adapter tracks the live `cliSessionId` and `lastSyncedEntryId` keyed by `(botId, compactionEpoch)`. Consecutive turns within the same `compactionEpoch` append only delta messages and tool results to the existing CLI session to preserve upstream prompt caches and minimize subscription quota burn. Whenever `pi-durable` completes a `CompactionTask` (`compactionEpoch + 1`), rewinds/aborts, restarts `Companion`, or migrates the Bot across environments, the adapter discards the stale `cliSessionId` and seeds a fresh CLI session from `pi-durable`'s compacted `ContextView`.
- **Environment-scoped `QuotaWindowState` and `Waiting: quota` suspension.** When either a brain turn or a `herdr-core` `Run` hits a subscription quota window limit, `@sigo/model-access` records `QuotaWindowState(exhausted, resetsAt)` at the environment level (falling back to bounded exponential probe intervals when `resetsAt` is not machine-readable) and arms one wake timer (on Cloud environments, registering a `CloudEnvironmentDO` alarm and immediately hibernating the container). Affected `BotTask`s move to `Waiting` (`waitingReason: "quota"`), appearing under `In progress` in `Inbox` ([Design Decision 0049](../design/decisions/0049-bot-model.md)) rather than raising false errors.
- **Anti-storm inbox coalescing.** While an environment's `QuotaWindowState` is exhausted, a local computer is offline, or a Cloud environment is waking, repeated webhooks, condition hits, and `Run` events targeting the same `(botId, routineId | taskId)` coalesce in place by `(source, entityKey)` into a single batch delivery carrying the latest payload and event count. When quota resets or the environment reconnects, each affected target wakes at most one consolidated `BotTurn` instead of replaying a backlog storm into the fresh quota window.

## CLI isolation (SIGO-1387, ADR-0105)

Each process starts in a new private empty directory and keeps the login home. Since SIGO-1576 a process of Claude Code can take many turns; what follows for the directory, the bridge and the cursor is in [The process between turns](#the-process-between-turns-sigo-1576). Claude Code keeps another sign-in for each value of `CLAUDE_CONFIG_DIR`, so Sigo passes the variable only when the owner set it. Sigo consumes a resume cursor before the CLI can change the session and saves the next cursor only after a successful step. The new cursor hash invalidates sessions created before these restrictions. The text of Codex and Antigravity stays private until the turn finishes, and an unexpected tool event ends the turn, stops the process group and discards the answer and stderr. Claude Code shows its text as it is written since SIGO-1579; what an unexpected tool does there is in [Text as it is written](#text-as-it-is-written-sigo-1579). The Bot conversation continues to support all three adapters.

Sigo writes the prompt of a turn as texts and the pictures between them, on a fresh session and on a resume alike, and hands it over in the form each CLI reads (amended by SIGO-1488, SIGO-1495 and SIGO-1496, [ADR-0124](./0124-a-bot-conversation-takes-images-and-files.md)):

| CLI         | How it gets the prompt                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | `--input-format stream-json`: for each turn one line on stdin with one `user` message, with text blocks and, after each message, an image block for each of its pictures |
| Codex       | Plain text on stdin, and `--image=<name>` for each picture, in order, on `exec` and `exec resume`                                                                        |
| Antigravity | The `--print=<prompt>` argument                                                                                                                                          |

The input form changes no isolation flag.

Claude Code gets pictures from version 2.1.0. In 2.1.0 and 2.1.358 each picture was seen to reach the model API at its place. A Bot with an older version, or one that says no version, is told that it cannot see the picture. The version is the one of the last detection. Claude Code writes a copy of each picture to its folder for temporary files and leaves it there, so Sigo sets `CLAUDE_CODE_TMPDIR` to the directory of the process and empties it after each turn. Like every text, the picture also stays in the session file that Claude Code keeps in the owner's home.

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

## The process between turns (SIGO-1576)

A conversation with Claude Code keeps its process for the next turn ([ADR-0133](./0133-a-bot-is-a-personal-agent-with-hands.md)). Codex and Antigravity still get a process for each turn. All three are used through one interface, `CliSession`: start a turn, stop it, close the session, and a stream of typed events that ends with the outcome of the turn. It hides which CLI keeps its process.

**The process is a cache, and the cursor in `bots.sqlite` is the only word on what a session holds.** A turn first resolves and consumes its cursor, as before. Only then does Sigo look whether the process of the conversation holds just that session and was started with the same program, model, effort and tools. If so, the new messages go to it. If not, it is ended first, because two processes on one session are not safe, and another one resumes the session or begins a new one.

- **How long:** 10 minutes after its last turn. When the operating system reports that memory is short, the process that waited longest goes first and the last used one stays; when memory is critical, that one goes too. A waiting process keeps the Runtime awake, which would otherwise end after 7 idle minutes.
- **What ends a session:** another model, system prompt or set of tools. The tools are now part of the cursor hash, because a CLI reads them once and its session holds their calls. Another effort needs another process, and the session goes on.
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

Whether text can be shown is a property of each adapter (`SHOWS_TEXT_AS_WRITTEN`). Codex and Antigravity have it off.

## Several sessions of one account at once (SIGO-1577)

Measured on 2027-01-01 on macOS with the signed-in CLIs of one owner and the arguments of Sigo, 37 model calls in all. `app-server` had the same features turned off. The arguments of Codex were those before SIGO-1570, which changes only the tools it is offered. **Claude Code, Codex and Antigravity may each run several sessions of one account at the same time, in different conversations. Within one conversation the turns stay in order.** What happens when a sign-in is renewed meanwhile is verified only as far as the last table says.

### What the lock of a Bot protects today

`model_slots` in the turn engine gives a subscription CLI exclusive access for each step of a turn (SIGO-1339). It was a precaution: ADR-0105 could not test signed-in sessions.

- **It makes the conversations of one Bot take turns,** and it keeps a CLI and an API model apart while the model of the Bot changes. Nothing was found that needs either.
- **It does not protect the sign-in or the limits of the account.** Another Bot, a Task conversation, an Attempt and the owner's own terminals use the same account without it.
- **It does not protect a session file.** One turn at a time in each conversation does that, with the cursor, which has the conversation in its key and is consumed before a resume.
- **It costs summaries.** A summary waits for the lock inside its limit of 30 s, so a long step of another conversation leads to the fallback.

So SIGO-1584 can remove it for all three CLIs. It has to keep one turn at a time in each conversation, also for a kept process.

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
- **So one `app-server` for all threads of Codex is better than one for each conversation,** and it should end only when it is idle. That gives its threads one renewal at a time. It does not cover the owner's own Codex. The three threads of the test shared one set of Sigo's tools; a set for each thread was not tried, and SIGO-1581 has to prove it or keep a process for each conversation.
- **The lock of a Bot changes none of this.** Other Bots, Attempts and the owner's terminals already renew the same sign-in beside it. Removing it adds processes, not a new kind of risk.

## Considered Options

- **Replay the full `TranscriptContext` into a fresh CLI process on every brain turn.** Rejected: destroys CLI session prompt caching and exhausts 5-hour personal subscription windows orders of magnitude faster on long conversations.
- **Let the subscription CLI own the Bot brain's session and native tools directly, bypassing `pi-durable`.** Rejected: forks the Bot architecture between CLI-backed and API-backed Bots, loses `pi-durable` crash recovery and `ToolPark` suspension, and lets built-in shell tools bypass Sigo `Guardrail`s.

## Consequences

- `pi-durable` remains the single authority for brain execution flow and compaction across all model drivers while subscription CLI users keep native prompt-cache efficiency.
- Quota exhaustion becomes a quiet, zero-compute pause (`Waiting: quota`) that automatically resumes with bounded token usage when the subscription window resets.
