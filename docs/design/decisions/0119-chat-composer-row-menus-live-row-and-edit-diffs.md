---
id: 0119
title: "Chat follows the Claude app and the agents' own inputs: a one-line composer with settings and a usage ring under it, each agent's `/` `@` `$` menus, one live row at the end of the stream, edits shown with their diff when the turn ends, Claude Code's questions read from its transcript, plainer empty and error states, a sent message that shows at once, and Stop that hands back a message the agent had not answered"
group: Chat view (proposed 2026-12-11, in review)
date: 2026-12-11
---

# 0119 Chat follows the Claude app and the agents' own inputs: a one-line composer with settings and a usage ring under it, each agent's `/` `@` `$` menus, one live row at the end of the stream, edits shown with their diff when the turn ends, Claude Code's questions read from its transcript, plainer empty and error states, a sent message that shows at once, and Stop that hands back a message the agent had not answered

> 2026-12-11, asked for by the owner after reviewing the Chat boards side by side with Claude Code and the Claude app, in two rounds, then after trying Chat on a new conversation (§7, §8). The owner chose: finished tool calls fold away while the agent works and only the step in flight shows; edits fold while the agent works and show with a short diff when the turn ends; the working line moves into the stream as its last row; usage is a ring with the details on hover; a message sent while the agent is idle shows at once as a plain bubble, not dimmed.

> §3 partly superseded by [0120](./0120-chat-working-text-only-and-settings-after-the-turn.md) (2026-12-11): while the agent works, finished runs no longer stay as quiet lines; the turn shows only its text, and the live row opens to all its calls.

> §2 partly superseded by [0201](./0201-chat-commands-and-skills-from-the-agent.md) (2026-12-24): Codex's `/` lists its skills as well as its built-in commands, `$` lists the skills Codex itself reports, and Claude Code's built-in commands come from Claude Code; Sigo adds only those it leaves out.

> §8 "What Chat sends is what the composer holds" revised by [ADR-0086](../../adr/0086-chat-view-over-the-agents-own-program.md) (2026-12-17): Sigo clears the agent's input only when it holds a message the agent handed back. Other text there makes Chat ask first (`Replace and send` or `Open terminal`), so text typed in the terminal view is never dropped silently.

## Background

- **The composer is two rows.** Text sits on top and a toolbar below it ([0097](./0097-chat-composer-card-corners.md)), and 0114 adds the agent's settings to that toolbar. Claude Code's input is one line, with its mode and model on a line under the box.
- **Codex's `/` menu is empty.** The `/` menu ([0099](./0099-chat-composer-commands-and-long-pastes.md)) lists only Claude Code's commands: Host daemon builds the list for Claude Code and sends Codex none. Codex also opens skills with `$` in its terminal, and Chat has no such menu. Commands that worked in Codex's terminal could not be found in its Chat.
- **A live turn shows every step.** While the agent works, each tool call keeps a row, or a group line with counts ([0101](./0101-chat-tool-calls-fold-into-groups.md)), so a turn often opens with a pile of calls. The step in flight is named only by the working line above the composer ([0117](./0117-chat-task-board-and-status-line.md) §2), which reads as the state of the whole conversation. The Claude app shows the text, folds the work it has done, and moves one line at the end of the stream: the step in flight.
- **Edits hide their changes.** An edit row opens to its diff ([0088](./0088-chat-tool-row-states.md)), but a finished turn folds all its work ([0102](./0102-chat-finished-turns-fold-their-work.md)). What stays visible is `1 file changed +48 −0`.
- **Claude Code's questions arrive as terminal text.** Its question tool (`AskUserQuestion`) writes the question, a short header and each option's label and description to the transcript when it asks (checked on Claude Code 2.1.345: the record lands at once, the answer 11 minutes later). Chat ignores it and takes the question from Inbox's one-line summary (`answer: … (a · b · c)`), so the card falls back to bare keys under the terminal's last lines, which Web still shows until SIGO-319: clipped, scrolling both ways, and repeating the options.
- **The empty, unavailable and error states are a centred icon in a circle with two lines of text.** They say little about what to do next, and a link is the only action.
- **A sent message shows only once the agent's transcript has it.** Only a message sent while the agent works shows at once, as queued ([0117](./0117-chat-task-board-and-status-line.md) §4). Otherwise it goes through the terminal, the agent writes it down, and Host daemon reads it back; in a new conversation Host daemon also looks for the new transcript once a second. Until then the composer is empty and the stream unchanged, and then the message, the stream and the working line appear one after another.
- **Stop before the answer sends the old message again.** Claude Code (checked on 2.1.345) puts a message stopped before its answer back into its own input and drops it from the conversation. Chat does neither: the message stays in the stream, and the next one is pasted after it, so the agent gets both as one (`FIRSTMSG…SECONDMSG…`). Codex (0.177) keeps a message stopped early and leaves its input empty; a message queued in either agent goes out when the turn stops; a Chat bridge takes messages through ACP, not the terminal. Text typed in the terminal view and never sent is also pasted in front of a Chat message, for both agents.

