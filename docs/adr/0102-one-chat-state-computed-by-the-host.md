---
status: accepted
---

# One Chat State, Computed by the Host Daemon

> **Amended 2026-12-26 by [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md).** A Bot with an unfinished Attempt counts as watching that terminal, for its status only.

Date: 2026-12-25. Accepted by the owner on 2026-12-25, with the boards of Decisions 0198 and 0199. The brief: the cleanest and fastest Chat with the best experience, in one cut, because Sigo is still in development. Amends [ADR-0078](./0078-chat-layers-registry-adapters-display.md) (where the display layer runs) and [ADR-0086](./0086-chat-view-over-the-agents-own-program.md) (the adapter interface, and `Needs the terminal`, which becomes a panel in Chat). ADR-0086's other safety rules stay as they are. It also amends when limits are read ([ADR-0053](./0053-agent-limits-from-agent-reported-local-channels.md)) and how settings change ([Decision 0114](../design/decisions/0114-chat-agent-settings-and-text-size.md)).

What the **Chat view** shows is decided twice: in Rust for Desktop (`projection.rs`) and in TypeScript for Web and Mobile (`toChatEntries`). They have drifted. Desktop also converts each entry four times on its way to the screen, and one name that did not match (`tool_call` and `tool`) made it draw tool calls as replies. The channel has 11 requests and 23 responses, and an agent adapter has 18 methods. While a Chat view is open, the transcript is polled every 250 ms and the screen every 300 ms, even when the agent is idle. Opening one reads the whole transcript, and transcripts reach hundreds of megabytes. Chat also sends people back to the terminal: for every answer in their own words, and for 14 of Claude Code's 20 built-in commands.

## Decision

**The Host daemon turns a terminal into one Chat state. Clients draw it and send back what the person did.**

```text
transcript, screen, hooks -> adapter (translates) -> Chat state (one pure function) -> clients (draw)
```

A Chat state is a list of **rows** and one **status**. Its types are generated from the proto for Rust, Web, Mobile and Desktop TSX. No client keeps its own copy, regroups rows or words a line.

### Rows

There are five kinds. Every row has `id`, `at` and `kind`.

| Kind     | What it is                                              | Fields                                                                      |
| -------- | ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `you`    | A message, or a slash or `!` command, the person sent   | `text`, `images`, `command`, `send_id`                                      |
| `reply`  | What the agent said                                     | `text` (Markdown)                                                           |
| `steps`  | Everything the agent did between two messages           | `line` ("Read 2 files, edited 1 file"), `problem` ("1 failed"), `running`   |
| `agent`  | A subagent                                              | `name`, `task`, `line`, `state`, `background`, `tools`, `duration_ms`       |
| `notice` | Something that happened: an error, a hook, a compaction | `text`, `code` (drawn in monospace), `tone`: `plain`, `failed` or `divider` |

- **A row is one line of facts, never a body.** Whatever opens is read when it opens, with `ReadDetail(id)`: the steps of a `steps` row, the output or diff of a step, a subagent's steps and result, a command's output, a compaction's summary. An open row is read again when it changes.
- **Thinking, edits and answered questions are steps.** A step has `id`, `kind`, `verb`, `subject`, `added`, `removed`, `problem` and `duration_ms`.
- **The last row of a finished turn carries `end`:** when it ended, how long it took, and the files it changed with their counts.

### Status

One object, always sent whole. `phase` holds exactly one value, so a client cannot show two at once.

| `phase`       | Carries                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `not_started` | `example`: what the agent shows in its own empty field                                                                                    |
| `idle`        | `suggestion`                                                                                                                              |
| `working`     | `since`, `line` ("Running pnpm check"), `agents`                                                                                          |
| `asking`      | `request`: `id`, `kind`, `command`, `files`, and `questions`: whether several answers fit, and every option's `id`, label and description |
| `panel`       | `screen` (what the terminal shows, with its colors), `keys` (the ones the panel takes), `link`                                            |
| `unavailable` | `reason`                                                                                                                                  |

