---
id: 0199
title: "One card at the bottom of a chat holds what is asked and the message field, and what runs now is words with a light, not the logo"
group: Chat (decided 2026-12-25)
date: 2026-12-25
---

# 0199 One card at the bottom of a chat holds what is asked and the message field, and what runs now is words with a light, not the logo

> Amended by [0251](./0251-the-plan-is-a-checklist-of-circles.md) (2026-12-30): the plan and the work in the background have marks, and the count of the plan stands at the end of its line.

> 2026-12-25, decided by the owner on the third round of boards. The owner agreed with what [0198](./0198-everything-an-agent-asks-is-answered-in-chat.md) does and asked for a clearer, plainer and finer look. The owner does not like the Sigo mark as the sign for thinking.

## Background

- **The bottom of a chat was a pile.** The question stood in the text without a frame, its buttons, the panel, the steps and the message field each had their own box or none, and they started at four different left edges.
- **The same options had three looks**: buttons in a row, rows with a gray number tile, and gray blocks on the phone.
- **What runs now had a picture**: the Sigo mark in the app ([0117](./0117-chat-task-board-and-status-line.md)), a gray spinner on the boards. A logo is not a state, and at 16px its dots are noise.
- **The ring of the limits looked like something that loads.**

## Decision

- **One card.** What needs the person now, and the field that answers it, are one card with a hairline between them: the question, the panel, the steps of the turn, or a message about the computer. Nothing else at the bottom has a frame. The agent's settings stay in the row under it.
- **Two edges, not four.** The card ends where the text of the conversation ends. In it, the question, the command, the panel and the settings under it start 18px from its edge. Everything one can choose or write starts on a second line, and what stands before it is one column: the numbers, the boxes to tick, the `+` of the message field.
- **One look for options, everywhere**: rows, as wide as the card, that light up under the pointer. The number key stands right before the words, small and gray. On the phone there are no numbers, and a hairline shows where one row ends. No gray tiles and no buttons in a row.
- **What belongs together stands together.** A number, a time, a count or an arrow is right beside its words, never at the far end of the row: the options, the steps of a turn, the agents in the background, the changed files, and the arrow keys of the panel.
- **As few steps as possible.** One tap, or one key, answers a question. Several questions come one after the other, and the last answer sends them all; before that, the count above the question goes back. Only what is ticked needs Send, which is in the message field and says how many: `Send 2`. Boxes stand where the numbers stood; the number keys still tick them.
- **What runs now is words.** The step, with a light that goes through it from left to right once in two seconds, then the time. No mark, no spinner, and never the logo. With reduced motion the words stand still. This holds for the last line of a chat, a tool call, an agent in the background and a Bot. Lists of agents keep their amber dots ([0179](./0179-tabs-on-top-places-and-agents.md)), where there is no sentence to light.
- **The steps of a turn** have a tick, a full dot or an empty dot.
- **The arrows of the panel are one control**, after the agent's words.
- **The number stands beside the ring**, so it reads as a meter. A window of the limits is one line and a bar.

## Rationale

A question and its answer belong together, so they share a frame, and the eye has one place to go. With fewer boxes, the one that is left can have a shadow and mean something. Rows carry long options and short ones alike, so nothing has to be measured to choose a look. The message field reads as the last of the choices, because it stands in the same two columns.

The desktop app already draws the question inside the box of the message field, so this is closer to the code than the boards were.

## Not chosen

- **The key at the right end, as in a menu.** It was drawn first. A chat is much wider than a menu, so the number stood far away from the short words it belongs to; the owner found it strange.
- **All answers once more before they leave.** One question needs no confirmation, so two do not either.
- **The settings inside the card**: [0119](./0119-chat-composer-row-menus-live-row-and-edit-diffs.md) took them out at the owner's request.
- **Another picture for thinking**, such as the agent's logo or three dots: the words already say what happens.

## What it costs

A question with two short options is about 40px taller than one row of buttons was. In a low pane the conversation gives way first, then the options scroll inside the card; the question and the field always show.

## Replaces

- [0117](./0117-chat-task-board-and-status-line.md): the Sigo mark in the status line.
- [0169](./0169-one-main-line-and-home.md) and [0174](./0174-options-are-equal-and-answered-where-they-are-read.md): short options as buttons in one row in a chat on the desktop. What follows a finished turn stays a row of buttons above the card.
