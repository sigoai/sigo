---
id: 0259
title: "What is said about a Task is on the Task, and its result is told where it was asked for"
group: Bots (decided 2026-12-31)
date: 2026-12-31
---

# 0259 What is said about a Task is on the Task, and its result is told where it was asked for

> 2026-12-31, for [ADR-0116](../../adr/0116-work-on-a-task-is-answered-on-the-task.md). The owner asked for it after a conversation in which thirteen judgements of a Bot hid the one answer they had asked for.

## Decision

- **The conversation has the question and its answer.** A Task leaves one row while it goes on, what it asks at the bottom, and then what its result says, as a message of the Bot with the name of the Task under it. The name opens the page of the Task. The Review of the result stands below as before.
- **It is told where the owner asked:** in the Main conversation or in the Side conversation in which the Task was made.
- **What a Bot answered its agents is on the page of the Task,** under `Iris answered 3 requests`: the last answer with its reason, the earlier ones behind a button, and `Correct…` while the agent works. The conversation has no line about it.
- **The page of a Task has a message field,** above `What happened`, because the newest stands first and the answer comes right below it. Its words are `Message Iris about this Task`. What is written there and what the Bot says about the Task stand in the same line of time. `Tell Iris what to do…` is there only for a Task without a conversation.
- **A Task conversation is not counted as unread.** What needs the owner is counted by the Task, and a result is a message where they asked.

## Amends

- [0208](./0208-one-review-card-and-the-failed-question.md): `Iris answered: Yes` was a line in the conversation. On a card away from the conversation, what the Bot says about the result takes the place of what the agent says.
- [0225](./0225-a-calm-bot-chat-and-two-pages.md): the page of a Task was read only.

## Boards

- `DeskBotMaterials`, state `task`. The phone has the same page and the same words.
