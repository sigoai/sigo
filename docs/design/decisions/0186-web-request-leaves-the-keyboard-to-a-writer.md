---
id: 0186
title: "On Web a request leaves the keyboard to someone who is writing: it shows, is announced, and waits for the user to move to it"
group: Chat view (decided 2026-12-24)
date: 2026-12-24
---

# 0186 On Web a request leaves the keyboard to someone who is writing: it shows, is announced, and waits for the user to move to it

> 2026-12-24, accepted for SIGO-1282 after an audit of Web Chat. It changes the keyboard rule of [0117](./0117-chat-task-board-and-status-line.md) section 3 for Web only.

## Background

[0117](./0117-chat-task-board-and-status-line.md) lets a request take the keyboard when it arrives while the focus is in the same thread. On Web that includes the message field. A person in the middle of a sentence lost the field, and the next `1`, `2` or `Enter` answered the agent: a permission could be given by a key meant for the message.

## Decision

- A request does not take the keyboard while the message field **has text**, **is composing** with an input method, or **was typed in within the last 1.5 seconds**.
- It then only shows above the field. The text and the caret stay as they are.
- Every request is announced to screen readers as `Waiting for reply: <question>`, whether it takes the keyboard or not.
- The user moves to the options deliberately, with `Shift+Tab` or a click.
- An empty field that nobody types in behaves as before.

## Rationale

P4 decides: a key press that answers an agent can approve something that cannot be undone, so it must be meant for that. P1 agrees: the person keeps the text and the place. The cost is one extra step to answer from the keyboard while a draft is open.

## Rejected alternatives

- **Take the focus and ignore keys for a moment.** The letters typed in that moment are lost, and slow typists still answer by accident.
- **Only check for text.** An input method holds text that the field does not have yet, and a field is empty between two sentences.

## Superseded old decisions

- [0117](./0117-chat-task-board-and-status-line.md) section 3, on Web: the first option takes the focus whenever it is in the same thread.

## Corresponding check rules

`apps/web/src/ui/chat-thread-writing.test.tsx` checks the three cases, the announcement, and the empty field.
