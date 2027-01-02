# Rules: words and marks

What holds **now** for every word, number and state mark on every platform. The [glossary](../../../GLOSSARY.md) owns the terms; decisions [0008](../decisions/0008-agent-status-colors.md), [0009](../decisions/0009-unread-bold-no-dot.md), [0164](../decisions/0164-settings-open-list-and-plain-copy.md), [0178](../decisions/0178-one-dialog-and-plain-words.md) and [0179](../decisions/0179-tabs-on-top-places-and-agents.md) say why.

## The test

**Read it aloud to someone who has never used a terminal.** They should know what happened and what to press.

## State marks

| State            | Mark (`StateMark`)                                   | Word        |
| ---------------- | ---------------------------------------------------- | ----------- |
| Needs you        | Red dot, `status-attention`                          | `Needs you` |
| Working          | Amber braille spinner, 2 by 3 dots, `status-active`  | `Working`   |
| Done, not opened | Green dot, `status-done`, and the name in 500 or 600 | `Done`      |
| Idle             | Gray ring                                            | `Idle`      |
| Error            | The word itself in `danger`                          | `Error`     |
| Offline          | None; the row turns `fg-subtle`                      | `Offline`   |

In a conversation, what runs now has no mark: it is the step in words with a light that goes through them, then the time. No spinner, and never the logo ([0199](../decisions/0199-one-card-at-the-bottom-of-a-chat.md)). Only the list above the field has marks, for the plan and for work in the background: a filled circle with a check is done, a ring that turns is in progress, an empty ring waits ([0251](../decisions/0251-the-plan-is-a-checklist-of-circles.md)).

A computer whose version cannot work with this app looks like one that is offline, and its word is what to do: `Needs an update` when it is the old one, `Update Sigo` when this app is.

Only what works moves. With reduced motion the spinner is one solid dot. One thing moves in a row, so a Bot that works has no spinner: its own dots close and open, in its row and beside the name of its page, and all Bots share one beat of 3 seconds with a rest. With reduced motion it has the solid dot too. Everywhere else its mark is still ([0269](../decisions/0269-bots-that-work-move-on-one-beat.md)). It works while it answers in any conversation, or while an agent or another Bot is at something it gave out. A phone row has room for one thing at its right end, so done and idle show the time there and no mark (rule [T6](./phone.md)).

The status of a Task is something else: a circle in its own color, set by the Workspace. It is never used for an agent, and `In progress` is one of its words, never an agent's.

## Who has a Task

