---
id: 0264
title: A long request scrolls inside its card
group: Answers (decided 2026-12-31)
date: 2026-12-31
---

# 0264 A long request scrolls inside its card

> 2026-12-31, asked for by the owner: a long command filled the conversation, could not be scrolled, and `Approve` and `Decline` were below the window. It changes rule A8 and [0206](./0206-approve-waits-for-the-whole-text.md).

## Background

`Show full text` made the card as high as its text. The card at the bottom of the conversation of a Bot had no greatest height, so its buttons and the message field left the window. On the phone the text had a box of 260pt, and `Approve` worked after `Show full text` although the end was never on the screen.

## Decision

- **The card at the bottom takes at most 85% of the conversation**, as in the session Chat. The message field always stays on the screen.
- **Three parts**: the title stays, the text scrolls, and the buttons stay. The reason, the command and the changed files scroll as one text; on the phone the command and the files do. From `Needs you` the card is the same.
- **The text is whole from the start.** `Show full text` is gone from these cards.
- **`Approve`, `Start` and their key wait until the end of the text was on the screen.** A text that fits needs nothing. It stays read when the person scrolls back; a new version of the card has to be read again. `Decline` never waits.
- **`38 more lines` with an arrow says what is left and goes to the end.** On the desk it is at the left of the buttons, on the phone under the text. On the desk an edge of the text also fades while there is more past it.

## Rationale

- P1: the answer is always in reach, and a long command takes one press less.
- P4: "the end was on the screen" is closer to "it was read" than a press on a button.

## Rejected alternatives

- **A greatest height for the whole card, with the buttons in what scrolls.** The answer would still be far from the question.
- **A box for the command inside a card that scrolls.** Two scrollbars, one in the other.

## Superseded old decisions

- [0206](./0206-approve-waits-for-the-whole-text.md) rejected a box that scrolls, because text below its edge looks like text that is not there. The fade, the number of lines and the wait for the end answer that. Its cut stays for the job of a proposed Bot and the tools of a connector.

## Corresponding check rules

- `useTextReading` in `@sigo/bots/headless` decides it for Web, Desktop and the phone.
- `tooling/tests/bot-agent-requests.spec.ts`: the buttons and the message field are in the window with a command that is longer than it.
