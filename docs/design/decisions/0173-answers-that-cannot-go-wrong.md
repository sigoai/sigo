---
id: 0173
title: "Answers that cannot go wrong: one key press answers one card, a guardrail looks the same everywhere, an answer from Home can be taken back, and an option shows all its words"
group: Main window (decided 2026-12-23)
date: 2026-12-23
---

# 0173 Answers that cannot go wrong: one key press answers one card, a guardrail looks the same everywhere, an answer from Home can be taken back, and an option shows all its words

> Partly superseded by [0179](./0179-tabs-on-top-places-and-agents.md) (2026-12-23): the desktop has no Home. Taking an answer back for five seconds holds on the phone's Home, and for what people ask on Workspaces and Explainers.

> 2026-12-23, from a review of all boards. The owner asked for the five problems that could make a person give a wrong answer or approve by mistake to be fixed first.

> Amended by [0174](./0174-options-are-equal-and-answered-where-they-are-read.md) (2026-12-23): the phone's Inbox takes answers too, with the same hold.

## Background

[0169](./0169-one-main-line-and-home.md) made answering fast: one card, one key. The review found five places where fast could become wrong:

- Home drew a write to the production database as an ordinary question. Its command was not shown and the key `1` approved it, although [0050](./0050-bot-chat-and-cards.md) asks for an explicit approval.
- An answered card leaves and the next one takes its place, with its first button under the same key. A second press of `1` would answer a question nobody has read.
- Two cards in one Bot chat both showed `⌘⏎`.
- Nine iOS boards kept colors from before [0008](./0008-agent-status-colors.md) was revised. On eight of them, needs you had the color that now means in progress.
- Options on iPhone were cut after one line.

## Decision

### A guardrail looks the same everywhere

- On Home, a guardrail shows what it shows in the Bot chat: the word `Guardrail`, the rule, the action word for word, and what is known about it. The action wraps and is never cut.
- Its buttons are `Approve` and `Decline with note…`. **It has no number keys.** `Approve` is a click, or `⌘⏎`.
- When Sigo cannot show the action, the card has only `Open`.

### `⌘⏎` belongs to one card

- `⌘⏎` answers the card that has the keyboard focus. That card has the focus ring, and only that card shows `⌘⏎`.
- While a message field has the focus, `⌘⏎` never answers a card.
- `⇧⌘J`, and `Open` on Home, put the focus on the card that waits.

### One key press answers one card

- Keys do nothing on a card until it has been in front for 600ms. This holds for `1` to `3` and for `⌘⏎`, on Home and in the row above the message field of a chat.
- A key that is held down counts once. Clicks are not delayed.

### An answer from Home can be taken back

- An answer given on Home leaves five seconds later. Until then a notice at the bottom says `Answered “Mark as unverified”`, whose it was, and `Undo`. `⌘Z` does the same while the message field does not have the focus. Undo puts the card back in front.
- The next card comes up at once and the count drops at once, so nobody waits.
- One answer is held at a time. Giving the next answer, leaving Home, closing the window, quitting or sleep sends the held one right away. It is never lost.
- If the agent was answered on another device in the meantime, the held answer is dropped and the card says so ([0092](./0092-request-card-answered-elsewhere.md)). If it cannot be sent, the card comes back with `Not sent`.
- An answer given in the chat or the terminal itself is sent at once, as before: there the person sees the agent react.

### An option shows all its words

- An option wraps onto as many lines as it needs, on every platform. Its key stays on the first line. No option is cut with an ellipsis.

### Status colors on iOS come from the tokens

- Needs you is `status-attention` (red) and in progress is `status-active` (amber) on every iOS board, the lock screen included. Boards do not define `status-*` themselves.
- Commits behind the remote are not a status. They are `fg-muted`.

## Rationale

P1 decides: a wrong answer costs more than the time it saves, and it may not be possible to undo in the agent. The hold trades five seconds of the agent's time for that, never the person's. 600ms is shorter than reading a question and longer than a double press.

## Rejected alternatives

- **Only `Review` on a guardrail on Home.** Safe, but one more page for each approval, and the facts fit on the card.
- **A confirmation dialog.** People learn to dismiss it, and it slows down every answer.
- **The newest card owns `⌘⏎`.** A person who presses it to send a message would approve an action.

## Not covered

- iOS and Android have no hold. Their Inbox and one-by-one pages follow the main line in a later pass.

## Superseded old decisions

- [0169](./0169-one-main-line-and-home.md): number keys on every card with short options. A guardrail has none.
- [0050](./0050-bot-chat-and-cards.md): `⌘⏎` on every open guardrail, and its amber outline. Only the focused card has the keys.

## Corresponding check rules

- `docs/design/token-redefinitions.baseline.json` may only shrink, so `status-*` cannot come back to the iOS boards.
- Render `DeskHome` (`guardrail`, `answered`), `DeskBotChat`, `BotDecisionCard` and `RequestCard` in light and dark: number keys on no guardrail, `⌘⏎` on one card at most, and no ellipsis in an option.
