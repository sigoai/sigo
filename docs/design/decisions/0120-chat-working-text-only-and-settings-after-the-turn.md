---
id: 0120
title: "While the agent works, Chat shows only its text and a live row that says what it does now, and a setting chosen shows at once and switches once the agent is idle"
group: Chat view (decided 2026-12-11)
date: 2026-12-11
---

# 0120 While the agent works, Chat shows only its text and a live row that says what it does now, and a setting chosen shows at once and switches once the agent is idle

> 2026-12-11, asked for by the owner after using the 0119 Chat on a long turn: "keep only the latest", as the Claude app does, and switch the model while the agent works, as other agent apps allow, with the switch taking effect afterwards. Later the same day: the live row should read like the Claude app's (`Thinking`, the call in flight), time the current round rather than what looked like the whole session, and drop the token count; and a switch should not feel slow.

## Background

- **Finished runs still pile up.** [0119](./0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §3 folds the run in flight behind the live row, but keeps each finished run as one quiet line between the agent's texts. An agent that writes a sentence between every few calls leaves a column of `Ran 2 commands` lines, one per sentence.
- **The selectors go dark for the whole turn.** [0114](./0114-chat-agent-settings-and-text-size.md) disables Model, Effort and Permissions while the agent works ("Available when Claude Code is idle"), so a long turn is a long wait just to pick the next message's model. Other agent apps take the choice at any time and apply it to the next message.
- **The live row read like a session clock.** It timed from when core last saw the agent start working, so a message sent mid-turn (which Claude Code takes into the running turn) did not restart it; after a few such messages it read like the session's age. With no call in flight it named the plan's task, which the task board already shows, or `Working`; and it added the turn's output tokens.
- **A switch looked slow.** Typing the command takes about 0.3s (core pastes, then presses Enter 0.2s later), then the selector waited, greyed, with the old value until the agent's record named the new one.
- **The agents do not switch mid-turn themselves.** Codex 0.177 refuses its settings commands while a task runs (`'/model' is disabled while a task is in progress`) and records a switch at once, between turns, as `thread_settings_applied`. Claude Code holds what is typed during a turn until the turn ends.

Boards: [ChatThread](../ChatThread.dc.html), [ChatAgentSettings](../ChatAgentSettings.dc.html) (`state` = `working`).

## Decision

### 1. While the agent works, the turn shows only its text and the live row

- **The stream keeps the turn's text and nothing of its process.** The user's message, the agent's messages between runs, and the live row at the end. Tool calls, groups and subagent groups of the turn in flight are not in the stream, finished or not.
- **The live row opens to them.** Its chevron shows whenever the turn has calls, and opens them under the row in the order they ran, drawn as the stream draws them: a run's group line, a lone call's row, a subagent's group. The row keeps its facts: the step in flight, the elapsed time, and `· 2 agents` while subagents run. The rows that jumped to a subagent's group in the stream go: the groups are under the row now.
- **When the turn ends**, its work folds into `Worked for 4m 12s` as before ([0102](./0102-chat-finished-turns-fold-their-work.md)), and the turn's edits keep their place after that line (0119 §4).
- **A question pauses the turn**: while the agent waits on the user there is no live row (0119 §3), and the turn shows its calls in the stream as before, so the question has its context.

### 2. The live row says what the agent does now, and times the current round

- **Its text**: the latest call in flight in the current round, as it already words a call (`Reading chat-thread.tsx`, a command's own description, a subagent's task); with none, `Thinking`, as the Claude app says. The task in progress is not repeated: the task board shows it.
- **Its time** counts from the user's last message, a message sent mid-turn included, or from when the agent started working if that is later (a message not recorded yet, an answered request). No token count; running subagents are still counted (`· 2 agents`).

### 3. A setting shows at once; one chosen while the agent works switches once it is idle

- **A choice shows in its selector at once**, idle or not, and stays until the agent's record reports anything other than the value it replaced; the selector never greys out waiting. If the agent did not take the command, the selector goes back and says why; a command it takes but never records gives way to what the agent reports after a few seconds.
- **The selectors stay live while the agent works.** A menu opens and takes a choice as usual.
- **The menu says when.** Above the setting's note it reads `Switches when Claude Code is idle` (the agent's product name). `More models in terminal` is left out meanwhile: the agent's own picker waits for the turn as well.
- **Sigo sends the agent's command as soon as the agent is idle** and not waiting on the user, one setting at a time. Choosing what the agent already runs with takes the waiting choice back; a switch made in the terminal meanwhile drops it.
- **Leaving Chat drops a waiting choice.** Sent later, it could override a switch the user made in the terminal meanwhile.

## Rationale

- The Claude app's stream is the model, taken all the way: the agent's words in full, the process out of the way until asked for, one row where the work is. A per-run line is still process; dropping it keeps a long turn readable at a glance.
- Every call stays one click away, under the row that names the work, instead of scattered between sentences.
- Picking the next model is a thought the user has while reading the turn. Holding the choice until the agent can take it matches what the agents do with their own input, and never interrupts a turn.

## Superseded old decisions

- [0119](./0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §3: a finished run no longer stays as a quiet line while the agent works; the live row opens to the turn's calls instead of only the run in flight, and its subagent rows give way to the groups themselves.
- [0114](./0114-chat-agent-settings-and-text-size.md) "Only while idle": the selectors take a choice while the agent works, applied once it is idle; and a selector no longer waits while its choice is sent.
- [0117](./0117-chat-task-board-and-status-line.md) and [0093](./0093-chat-running-strip.md): the live row names the latest call or `Thinking`, not the task in progress or `Working`, and shows no token count; its time starts at the user's last message.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
