---
id: 0219
title: "Outside conversations are read in Bot home, and what comes from them says so"
group: Bots (decided 2026-12-27)
date: 2026-12-27
---

# 0219 Outside conversations are read in Bot home, and what comes from them says so

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): Outside conversations are a row of `Knowledge` in `Settings`, not of Materials; a proposed Task stands in the one card at the bottom.

> 2026-12-27, for SIGO-1335, under [ADR-0105](../../adr/0105-outside-conversations.md) and [ADR-0109](../../adr/0109-chat-apps.md). Decided by the agent on delegation; the owner has not looked at the boards yet. Code follows in SIGO-1340 and SIGO-1341.

## Background

A Bot gets one **Outside conversation** for each thread of a chat app in which people talk to it. The owner does not talk there from Sigo, but must be able to read along, stop the Bot, and see that a decision or a message did not begin in Sigo. The boards had no place for any of this.

## Decision

### The list

- **It is a section of `Materials` in Bot home**, under `Results`: the two that were active last, then `Show all 6`, which opens the whole list over the tab. On the phone it is `Outside conversations` in the `⋯` menu, and opens as a sheet like `Tasks`.
- **A row is the title, the source under it, and one thing at the right**: the amber dots while the Bot answers there, else when it was last active. The last active one is first. One that has ended says `Ended` before its source.
- **A row is never bold, never red and never counted.** Nothing there waits for the owner.
- **Empty**, it is one line: `What people ask Iris in a chat app shows up here.`
- **Computer offline**: the list says so once. Its rows are gray like everything offline and have no amber dots, but they still open, and show the last messages this device has.

### One conversation

- **On Desktop and Web it opens inside Bot home**, not in the place of the Bot conversation. That stays where it is, with its message field and what was typed. On the phone it is a page of its own.
- **Every message stands at the left, under the name of who said it**, the owner's too. In the Bot conversation the right side means "me"; here nobody is, so the two never look alike. Bots knows only the name that came with a message, so the owner is shown by that name and not as "You".
- **What the Bot read for an answer is a line above it**, `Read 2 Tasks and GitHub`. In a group that is what was disclosed.
- **There is no message field, not even a disabled one.** In its place stands where to write, `To say something, write in #eng (Telegram).`, and one button.
- **One button at a time**: `Stop` while the Bot answers, else `Start fresh…`. Starting fresh forgets for good, so it asks once (rule D10), with the waiting states and the neutral button of [0205](./0205-start-fresh-with-a-bot.md): the messages stay, so it is not `danger`. A second press on the place of `Stop` only opens that question.
- **A line marks where the Bot's memory begins**, after a fresh start and after 30 days without a message. The messages above it stay.
- **Ended and Computer offline** say what they mean in that place, and have no button. Nothing is kept to be sent later (rule A23).

### Where something came from

- **A decision about work from an Outside conversation has a line under its title**: `Asked by Mei in #eng (Telegram)`. It is on a proposed Task, a Question, a Guardrail, what an agent asks, and a Review, in every place where the card is shown. It wraps and is never cut, and a press opens the conversation. Two groups that ask for the same Task are two cards, and this line tells them apart. The settled line of a proposed Task keeps the source for the same reason.
- **A proposed Task** has the header `Proposed Task`, the drafted title, this line, the description, `It is done when` with the checklist, and `Start` and `Don't start`. `Start` is filled: it is an action of Sigo, like the steps of a failure. Because other people's words led to it, it follows the rules of a Guardrail for the whole text: a cut is marked and `Start` waits for `Show full text`, and a bare Return never starts it.
- **A message of the owner from a chat app has `via Telegram` under it**, on every such message and always visible. A message from Sigo has nothing (rule W3).
- **The label of a source, such as `#eng (Telegram)`, is one text.** Clients show it as it is, everywhere the same, and never take it apart. Names, titles and labels are other people's text: plain, isolated for their writing direction, and never markup.

## Rationale

P1: the owner reads along without leaving the conversation they are in, and cannot type into the wrong one. P2: the transcript has no "me" and no message field because the owner has no such command there; the label stays one text because Bots does not know chat apps. P3: one section and one component, no new tab and no new kind of page. P4: what outsiders caused is said where the owner decides, in full.

## Rejected alternatives

- **A fourth tab in Bot home.** At its smallest width, 272px, four names do not fit, and most Bots have no chat app.
- **A section in `Tasks`.** That page is what the Bot works on and what needs the owner; these conversations are neither.
- **The transcript in the place of the Bot conversation.** It has more room, but looks like the place to answer, and hides a card that waits.
- **Rows in the sidebar under the Bot.** The sidebar says what needs the owner, and this never does.
- **`via Telegram` only on hover, or once for several messages.** Its purpose is that the owner notices a message they did not write.
- **The origin in the header line of the card.** That line is cut to one row, and this one must never be.

## Not covered

- Settings for chat apps, pairing and allowed groups (SIGO-1334).
- The words of the lines that Sigo writes into the thread (SIGO-1340). `asked` shows an example.
- What happens to a proposed Task that still waits when its conversation ends (SIGO-1340).
- Tablet: the list and the page follow the phone, in the card beside the sidebar.

## Superseded old decisions

- [0049](./0049-bot-model.md): "a Bot has only one session", for what other people say to it.

## Corresponding check rules

- Rules [A25 and A26](../rules/answering.md), checked by eye.
- Boards: [OutsideConversation](../OutsideConversation.dc.html), [IOSOutsideConversation](../IOSOutsideConversation.dc.html), [DeskBotMaterials](../DeskBotMaterials.dc.html), [DeskBotChat](../DeskBotChat.dc.html), [IOSBotChat](../IOSBotChat.dc.html), [BotDecisionCard](../BotDecisionCard.dc.html), [ReviewCard](../ReviewCard.dc.html).