Beside the phase: `tasks`, `background`, `queued`, `settings` (model and thinking level), `limits` (the agent's **Agent limits**), and `answered` (the last request, what was chosen and on which device).

- `idle` and `working` come from the **Agent state** the agent reports. The screen only adds `asking` and `panel`.
- `queued` is empty for an agent that does not record its queue. `answered` comes from the **Inbox**, which already records who answered.

### Everything can be finished in Chat

Switching to the terminal is a choice, never a step. Whatever an agent shows is one of three things, and Chat handles the first that fits.

1. **A request Sigo can read** is the request card. All of it is answered there: more than nine options, several answers, several questions, and **an answer in the person's own words**, typed in the message field. The Host daemon answers with the agent's own cursor ("How an answer is pressed", below).
2. **A plain list** is the same card: a trust or an update question, or Codex's permissions. One reader finds the rows and the cursor for every agent, so a new menu needs no code of its own. A list is plain when its hint line names only moving, choosing and leaving. `/model` in Claude Code and Antigravity and `/resume` in Codex are not: they also search, change the effort, or choose between this session and every new one, so they are panels. The composer's settings ("Model and thinking level", below) are the short way to change a model.
3. **Anything else is a panel:** the agent's screen, live, above the message field, with buttons for the keys it takes and `Esc` to close it. Text typed in the message field goes into it. The person sees what they press, so nothing is guessed. `/status`, `/config` and `/mcp` work this way.

- **A permission is a card only when the card shows all that `Yes` allows**, word for word: the command from the hook's report, or the whole of the agent's own dialog. When its start is off the screen, it is longer than 4,096 characters, or it holds characters that draw nothing or turn text around, it is a panel. A change of files follows the same rule: whoever leaves out a line, an edit or a file says so (200 lines, 50 files), and then it is a panel (amended by SIGO-1320). The Inbox offers no key for it either ([Decision 0206](../design/decisions/0206-approve-waits-for-the-whole-text.md)).
- **The screen is read whole or not at all** (SIGO-1320). The core sends a paint in pieces of 16 KiB. The Host daemon collects them up to the core's end mark before it decodes them. When it gets no whole paint twice in a row, Chat says that it cannot read the terminal: a part, or an older screen, could show a request that is not the one the agent waits for.
- Every command is in the `/` list and works; none is marked as terminal only.
- Unsent text in the terminal is shown in Chat. It can be replaced, or moved into the message field.
- When `Stop` does not end the turn, the panel opens, so the agent's own keys are there.
- A sign-in shows its link, which opens on the device in hand. The code goes into the message field.

**Not covered:** a conversation that Sigo cannot read at all, which has no rows to show. That is a terminal on a **Remote machine**, Codex in its daemon mode, and an agent version outside the verified range. There Chat shows the terminal in its place, with one line that says why, instead of a page with a button. An editor that fills the screen, such as the one `/memory` opens, works as a panel but is easier in the terminal.

### How an answer is pressed

Tried on 2026-12-25 with Claude Code 2.1.358, Codex 0.178.0 and Antigravity 1.6.4, in an isolated core. Every answer arrived whole, Chinese included.

|                                  | Claude Code                          | Codex                                      | Antigravity                         |
| -------------------------------- | ------------------------------------ | ------------------------------------------ | ----------------------------------- |
| Before the first key             | Nothing                              | `Shift+Left`, or keys go to the main field | Nothing                             |
| Own words, to a question         | Move to the last row, paste, `Enter` | Paste, `Enter`, on the first row           | Last row, `Enter`, paste, `Enter`   |
| Own words, refusing a permission | Move to `No`, `Tab`, paste, `Enter`  | Choose `No`, then send a normal message    | Move to `No`, `Tab`, paste, `Enter` |
| Several answers                  | `Space` on each, `Enter` on `Next`   | The question it showed took one            | `Space` on each, `Right` or `Enter` |
| After the last question          | A review page: `Enter` on `Submit`   | Nothing                                    | Nothing                             |
| Twelve options                   | Not tried; it was asked with four    | Arrow keys reach all                       | Arrow keys reach all                |

- **Move, look, then confirm.** The Host daemon sends the arrow keys together, reads the screen, and presses `Enter` only when the cursor is on the chosen row. No key was lost in bursts of up to 12. The new cursor was on the screen after 11 to 14 ms (median, 48 presses; the slowest took 78 ms), so the look costs nothing a person notices.
- **The options come from the agent's record, the cursor from the screen.** In a terminal of 44 by 20, Claude Code shows one option at a time, with `↑ 3 more` and `↓ 1 more`. The row numbers still say where the cursor is.
- **When the agent does not react as expected, the Host daemon stops pressing** and the request becomes a panel, "Finish this one here". It never presses `Enter` on a row it cannot see.
- **Text is forced in, so the look is the only guard.** Core refuses to paste while an agent waits (`blocked`), unless told to. The Host daemon does that only for an answer, a panel, or an empty message field it has just seen.
- **A key sequence that has begun is finished,** also when the device that asked for it loses its connection. Half an answer would leave the agent on another question.
- **Of a refusal, the step shows only the person's own words.** Claude Code adds an English instruction for the model to the same record.
- **The message field wins over a wait with nothing to answer.** Core reported Antigravity as waiting while its empty message field was open and took a message. The **Agent state** stays as reported; Chat shows the message field, not a panel.

### Model and thinking level

Both can be changed in Chat for all three agents, on every device. Today only Antigravity's can: the adapters for Claude Code and Codex report no settings.

|                       | Claude Code                                               | Codex                                   | Antigravity                         |
| --------------------- | --------------------------------------------------------- | --------------------------------------- | ----------------------------------- |
| Change it             | Open `/model` or `/effort`, move to the choice, press `s` | `/model <model> --reasoning=<level>`    | `/model <model>`, `/effort <level>` |
| Applies to            | This session only                                         | This session only                       | Not tried on 1.6.4                  |
| The choices come from | The rows of its own `/model` list                         | Its model catalog, with levels by model | Its model list, as today            |
| The current value     | Its status line, at once                                  | The line under its message field        | The line under its message field    |

- **A choice in Chat is for this conversation.** It never changes what new sessions start with. Claude Code's typed commands do: `/model sonnet` and `/effort high` both answered "saved as your default for new sessions" (2.1.358). Decision 0114 noted that `/effort` did not, and ruled out keys in an agent's list; `s` in that list is now the only way to keep the default alone.
- **Chosen while the agent works,** it waits and is applied when the agent is ready ([Decision 0120](../design/decisions/0120-chat-working-text-only-and-settings-after-the-turn.md)).
- **What shows is what the agent says,** never what was sent. A choice it did not take goes back. When the agent does not say what it uses, as with a Claude Code that was started by hand, the button shows the name of the setting.
- **The screen says when a command is done, not core.** Core watches for about five seconds whether the agent began to work, which a command never does. Without that wait the lists of Claude Code open in 0.3 seconds.
- **A question the agent asks back is a request.** Claude Code asks once more before it changes the model of a long conversation; the card shows it.
- **Opening a list leaves no row.** Claude Code records a list that was closed without a choice as a command. Chat leaves it out.

### Agent limits that are right

The ring under the message field stays, and shows a number only when it is true. Checked on 2026-12-25, each agent still reports its limits; Sigo is what loses them.

| Agent       | What is wrong today                                                                                                                                                        | What changes                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | Nobody writes the reading. The rewrite in Rust dropped the status line that Sigo gave each session, so the last reading with numbers on the owner's Mac is from 2026-12-18 | The status line goes back into the launch settings, beside the permission hook. It runs the person's own status line unchanged     |
| Codex       | Only conversations from the two newest start dates are read, so a longer one is missed. A used-up window is red although the account goes on with paid credits             | The numbers come from the conversation's own record, which Chat reads anyway. A used-up window with credits says so and is not red |
| Antigravity | The numbers are right, but asked for once, when Chat opens                                                                                                                 | Asked for again when a turn ends while someone watches, at most every five minutes. It takes no model turn                         |

- **A window whose reset time has passed has no number** until the agent reports again. Today it shows 0%, which is wrong as soon as the subscription was used somewhere else.
- **One reading per agent and computer, the newest wins,** whichever terminal it came from. It is part of the status, so clients no longer ask every minute.
- **The numbers are the agent's own.** A Bot that ran into a limit no longer marks that limit here, as `GetAgentLimits` did; the agent's next report has it.
- A Claude Code that was started by hand, without Sigo's settings, reports nothing itself. It shows the computer's newest reading and its age.

### Refresh

**Something changed, so look. Nothing changed, so sleep.**

1. **Read only while someone watches.** A hidden Chat view stops watching. All watchers of a terminal share one reader.
2. **Four things start a look:** the system reports that the transcript file changed, core reports another agent state, a hook brings a request, or the person did something. Changes within 30 ms are one look.
3. **One timer:** once a second while the agent works, asks, has a panel open or does not report its state, and for five seconds after it stops, because some agents open a dialog without saying that they wait. It also covers a missed file report. After that an idle agent has no timer.
4. **An update is either `full` or `changed`.** `full` names the agent and the conversation, and has the newest rows, whether older ones exist, and the status. `Watch` says how many rows: 100 on a large screen, 30 on a phone, 0 for the status alone, which an Inbox card uses (`older` then says whether there are any). `changed` has the `added` rows, the `replaced` rows, and the status if it differs. A client adds the first at the end, replaces the second by `id`, and ignores a replaced row it has not loaded.
5. **When in doubt, `full`.** A new stream starts with it. So does another conversation, a rewind, a replaced file, or a row that went away. There is no cursor, no resume and no delete message. Older rows a client has loaded stay if the first row of the `full` is among them, so a reconnect does not lose the reader's place; otherwise the client starts over.
6. **A slow connection gets fewer updates, never a backlog.** What changed while an update was on its way goes into the next one.
7. **Clients count time themselves.** The Host daemon sends `since` and its own `now`, not a ticking label.

### Fast to open, never empty

- **A conversation opens from its end.** The Host daemon reads the transcript backwards until it has the rows asked for, and `ReadOlder` goes on from there. The size of the file does not matter. Tasks and background work that began earlier are filled in by one pass behind the first rows, which streams the file and does not hold it in memory.
- **A Chat view that was open before shows its last rows at once,** from memory, and the first `full` corrects them. Nothing is written to disk.
- **A sent message shows in the next frame** on the device that sent it. The Host daemon puts its `send_id` on the matching `you` row, and the client then drops its own copy. A message that did not go in comes back to the composer with the reason.
- **What was sent is kept while nobody watches,** for the 64 terminals left last, until the Host daemon restarts. A device that lost its connection right after sending finds its message, and never offers it to be sent again. It waits 10 seconds for the row, counted from when it is connected again.

The budgets are the same for every device. Over the relay, add one network round trip.

| Target, measured on a real conversation                             | Budget (p95)  |
| ------------------------------------------------------------------- | ------------- |
| Open Chat, any transcript size, to its first rows                   | 100 ms        |
| The agent writes, the device shows it                               | 100 ms        |
| A request from a hook shows; one that only the screen shows         | 100 ms; 1.1 s |
| Open a row                                                          | 50 ms         |
| Data for the first 30 rows on a phone                               | 64 KB         |
| Wakeups of the Host daemon for an open Chat view with an idle agent | 0             |

### Every device

Desktop, Web, iPhone, iPad and Android get the same state from the same service. Chat is a core capability on all of them ([client capabilities](../client-capabilities.md)).

| What differs                         | Desktop                        | Web                                          | Phone and tablet                                  |
| ------------------------------------ | ------------------------------ | -------------------------------------------- | ------------------------------------------------- |
| Reaches the Host daemon              | On this computer, or the relay | The relay                                    | The relay                                         |
| First rows                           | 100                            | 100; 30 in a narrow window                   | 30; 100 on a tablet                               |
| Stops watching                       | The pane is hidden             | The page is hidden                           | Another screen, the background or the lock screen |
| Client code that applies updates     | Rust                           | TypeScript, one module shared with the phone | The same module                                   |
| How it looks and what a row opens in | Its boards                     | Its boards                                   | Its boards                                        |

- **Rows without bodies are what make the phone fast.** In the latest Claude Code conversations on one Mac, the newest 30 rows are 14 KB (median) and 54 KB (p95). With every tool body they are 278 KB and 841 KB.
- **Coming back is like opening again.** A phone that was in the background, slept or changed networks shows its last rows at once, then takes a `full`.
- **Notifications and the lock screen do not need Chat to be open.** They go through the Inbox, which reads the same `look`. `Answer` and **Quick reply** wait for each other on one terminal, so the first answer wins between them too.
- **Several devices can watch one conversation.** They all get the same state. A message sent on one appears on the others as a row. The first answer wins, and `answered` tells the others who gave it (answering rule A13). Text not yet sent, scroll and open rows stay on the device.
- **Applying an update exists twice, in Rust and in TypeScript,** and is only: add, replace, start over. One set of recorded updates tests both.

### What a client can ask

A new `sigo.chat.v1.ChatService`. Each request is one call with one answer; only `Watch` streams.

| Call                                      | Notes                                                                                                                            |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `Watch`                                   | Streams the updates                                                                                                              |
| `ReadOlder`, `ReadDetail`, `ReadCommands` | Older rows before an `id`, as many as asked; what a row opens to; the `/` list                                                   |
| `ReadLastAsked`                           | What the person last asked each of up to 64 agents, for a list of them. Read for the call and not kept                           |
| `ReadChoices`                             | The models an agent offers and the thinking levels of each. The agent says them, so it can take a second the first time          |
| `Send`, `PutImage`                        | `Send` fails with the terminal's unsent text, unless told to replace it                                                          |
| `Answer`                                  | The request's `id` with the chosen option ids or text. The Host daemon works out the keys.                                       |
| `Press`                                   | A key or text for the open panel, the only place where a client names a key. Fails when another panel, or none, is open by then. |
| `Stop`, `Set`                             | End the turn; change the model or the thinking level, for this conversation                                                      |

Who may do this does not change: a device that may only look can use `Watch` and the reads. A read whose `id` is gone fails, and the client opens `Watch` again.

**These calls never use the last look.** `Send`, `Answer`, `Press`, `Stop` and `Set` read the screen again right before a key is pressed, and an answer to a request that is no longer there fails as a **Stale request** (ADR-0086, answering rule A13).

### Adding an agent

An adapter is a small table of facts (app id, name, verified versions) and four functions:

| Function | From                              | To                                                                  |
| -------- | --------------------------------- | ------------------------------------------------------------------- |
| `find`   | a terminal                        | its conversation, or why there is none                              |
| `read`   | the transcript                    | entries, tasks and settings, in the shared internal model           |
| `look`   | the screen                        | ready (with a draft or a suggestion), a request or list, or a panel |
| `keys`   | what the person did, and the look | the keys to press                                                   |

The Inbox's **Quick reply** uses the same `look`, and presses one key. Entries stay inside the Host daemon. Folding, turn ends, wording and refresh are the same code for every agent.

## What this gives up

- Opening a row takes one round trip. On a phone the row shows that it is loading for as long as the network takes.
- **The Detailed view goes** ([Decision 0150](../design/decisions/0150-chat-display-follows-the-claude-app.md)). Opening a `steps` row shows its thinking and every call, so a second view of the same thing is not needed.
- A finished turn no longer keeps a copy of its task list. Tasks show only in the status.
- Agents have their plan tools off by default now, so a launch from Sigo turns them on: `CLAUDE_CODE_ENABLE_TODO_TOOLS` in the settings Sigo passes to Claude Code, and `tools.update_plan.enabled` for Codex. A Codex rollout has the plan only as the source of a script, so a `PostToolUse` hook saves the newest one beside the permission report. OpenCode's `todowrite` calls are read when the person has turned that tool on. Pi and Antigravity have no plan tool.
- A changed display rule reaches a computer when its Host daemon is updated, not when the app is.

## One cut

**The new path replaces the old one in one change, and the old one is deleted in it** (decided by the owner on 2026-12-25). No second service, no fallback, no support for older apps.

- **Changed together:** the Host daemon, Desktop, Web and Mobile. `pnpm check` already fails when one of the three loses the tests that prove its Chat.
- **Deleted:** `ConversationsService/Channel` and its messages, `WorktreeService/GetAgentLimits` (only Chat uses it), `sigo-conversation-client`, `toChatEntries` and the rest of `contexts/conversations/src/display`, the hand-written channel client, Desktop's snapshot parser, and the Detailed view.
- **Stays:** `GetCallerContext` and `NativeExplainerService`, which the `sigo` CLI and Explainers use.
- **Also deleted:** `ReplyInboxRequest.question`, which named one question among several of a blocked request. A `request` has an `id` for that.
- **Moves to the new `request`:** the Inbox's request cards on Web and Mobile, which use helpers from that display folder, and Web's reading of a question's options, which uses the old channel.
- An app and a computer of different ages have no Chat view with each other. Terminals and the Inbox still work, because the Environment protocol version does not change. _Replaced by [ADR-0108](./0108-one-answer-to-compatibility.md): a break raises that version, and `proto:breaking` has no waivers._
- `proto:breaking` needs a waiver for this ADR, as ADR-0081 had. [ADR-0101](./0101-one-os-managed-daemon-that-follows-desktop.md) is not needed for the work, only before the next release, so that an installed Desktop brings its Host daemon along.

## Considered options

- **Keep the rules in the clients and share one library.** Rejected: Desktop is Rust and TSX, Web and Mobile are TypeScript, so one of them would run the other's code through a bridge, and every rule would still wait for three releases.
- **Send the whole state on every change.** The simplest contract. Rejected: a long conversation would cross the relay every second while an agent works. `changed` costs one rule more.
- **Push every agent event through to the client.** What exists now. Rejected: it is where the request and response types and the cursors come from. The new path also reacts to every change, but only the state leaves the Host daemon.
- **Look once a second.** The first draft of this ADR. Rejected: every row would be late and an idle computer would keep waking. On macOS a change to a file that its writer keeps open was reported in 0.05 ms (median of 20, at most 3.1 ms).

## Open

- **Not tried yet:** whether Antigravity keeps a model chosen in Chat for new sessions, its permission box on 1.6, Claude Code's model list on an account with more models, its `/model` list while it works, sign-in and update dialogs, `/resume` and `/rewind` in Claude Code, a permission request with a long command in a small terminal, and own words beside chosen options of a question that takes several.
- **Hidden text for a password** is guessed from the words above the field (such as "password" or "token"). Core does not report that a terminal hides what is typed.
- **The budgets** are proposals until they are measured.
- **On the boards and not in the state yet:** taking back a queued message, `Undo` on the changed files, and Codex's permissions as a setting.
- **How Chat looks** is on the boards: a request and the panel in [Decision 0198](../design/decisions/0198-everything-an-agent-asks-is-answered-in-chat.md), the bottom of a chat in [Decision 0199](../design/decisions/0199-one-card-at-the-bottom-of-a-chat.md).
