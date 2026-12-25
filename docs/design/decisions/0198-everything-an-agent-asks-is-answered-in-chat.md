---
id: 0198
title: "Everything an agent asks is answered in its chat: more kinds of questions, the agent's own screen, and settings and limits on every device"
group: Chat (decided 2026-12-25)
date: 2026-12-25
---

# 0198 Everything an agent asks is answered in its chat: more kinds of questions, the agent's own screen, and settings and limits on every device

> 2026-12-25, decided by the owner on the third round of boards. Drawn for [ADR-0102](../../adr/0102-one-chat-state-computed-by-the-host.md) before any code. The owner agreed with it in general on 2026-12-25; how it looks is in [0199](./0199-one-card-at-the-bottom-of-a-chat.md). The owner had asked that everything can be finished in Chat, that the model and the thinking level can be changed there, and that the limits are right.

## Background

- **Chat sent people to the terminal** when it could not read what an agent asked, and in five more places after something failed.
- **The request card had one shape**: choose one of a few options.
- **Model and effort were on Desktop only**, and Claude Code's menu said that new conversations use the choice too.
- **The limits had a ring in the app and words on the board.** The board was redrawn without the ring that [0119](./0119-chat-composer-row-menus-live-row-and-edit-diffs.md) asks for.

## Decision

- **The request card takes four more kinds**: several answers to one question, several questions, a long list, and a permission with its command word for word. Several answers leave together, with Send. Several questions come one by one; the count above the question goes back to the one before, and the last answer sends them all. A long list scrolls inside the card and cuts the last row, so it shows that there is more.
- **An answer in the person's own words is typed in the message field, on every device.** `Other reply…` is no option any more in a chat.
- **Anything else is the panel**: the agent's own screen, live, above the message field. The agent's line of key hints becomes buttons with its own words, all alike. The message field says `Type into this screen`; a password is shown as dots and never kept.
- **On the phone the panel's lines keep their columns and move sideways together.** They do not wrap and do not shrink, and the terminal keeps its size for everybody else.
- **A conversation Sigo cannot read shows the agent's screen in place of the messages**, with one sentence that says why. When `Stop` does not end the turn, the panel opens with the agent's keys.
- **A message, an answer or a setting that did not arrive says so where it was made**: in the field, on the card, in the settings row. No card sends anyone to the terminal for it. Text that was left in the terminal is shown, to replace or to edit.
- **A model or an effort chosen in Chat is only for this conversation**, for every agent, and the menu says so. The phone has both in a sheet behind `Model and limits` in its menu; [0114](./0114-chat-agent-settings-and-text-size.md) had left them out.
- **The limits are the ring again, with its number beside it, and words from 80% on.** A window that was reset has no number until the agent reports. Used up is red, unless the account goes on with paid credits. The card says when the agent reported. The phone shows the same rows in that sheet.

## Rationale

A person who chose Chat chose not to read a terminal. One dead end is enough to make them stay in the terminal for good. The panel closes every dead end at once, also for menus that agents add later, because it does not have to understand them. What Sigo does understand stays a card, because a card can be answered on a lock screen and a screen cannot.

## Not chosen

- **Lines that wrap on the phone**: a table that wraps cannot be read.
- **The terminal at the width of the phone**: it would change for everybody who looks at it.
- **The key hints of a terminal as a fixed bar** (`esc`, `ctrl`, `tab`): the panel knows which keys count and what they do.