Boards: [ChatComposer](../ChatComposer.dc.html), ChatAgentSettings, [ChatThread](../ChatThread.dc.html) (`status` = `sent`), [ChatToolRow](../ChatToolRow.dc.html), ChatToolGroup, [RequestCard](../RequestCard.dc.html).

## Decision

### 1. A one-line composer, with the agent's settings and a usage ring under it

- **The box is one row**: `+` on the left, the text field, then Send (or Stop, [0108](./0108-chat-stop.md)) on the right. It is 44px tall with one line. The text grows up to eight lines and then scrolls; `+` and Send stay on the last line. Pasted images and an open question ([0117](./0117-chat-task-board-and-status-line.md) §3) still sit inside the box, above the row.
- **The settings row sits under the box**, unframed, 28px tall:
  - **Left**: the selectors that [0114](./0114-chat-agent-settings-and-text-size.md) placed in the toolbar, unchanged in look and behaviour: Claude Code shows Model and Effort, Codex shows Model, Effort and Permissions, and a Chat bridge shows what it reports. Their menus open upward from the selector.
  - **Right**: a 14px usage ring for the agent's limits from [ADR-0053](../../adr/0053-agent-limits-from-agent-reported-local-channels.md). The ring fills to the window that is furthest used: `line` track, `fg-muted` arc, `danger` at 100%. Its accessible name says both windows (`Usage: 5-hour 34%, weekly 12%`).
  - **Hovering or focusing the ring opens a card** above it (`surface-popover`, 260px): `Usage` and `Updated 2 min ago`, then one row per window with its name, a 4px bar, the percentage and `Resets 3:40 PM`. With no reading, there is no ring.
  - **Status text** (an image still uploading) stands left of the ring while it lasts.
- **Phone composer**: follows the IOSChat board and omits agent settings selectors, per [0109](./0109-chat-agent-settings-and-commands.md).

### 2. Each agent's own `/` `@` `$` menus

- The composer opens the menus the agent opens in its terminal, with the same keys, in the `@` picker's look (0099). What you pick is typed into the draft as the agent writes it, and the message goes to the terminal as before (paste and Enter, [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md)).

  |     | Claude Code                                           | Codex                                                                                   |
  | --- | ----------------------------------------------------- | --------------------------------------------------------------------------------------- |
  | `/` | Built-ins, then the user's commands and skills (0099) | Codex's built-ins, in its own words                                                     |
  | `@` | Files and folders (0090, 0099)                        | Files and folders                                                                       |
  | `$` | Plain text                                            | Skills from the agent's folder and Codex's home, by name, each with its own description |

- **Codex's built-ins are a list Sigo keeps by hand**, as for Claude Code: Codex keeps no list of them on disk. Commands that open a picker in Codex's terminal (`/model` with no argument, `/permissions`, `/status`, `/resume`) carry the terminal mark and switch the pane to Terminal when run (0099).
- **`$` opens where Codex opens it**: at the start of the draft or after a space, followed by a name. `⏎` or `⇥` inserts `$name ` so the message can follow.

