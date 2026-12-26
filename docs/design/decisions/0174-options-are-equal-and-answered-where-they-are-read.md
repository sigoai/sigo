---
id: 0174
title: "Options are equal, and answered where they can be read: nothing stands out, the first card of the phone's Inbox takes the answer, Home hands a delivery over to review, and nobody rewrites the agent's words"
group: Main window (decided 2026-12-23)
date: 2026-12-23
---

# 0174 Options are equal, and answered where they can be read: nothing stands out, the first card of the phone's Inbox takes the answer, Home hands a delivery over to review, and nobody rewrites the agent's words

> Amended by [0208](./0208-one-review-card-and-the-failed-question.md) (2026-12-26): a Review on the phone's Home is the whole card and takes the answer there. A guardrail still only leads to its card.

> Partly superseded by [0179](./0179-tabs-on-top-places-and-agents.md) (2026-12-23): the desktop has no Home, so the focus goes to the question of the tab that opens.

> 2026-12-23, the owner agreed to all five recommendations that came out of writing [the rules for answering](../rules/answering.md).

## Background

Putting the decisions about answering on one page showed five places where they disagreed or said nothing: whether the first option may look like advice, whether the phone's Inbox takes answers, what a delivery looks like on Home, where the focus is when Home opens, and who shortens an option.

## Decision

### No option stands out

- Options an agent or Bot offers look the same, on every platform, as buttons and as rows. The order is the agent's, not advice.
- **A filled button is for actions Sigo names itself**: `Join`, `Review`, `Approve`, `Open a pull request`.
- No option has the keyboard focus when a question arrives. The arrow keys move to one, and only then is it marked and does `⏎` pick it. A `⏎` typed a moment too late answers nothing.

### The first card of the phone's Inbox takes the answer

- The first question under Needs you, from an agent or a Bot, shows its whole question and its whole options as rows. A tap answers it. `Other reply…` opens the chat.
- The cards below show the question as before, and a tap opens them. When the first one is answered, the next one takes its place and shows its options.
- When the options cannot be read, the first card has one button, `Handle in terminal`.
- A guardrail or a delivery has one button, `Review`, which opens the full-screen card. It is never decided in the list.
- What holds on Home holds here: an answer leaves five seconds later and a notice offers `Undo`, and a card that has just come up does not take a tap for 600ms. Leaving the app sends the held answer at once.

### Home hands a delivery over to review

- A delivery on Home says what is ready, what still needs the person's eye, and how large it is. Its button is `Review`, which opens the Bot chat with the card in focus. `Accept` is only where the evidence is.

### Where the focus is on Home

- Home opened by itself, from the sidebar or with `Back to Home`: on the first card when something waits, otherwise in the message field.
- `⌘N`: always in the message field. The person came to hand something off.
- A card shows its keys only while they work. With the focus in the message field there are none.

### Nobody rewrites an option

- The chips above the phone's keyboard carry the agent's own words. They scroll sideways, and one that is longer than the screen wraps.

## Rationale

P1 decides. A filled first option is pressed because it is filled. Reply keys left the Inbox because nobody could see what they meant ([0057](./0057-mobile-inbox-cards-match-desktop.md)); since [0131](./0131-chat-request-card-one-shape-from-agent-adapters.md) the words can be read, so that reason is gone. Showing options on the first card alone keeps the list short, which was the point of [0060](./0060-mobile-inbox-density-and-terminal-input.md).

## Rejected alternatives

- **Options on every card of the Inbox.** Two cards fill the screen, and the list no longer shows what waits.
- **`Accept` on Home.** Nobody can judge a delivery from two lines.
- **Shorter chips written by Sigo.** `Wait` can mean something the agent did not say.

## Superseded old decisions

- [0169](./0169-one-main-line-and-home.md): the first short option is filled.
- [0117](./0117-chat-task-board-and-status-line.md): the first option takes the focus when a question arrives.
- [0057](./0057-mobile-inbox-cards-match-desktop.md) and [0060](./0060-mobile-inbox-density-and-terminal-input.md): no answers in the Inbox, for the first card.
- [0053](./0053-mobile-bots.md): option buttons on every question card in the Inbox, and the word `View`.
- [0173](./0173-answers-that-cannot-go-wrong.md): no hold on iOS and Android.
- [0050](./0050-bot-chat-and-cards.md): the whole delivery card on Home.

## Not covered

- The iPad sidebar still opens the terminal beside it, where the options are.

## Corresponding check rules

- `design:check` runs `answer-equal-options` and `answer-whole-option` on every state of every board.
