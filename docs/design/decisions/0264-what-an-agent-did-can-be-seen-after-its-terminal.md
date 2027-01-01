---
id: 0264
title: What an agent did on a Task can be seen after its terminal is gone
group: Bots (decided 2026-12-31)
date: 2026-12-31
---

# 0264 What an agent did on a Task can be seen after its terminal is gone

> 2026-12-31, asked for by the owner: look at what Claude Code did on a finished Task for a moment, close it, and leave nothing running.

## Background

`Open terminal` stood in the newest line of `What happened` and gave way to other buttons. It was also hidden, without a word, while the page did not find the terminal in the list of the computer. Once a Task was accepted, Sigo closed the terminal, and what the agent had done could not be seen anywhere.

## Decision

- **One place for the way to the work:** below the title and the description of the Task. While Sigo has the terminal it is `Open terminal`, afterwards `See what it did`. The two names say before the press whether something can be typed.
- **`See what it did` opens a Peek** over the page of the Bot. It has the rows of the Chat view and no message field. `Esc` or the close button leads back to the Task.
- **Nothing starts.** The computer reads what the agent wrote down. No agent and no terminal runs for it, and closing it leaves nothing behind.
- **Sigo keeps no copy.** When the agent has removed its record, the Peek says so. A Bot that moves to another computer leaves the record behind.
- **It shows the last Attempt** whose conversation Sigo saw.
- **The Runtime says whether there is a terminal,** because it alone starts and stops it. The list of terminals on the page decides nothing.

## Rationale

A terminal that stays open for every finished Task costs memory and could still be typed into. Its last screen has only the farewell of the agent. The record has all commands with their output, and shows in the same way as a conversation.

## Not done yet

- Mobile has no `See what it did`.
- An earlier Attempt in another terminal has no way to its record.

## Amends

- [0225](./0225-a-calm-bot-chat-and-two-pages.md): the place of `Open terminal`.
- [0083](./0083-terminal-peek.md): one more thing that a Peek shows.

## Boards

- `TaskWorkPeek`, and `DeskBotMaterials` with the states `task` and `taskDone`.