### 3. One live row at the end of the stream

- **While the agent works, the stream's last row is the live row**: the 16px Sigo mark tracing its S, what the agent is doing now with the shimmer, then the elapsed time in `fg-subtle`. The text follows 0117 §2: the call in flight (`Reading request-card.tsx`), else the task in progress, else `Working`. Running subagents add `· 2 agents` and a chevron that lists them under the row, as the working line did. Under reduced motion, and on boards, the mark and the shimmer are still frames.
- **Finished calls are not shown while the agent works.** The calls of the run in flight sit behind the live row: its chevron opens them, as a group opens ([0101](./0101-chat-tool-calls-fold-into-groups.md)). When the agent goes back to writing, the run it finished stays as one quiet line in its place, worded as a group line (`Ran 3 commands, read 2 files`) even for a single call; a failure keeps its `· 1 failed` there.
- **The text stays in full.** Messages the agent writes between runs show as they arrive, so nothing new is missed; only the process folds.
- **The working line above the composer goes.** The task board stays pinned above the composer (0117 §1), and queued messages sit just above the live row.
- **Inside an opened run or a finished turn**, a running tool row still carries the shimmer on its label and summary, and a running group line on its current call.

### 4. Edits fold while the agent works and show with their diff when the turn ends

- **While the agent works**, edit and write calls (Claude Code `Edit`, `MultiEdit`, `Write`; Codex `apply_patch`; a bridge's edit calls) fold like any other call; the live row names one while it runs (`Editing request-card.tsx`).
- **When the turn ends**, its other work folds into `Worked for 4m 12s` as before ([0102](./0102-chat-finished-turns-fold-their-work.md)), and its edits follow the fold line in their own order, before the answer. Each shows its row and, under it, the diff's first six lines from the first change, in the expanded edit's code surface (numbers, signs, `fill-diff-*`) without the hunk header. More lines show as `Show 14 more lines`, which opens the whole diff in place. A new file shows its first six lines as additions; a failed or interrupted edit shows only its row.
- The `2 files changed` line after the answer ([0117](./0117-chat-task-board-and-status-line.md) §5) stays as the turn's sum.

### 5. Plainer empty and error states

All three sit at the bottom of the reading column, left-aligned like the stream they stand for, in one flat block (`line-hair` ring, `radius-card`) without an icon circle:

- **No conversation yet**: the agent's name in `fg` 500, then the terminal's folder and branch in mono `fg-subtle`. Under them, one row per menu the agent opens (`/ Commands and skills`, `@ Files and folders`, and `$ Skills` for Codex), each key in a mono keycap, then `Messages you send here start a conversation in this terminal.` The composer stays, as before.
- **Chat isn't available**: the title with the terminal mark, what is wrong in one line (`Claude Code 2.3.0 is newer than this Sigo supports. The terminal still works.`), and a filled `Open in terminal`.
- **Couldn't load this conversation**: the title with the warning mark in `danger`, `Reading the transcript failed. The terminal is unaffected.`, then the reason in a mono line on `fill-faint` (the error as Host daemon reported it, selectable, so it can be copied into a report). Actions: a filled `Try again` and a plain `Open in terminal`.

### 6. Claude Code's questions come from its transcript

- **When Claude Code asks with its question tool**, Chat reads the question from the tool call in the transcript, not from Inbox's summary: its header as a caption before `Waiting for reply`, the question as the title, and one row per option with its label and, under it, its description in `fg-subtle`. Keys `1`–`n` answer through Quick reply as for any request ([ADR-0007](../../adr/0007-agent-status-inbox.md)); the last row, `Other reply…`, opens the terminal, where Claude Code takes typed text.
- **Several questions in one call, or a multiple choice**, keep the terminal hint (0057): Chat cannot follow Claude Code's tabs and checkboxes from keys alone.
- **Where Web still shows the terminal's last lines** (other requests, until SIGO-319), they wrap to the card's width, show at most the last eight non-blank lines, and fade at the top; the excerpt never scrolls sideways.

### 7. A sent message shows at once

- **Every message shows at the end of the stream the moment it is sent.** While the agent works it is queued, as before (0117 §4). Otherwise it is a plain user bubble straight away, and the live row (§3) starts under it with `Working` and the time since it was sent.
- **When the agent's transcript records it**, the transcript's message takes its place without moving or animating. A message that did not go out leaves the stream and goes back to the composer, as a failed send does now.
- **In a new conversation**, the `No conversation yet` block gives way to the stream as the message is sent: the bubble and the live row, with nothing fading or rising in.
- **A command is not a message.** A `/name` command or `!` shell input shows only once the agent records it, as a command row ([0089](./0089-chat-message-blocks.md)). Some never land in the transcript: `/clear` starts a new conversation, and its divider is all that shows. A message that starts with a path, such as `/Users/…`, is still a message.

### 8. Stop before the answer hands the message back

- **Stopped before the agent answered**, the message leaves the stream and goes back into the composer, ahead of anything typed since, on its own line, as the agent puts it back into its own input.
- **What Chat sends is what the composer holds.** Before it types a message, Sigo empties the agent's own input, so nothing left there (a message the agent put back, or text typed in the terminal view) goes out with it.
- **Stopped after the answer began**, nothing changes: the message stays and the stopped turn shows ([0108](./0108-chat-stop.md)).
- **A message the agent took back is not shown.** Where the transcript goes on from an earlier point (Claude Code's stop before the answer, or its own rewind), Chat shows only the branch the agent went on with.

## Rationale

- People who use Claude Code or Codex already know their inputs. Matching one line, the settings underneath, and each agent's own menu keys means nothing new to learn and nothing missing when they switch to Chat.
- Usage is something you glance at, not read. A ring says "how close" in one shape; the card has the numbers when you want them.
- The Claude app's stream is the model: the text in full, the process folded, one moving line where the work is. You see the newest thing the agent does without a growing pile of finished steps.
- Edits are the turn's result, not a step towards it. Showing them when the turn ends, next to the answer, puts the review where the work is judged; during the turn they would be the pile again.
- The question tool's record has everything the card needs, in the agent's own words, before the answer. Reading it is the same transcript read as the rest of Chat, and it replaces terminal text that was never meant to be read in a card.
- An empty or failed Chat is still a place to act. Saying what is wrong, with the reason and the one useful action, beats a decorative icon.
- A message should be on screen when you send it, as in the Claude app and in the agent's own terminal. Waiting for the transcript is a detail of how Chat reads, not something to make the user sit through.
- Handing the message back after an early Stop is what Claude Code does in its own input. Doing the same keeps Chat and the terminal in step, and the user can edit the message or drop it instead of sending it again by accident.

## Superseded old decisions

- [0097](./0097-chat-composer-card-corners.md) and [0116](./0116-chat-quiet-by-default.md): the two-row composer becomes one row; the settings row under it replaces "no caption under it".
- [0114](./0114-chat-agent-settings-and-text-size.md) "Placement": the selectors move from the toolbar to the settings row.
- [0117](./0117-chat-task-board-and-status-line.md) §2: the working line above the composer becomes the live row at the end of the stream.
- [0101](./0101-chat-tool-calls-fold-into-groups.md): while the agent works, a finished run folds into one line even for a single call, and the run in flight shows only its current call.
- [0102](./0102-chat-finished-turns-fold-their-work.md): a finished turn's edits stay outside its fold, with their diff.
- [0057](./0057-mobile-inbox-cards-match-desktop.md) and [0117](./0117-chat-task-board-and-status-line.md) §3: Claude Code's question tool gives readable options.
- [0091](./0091-chat-view-states.md): the empty, unavailable and error states.
- [0117](./0117-chat-task-board-and-status-line.md) §4: a message sent while the agent is idle also shows at once, as a plain bubble.
- [0108](./0108-chat-stop.md): Stop before the answer hands the message back to the composer.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