One set of words for people and Bots, on every surface ([0065](../decisions/0065-task-first-class.md#one-assignee-and-who-works-on-it)).

| Meaning                    | Words                                                    | Not                                             |
| -------------------------- | -------------------------------------------------------- | ----------------------------------------------- |
| The field                  | `Assignee`                                               | `Owner`, `Task owner`, `Bot`                    |
| Give it, take it, clear it | `Assign to <name>`, `Assign to me`, `Unassign`           | `Hand off`, `Delegate`, `Claim`, `Remove owner` |
| Nobody has it              | `Unassigned`, with a dashed ring in the place of a face  | `No owner`, an empty place                      |
| Who works on it            | `Claude Code on Leen’s MacBook`, and the time it started | `Running`, `Online`, a `Working` mark           |

A Workspace, a computer and a Bot have an owner. A Project has a `Lead`.

## What a Task waits for

Relations between Tasks have one set of words ([0072](../decisions/0072-task-properties-relations-subtasks.md#relations)). `Waiting on` is only for Tasks that hold this one now.

| Meaning                       | Words                                            | Not                                         |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------- |
| The relation, from its ends   | `Blocked by`, `Blocking`                         | `Depends on`, `Prerequisite`                |
| It cannot start yet           | `Waiting on PAY-39`                              | `Blocked`, which is a status people can add |
| The same in a row or a card   | An hourglass and how many, in `fg-muted`         | Red, or the word                            |
| Nothing holds it              | Nothing                                          | `Ready`, `Unblocked`                        |
| The same thing, written twice | `Duplicate of PAY-39`; on PAY-39 it `Duplicates` | `Merged into`                               |

## Versions of a text

A Document, the description of a Task and the brief of a Project have **Earlier versions** ([0077](../decisions/0077-workspace-documents-screen.md#earlier-versions-m2), which has every sentence). A version is called by its name, or by what changed: `Edited two parts`. The present one is `Now`. What it added is `Added`, what it took out `Removed`.

| Say                                   | Not                                      |
| ------------------------------------- | ---------------------------------------- |
| `Earlier versions`, `version`         | `History`, `revision`, `snapshot`, `#12` |
| `Restore this version`, `Back to now` | `Revert`, `Roll back`, `Exit preview`    |
| `Name this version`                   | `Pin`, `Tag`, `Save version`             |
| `This is how it was 2 hours ago`      | `Viewing`, `Read-only`                   |

## Connectors

What a Bot may use outside Sigo is a **connector** ([0218](../decisions/0218-connectors.md)). The same words on every platform:

| State              | Look        | What to press             |
| ------------------ | ----------- | ------------------------- |
| `Connected`        | `fg-subtle` | Nothing                   |
| `Sign-in expired`  | `danger`    | `Reconnect`               |
| `Changed`          | `fg`        | `Review`                  |
| `Computer offline` | `fg-subtle` | `Try again`, once for all |

What a Bot may do: `Read and write`, `Read only`, `Off`. `Turn on` and `Turn off` are for one Bot and can be undone. `Disconnect` ends the sign-in for every Bot and asks first.

## Chat apps

In Bot settings, **Chat apps** shows each account's state, including Connected ([0220](../decisions/0220-chat-apps.md)). The next step stands beside the state or under the row.

| State                                  | Next step                                                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Connected                              | Send a message in the chat app.                                                                |
| Connecting                             | Sigo retries. If it takes time, check the computer's connection.                               |
| Not finished                           | Continue setup. The line above names the step that is missing in Lark.                         |
| Waiting for approval                   | Show in Lark. An administrator has to approve the version.                                     |
| Not paired yet                         | Open in Telegram, or Show code for Lark                                                        |
| App Secret needed, App Secret rejected | Enter App Secret                                                                               |
| Turned off in Lark                     | Show in Lark. An administrator has to turn the app on again.                                   |
| Token needed, Token rejected           | Enter token                                                                                    |
| Used elsewhere                         | Use here for a webhook. Stop the other program or choose Enter token when it fetches messages. |
| Computer offline                       | Wake or turn on the computer, then try again.                                                  |

The row in Settings says `Telegram`, `Lark`, `Telegram, Lark` or `None`. The words of Lark, and the marks for checked, not found and not checkable, are in [0226](../decisions/0226-lark-as-a-chat-app.md).

An allowed group has **Answer only** or **Can read**. If the model cannot answer there, that group has **Change model**.

## Routines

A **Routine** has a page with what happened each time it started ([0233](../decisions/0233-a-routine-has-a-page-and-each-time-a-conversation.md)). The button is `Start now`. Never `run`, `job` or `execution`; `hit` is a word of the code. The same words on every platform:

| What became of it     | Look                                   | Words                                                              | Next step                                                                         |
| --------------------- | -------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| It reported something | `fg`, 600 until it is opened           | How the report begins                                              | Open it and reply                                                                 |
| Nothing to say        | `fg-muted`                             | `Nothing to report`                                                | None                                                                              |
| Iris is on it         | Amber dots                             | `Iris is working on it`                                            | None                                                                              |
| It asks something     | Red dot                                | The question, `Needs you`                                          | Open it and answer                                                                |
| It failed             | `Failed` in `danger`                   | What was in the way                                                | The button that fixes it, or `Try again`                                          |
| It could not start    | `fg`                                   | `Waits for a model`, `Waits for MacBook Pro`, `Waits for its turn` | `Open Models`; wake the computer; none. It says that it starts by itself          |
| A newer one came      | `fg-muted`                             | `A newer one took its place`                                       | None                                                                              |
| Sigo turned it off    | The switch is off, the reason under it | `Turned off because …`                                             | `Change the time…`, `Reconnect`, `Choose repository…`, `Write to Iris` on a phone |

## Images and files of a message

What came with a message to a Bot stands above its words, and what went wrong is said where it happened, in plain gray text ([0237](../decisions/0237-images-and-files-stand-with-their-message.md)). The words of a failure are those of [ADR-0124](../../adr/0124-a-bot-conversation-takes-images-and-files.md). The page of a Task lists what its agents are handed, marked `Only you`, and a proposed Task names it before `Start`.

| Where                           | Words                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| In its own place, while writing | `Not added.` with `Try again`; `This is over 20 MB. Choose a smaller one.`; `MacBook Pro is out of space.`            |
| Under all of them               | `A message takes up to 10 attachments.`; `Iris’s model cannot see images.` with `Change model`                        |
| In its own place, in the text   | `On its way from MacBook Pro`; `Removed by you`; `Removed to make room`; `Not moved`; `Shows when Mac mini is online` |
| Under the message               | `pay-click.mov was not added. Iris does not take videos.`                                                             |

## Conversations of a Bot

A Bot has a **Main conversation** and any number of **Side conversations** with its owner ([0238](../decisions/0238-a-bot-has-more-conversations-with-its-owner.md)). In the UI the first row is `Main conversation`, the list is `Conversations`, and a new one is `New conversation`. Never `thread`, `topic` or `session`: comments and chat apps have threads, and a session is a word of the code. The same words on every platform:

| What                            | Words                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Start one                       | `New conversation`. Until a message is sent: `What is this one about?`                                                              |
| The menu of a Side conversation | `Rename…`, `Archive`, then after a line `Delete…` in `danger`. An archived one has no `Archive`; the Main conversation has no menu  |
| The fold at the end of the list | `Archived`, and how many                                                                                                            |
| Above the field of an archived  | `Archived. Your next message brings it back.`                                                                                       |
| Before it is deleted            | `Delete “<name>”?` `Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay.` `Delete` |

A message that has to wait is under [Messages to a Bot](#messages-to-a-bot). At the end of a row stands the time of the last message, or the one mark that matters more, in this order:

| The conversation        | Look                                     |
| ----------------------- | ---------------------------------------- |
| A card waits in it      | Red dot; the second line in `fg`         |
| The Bot answers in it   | Amber dots                               |
| Answered and not opened | Green dot of `Done`, and the name in 600 |
| Open, on the desk       | The row lies on `fill-selected`          |
| Archived                | The name in `fg-muted`, under `Archived` |

## Messages to a Bot

A message stands in the text the moment it is sent, and while all goes well nothing is said about it ([0272](../decisions/0272-every-message-to-a-bot-has-an-outcome.md)). A filled bubble is with the Bot; an outlined one is not yet. Never `Sending`, `Sent`, `Delivered`, `Queued` or `Pending`.

| What became of it                                  | Bubble   | The line under it                                                                                                                                              | To press                                          |
| -------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| The Bot has it                                     | Filled   | None                                                                                                                                                           |                                                   |
| Taken into the work it is at                       | Filled   | `Seen`                                                                                                                                                         |                                                   |
| Sent while an answer is written                    | Outlined | `Iris answers this next`                                                                                                                                       | `Edit`, `Cancel`                                  |
| The plan is used up                                | Outlined | `Waits for your Codex plan, back at 14:30`; on another day `back on Thursday at 9:00`; without a known time `Waits for your Codex plan`                        | `Use another model`, `Edit`, `Cancel`             |
| Signed out, no model, paused                       | Outlined | `Waits until you sign in to Codex`, `Waits until Iris has a model`, `Waits until you resume Iris`                                                              | `Edit`, `Cancel`; the card has the fix            |
| The computer is offline                            | Outlined | `Waits for Mac mini. Kept on this iPhone and sent while Sigo is open.`; also `on this phone`, `in this browser`, and `on this Mac and sent while Iris is open` | `Edit`, `Cancel`                                  |
| This device is offline                             | Outlined | `Waits for a connection. Kept on this iPhone and sent while Sigo is open.`                                                                                     | `Edit`, `Cancel`                                  |
| The Cloud computer is used up for today            | Outlined | `Waits for the Cloud computer. Kept on this iPhone and sent while Sigo is open.`                                                                               | `Edit`, `Cancel`; the card has the fix            |
| The device has no room to keep it                  | Outlined | `Waits for Mac mini. There is no room to keep it on this iPhone, so leave Sigo open.`                                                                          | `Edit`, `Cancel`                                  |
| It may have arrived; the computer was not read yet | Outlined | As above for what it waits for                                                                                                                                 | None: a changed message could become a second one |
| Three other conversations are answered first       | Outlined | `Waits for its turn. Iris is busy in three other conversations.`; also `in two other conversations and one Outside conversation`                               | `Edit`, `Cancel`                                  |
| The conversation is full                           | Outlined | `Waits until there is room`                                                                                                                                    | `Edit`, `Cancel`; the card has the fix            |
| The computer said no                               | Outlined | `Not sent. MacBook Pro is out of space.`                                                                                                                       | `Try again`, `Edit`, `Cancel`                     |
| No answer came                                     | Filled   | `No answer. DeepSeek did not reply.`                                                                                                                           | `Try again`, `Use another model`                  |
| Canceled                                           | None     | `Canceled`                                                                                                                                                     | `Undo`                                            |

Before anything waits, one line above the field: `Your Codex plan is used up until 14:30. What you send waits.`, `Mac mini is offline. What you send waits on this iPhone.`, and with something in the tray `Mac mini is offline. Images and files can be sent when it is back.`

Signing out deletes what waits on the device, and the question before it says so: `2 messages that wait on this iPhone are deleted.`

**What the Bot does now** is a verb in `-ing` and the thing, in the words of the person: no name of a tool, no dots at the end. The name of the thing stands in place of the general word when it is known: `Reading Refund rules in Notion`. A tool without words is a mistake that a test finds.

| The Bot                                       | Words                                                      |
| --------------------------------------------- | ---------------------------------------------------------- |
| Uses no tool, or a step is over               | `Thinking`                                                 |
| Reads its Tasks; writes one                   | `Looking at its Tasks`; `Writing down the Task`            |
| Starts, starts again, stops an agent          | `Starting an agent`; `Stopping the agent`                  |
| Answers an agent; sends a result back         | `Answering the agent`; `Asking the agent for a correction` |
| Reads a result; gives it to you               | `Checking the result`; `Preparing the result for you`      |
| Reads terminals; offers to look after them    | `Looking at your terminals`                                |
| Reads rules, memory or a skill; keeps a skill | `Looking up how you want it done`; `Saving a skill`        |
| Changes its memory                            | `Updating its memory`                                      |
| Searches older messages                       | `Looking through your earlier messages`                    |
| Reads, makes, changes or deletes Routines     | `Looking at its Routines`; `Preparing the Routine`         |
| Uses a connector; asks for one                | `Reading Linear`, `Writing to Linear`; `Asking for Notion` |
| Looks for what its connectors can do          | `Looking at your connected services`                       |
| Uses a service that Sigo cannot name          | `Using a connected service`                                |
| Reads a file that you sent                    | `Reading the file`                                         |
| Asks you something; proposes a Bot            | `Preparing a question for you`; `Preparing a new Bot`      |
| Prepares something to send                    | `Preparing a message`                                      |
| Waits for a service for more than ten seconds | `Waiting for Linear`                                       |

**What it did** stands under its text: `Stopped`; `Withdrawn.` and why; `Remembered:`, `Corrected:`, `Forgot:` with `Undo`, then `Undone:`; `Remembered 5 things` with `Show`, or `Corrected`, `Forgot`, and `Changed 5 things` when they are not all the same.

## Rules

| #   | Rule                                                                                                                                                                                                                                                | Check         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| W1  | **No internal names**: not `core`, `socket`, `daemon`, `PTY`, `Relay`, `HEAD`, `checkout`, `hc`, a protocol or a file path that is not the person's own. Say what it is to the person: the computer, the terminal, the connection, the last commit. | `plain-words` |
| W2  | A state is said in one sentence: what happened, and only if it is not plain, what it means. `vps-tokyo is offline. Its agents keep running.`                                                                                                        |               |
| W3  | Normal is not said. Nothing reads `Online`, `Connected`, `Ready`, `Up to date` or `Secure` unless it was asked. The list of connectors is where it is asked: each says `Connected` ([0218](../decisions/0218-connectors.md)).                       |               |
| W4  | Encryption is explained once, where a computer or phone is added. It is not repeated on cards, previews or lists.                                                                                                                                   |               |
| W5  | Buttons start with a verb and are at most three words. `…` only when more is asked before anything happens. No arrow after a label.                                                                                                                 |               |
| W6  | Sentence case. A short sentence of its own ends with a period; a label, a title and a button do not.                                                                                                                                                |               |
| W7  | Time is `now`, `4m`, `12m`, `1h`, `2d`, then `Dec 12`. In a sentence it is written out: `12 minutes ago`. Changes are `+38 −12`, with a real minus.                                                                                                 |               |
| W8  | A count matches the list it counts, on the same screen and on the ones before and after it.                                                                                                                                                         |               |
| W9  | Every board uses the same people, computers and work: see [sample data](./sample-data.md).                                                                                                                                                          | `sample-data` |

## Not settled

Nothing at the moment.
