---
id: 0279
title: "The phone answers at once: messages fly to their place, and everything that waits is in the one card"
group: Mobile (decided 2027-01-02)
date: 2027-01-02
---

# 0279 The phone answers at once: messages fly to their place, and everything that waits is in the one card

> 2027-01-02. The owner wants the phone to feel as light as the best chat apps, first in how it moves and above all in the chat of a Bot. They tried the old and the new behavior side by side on a page that can be pressed, and approved the new one. Phone only: Desktop and Web stay as they are.

## Background

- **A sent message appeared after a pause.** The field was emptied, and the message came when the computer had it. In between there was nothing to see.
- **What the Bot did was said twice and far apart.** Its mark moved in the bar at the top, and the words stood at the end of the text.
- **Everything appeared and disappeared in one frame:** replies, cards, and rows of the list that changed their group. The eye had to look for what was new.
- **A result was a tall card in the text.** Its buttons were often below the screen, one under the other, while every other question waited in the card at the bottom.

## Decision

### In the chat of a Bot

- **A message flies from the field to its place** the moment `Send` is pressed. What becomes of it is said there, under it ([0277](./0277-every-message-to-a-bot-has-an-outcome.md)). One that has to wait lands outlined. Words that answer a question fly too; only they go back into the field when they did not arrive.
- **What the Bot does now stands under the newest message,** beside its mark, and here the mark moves. The mark in the bar stands still, with `Working` under the name. This changes [0269](./0269-bots-that-work-move-on-one-beat.md) for the chat of a Bot on the phone.
- **The line is there from when the Bot begins,** so the `Seen` of [0249](./0249-chat-on-the-phone-has-room-and-a-bot-talks-in-bubbles.md) goes away. The `Seen` of [0277](./0277-every-message-to-a-bot-has-an-outcome.md), under a message that was sent while the Bot works, stays. It leaves when the reply is being written, and the reply grows out of its place.
- **What is above slides up** when something is added or a reply gets another line.
- **A question and its answer are two messages** afterwards: the question in the words of the Bot, the answer as a message of the owner. The pressed option flies to that place. A press on the question shows the rest of it again. Where it was answered stands under the answer, when that was not here. A guardrail, a setting, a failure and a question of an agent stay one line, because their answer is not something that one says.
- **A failed answer brings the card back** with `Not sent` (rule A14). Nothing is sent again by itself.

### A result

- **An open Review stands in the card at the bottom,** above the message field, as everything that waits for the owner does. So do the changes that are left after `Accept`.
- **What is read scrolls inside the card; `Accept` and `Request changes…` stand side by side and stay.** `Accept` alone is filled.
- **What is not met or not verified is whole, as before.** What is met is one line, `2 checked`, and so are the changed files. A press opens them.
- **Words in the field ask for changes.** The field says `Or say what to change`. While the computer is away they are a message, which needs no computer ([0277](./0277-every-message-to-a-bot-has-an-outcome.md)).
- **`Accept` shows a tick for 0.6 seconds** once the computer has it. Then the card folds into the field and leaves one line in the text.
- **A question comes before a result** when both wait, because work stands still until it is answered. Whether an old message is still wanted is such a question too.

### Everywhere on the phone

- **The card opens upward from the field and folds back into it.** The field does not move. The light over the card comes on from its middle.
- **On Terminals a row slides to its new group** and the others make room.
- **What is pressed gets a little smaller and dimmer** until the finger leaves it.
- **The phone taps softly four times and no more:** something was sent, an answer was taken, something waits for the person while they look, a result was accepted.
- **Motion never holds anything up.** Every movement starts at once, takes 0.15 to 0.36 seconds, does not swing back, and can be interrupted by the next press.
- **With `Reduce Motion` things change place without moving.** They fade, and the mark and the light stand still.

## Rationale

P1 decides: a person who sends, answers or accepts sees at once that it happened and where it went. The movement explains the change, so no words have to. One place for everything that waits is easier to learn than two, and there the answers are always in reach of the thumb.

## Rejected alternatives

- **Show the message with a clock until it is sent.** The mark would say what the movement already says, and a message that has to wait says so in words.
- **Keep the moving mark in the bar too.** Two moving things on a page where one is read.
- **Keep the Review in the text and repeat its buttons at the bottom.** The same two buttons would be on the screen twice.
- **Springs that swing.** [ADR-0010](../../adr/0010-motion-system.md) has none, and in a list that is read they make the text restless.
- **A tap for every button.** It stops meaning anything.

## Supersedes

- [0249](./0249-chat-on-the-phone-has-room-and-a-bot-talks-in-bubbles.md): `Seen`.
- [0269](./0269-bots-that-work-move-on-one-beat.md): the moving mark in the bar, for the chat of a Bot on the phone.
- [0225](./0225-a-calm-bot-chat-and-two-pages.md) and [0208](./0208-one-review-card-and-the-failed-question.md), on the phone: the Review as a card in the text, and a settled question as one line.

## Checks

- Boards: `IOSBotChat` (`thinking`, `working`, `question`, `replied`, `review`, `reviewLong`, `reviewAccepted`), `ReviewCard` and `BotDecisionCard` on the phone.
- Rules: [T4, T7, T19, T27 and T29](../rules/phone.md), [A11 and A20](../rules/answering.md).
