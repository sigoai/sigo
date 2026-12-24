---
id: 0191
title: "On Web a request never takes the keyboard: it shows, is announced, and waits for the user to move to it"
group: Chat view (decided 2026-12-24)
date: 2026-12-24
---

# 0191 On Web a request never takes the keyboard: it shows, is announced, and waits for the user to move to it

> 2026-12-24, accepted for SIGO-1282 after an audit of Web Chat. It changes the keyboard rule of [0117](./0117-chat-task-board-and-status-line.md) section 3 for Web only. Corrected the same day (SIGO-1281): the first version still moved the focus when the message field was empty, against [0174](./0174-options-are-equal-and-answered-where-they-are-read.md).

## Background

[0117](./0117-chat-task-board-and-status-line.md) lets a request take the keyboard when it arrives while the focus is in the same thread. On Web that includes the message field. A person in the middle of a sentence lost the field, and the next `1`, `2` or `Enter` answered the agent: a permission could be given by a key meant for the message.

## Decision

- A request that arrives moves no focus, in Chat and in the Inbox of the first page, whatever the message field holds.
- It only shows. The text and the caret stay as they are.
- It is announced to screen readers: `Waiting for reply: <question>`, on the first page with the name of the agent.
- No key answers it until the user has moved to the options, with `Shift+Tab` from the message field or a click. There a digit picks the option with that key, and `Enter` picks one only after the arrow keys moved to it ([0174](./0174-options-are-equal-and-answered-where-they-are-read.md)).

## Rationale

P4 decides: a key press that answers an agent can approve something that cannot be undone, so it must be meant for that. P1 agrees: the person keeps the text and the place. The cost is one extra step to answer from the keyboard. P3: without an exception there is nothing to detect.

## Rejected alternatives

- **Take the focus only when nobody is writing.** That was the first version: text in the field, an input method, or a key within 1.5 seconds. A person who thinks for two seconds before typing still answers by accident.
- **Take the focus and ignore keys for a moment.** The letters typed in that moment are lost, and slow typists still answer by accident.

## Superseded old decisions

- [0117](./0117-chat-task-board-and-status-line.md) section 3, on Web: the first option takes the focus whenever it is in the same thread.

## Corresponding check rules

`apps/web/src/ui/chat-thread-writing.test.tsx` checks an empty field, one with text and one that is composing, the announcement, and the way to the options. `request-card.test.tsx` checks the keys.
