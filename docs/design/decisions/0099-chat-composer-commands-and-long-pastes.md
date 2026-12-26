---
id: 0099
title: "Chat composer: `/` opens the agent's commands, long pastes collapse"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0099 Chat composer: `/` opens the agent's commands, long pastes collapse

> "`/` menu" partly superseded by [0204](./0204-chat-commands-and-skills-from-the-agent.md) (2026-12-24): the project's commands and skills come first, not the built-in commands; `⏎` puts a skill or a command that takes something into the draft and runs at once only a built-in command that takes nothing; the full-width `／` opens the menu too. The terminal mark is gone, because every command works in Chat ([ADR-0102](../../adr/0102-one-chat-state-computed-by-the-host.md)). `⇥`, `esc`, long pastes and `@` stand.

## Background

[0090](./0090-chat-composer-files-and-images.md) gave the composer `@` files and images. People who use Claude Code expect its input's other habits in Chat too: `/` at the start lists commands, and a long paste stands in the draft as one short label. Without them the composer felt unlike the agent it types into. Board [ChatComposer](../ChatComposer.dc.html).

## Decision

- **`/` menu**:
  - Opens while the draft is a single `/word` up to the caret, the only place the agent reads a command. A `/` anywhere else is plain text.
  - Uses the `@` picker's surface, rows and key hint, but spans the composer's width so descriptions fit. Each row shows `/name` in mono, then what it does in `fg-subtle`.
  - Lists the agent's built-in commands first, then the user's own commands and skills from the project and the user's home, by name. Names that start with the typed text come before names that only contain it.
  - `⏎` runs the selected command at once, as in Claude Code. `⇥` completes it so arguments can follow. `esc` closes the menu and keeps the text.
  - A command that opens a dialog in the terminal (model, settings, permissions and the like) carries a terminal mark, read out as "opens in Terminal". Running it switches the pane to Terminal, where the dialog is, because Chat cannot show it.
- **Long pastes**: a paste over 800 characters or 10 lines goes into the draft as `[Pasted text #1 +42 lines]`, numbered per message. The full text replaces the label when the message is sent. Editing the label leaves it as plain text.
- **`@`** also lists folders: `@` alone lists the agent's folder, and picking a folder lists what is inside it, as in Claude Code.

## Rationale

The composer types into Claude Code, so it should take what Claude Code takes, in the way people already know. Running on `⏎` saves a second key for the common commands (`/clear`, `/compact`). Switching to Terminal for dialogs is honest: the dialog exists only there, and leaving the user in Chat would look like nothing happened.

## Superseded old decisions

None. Extends [0090](./0090-chat-composer-files-and-images.md).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
