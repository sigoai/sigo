---
id: 0169
title: "One main line: hand it off, let it run on any computer, answer when called, look at the result, next"
group: Main window (decided 2026-12-22)
date: 2026-12-22
---

# 0169 One main line: hand it off, let it run on any computer, answer when called, look at the result, next

> Partly superseded by [0179](./0179-tabs-on-top-places-and-agents.md) (2026-12-23): the desktop has no Home any more, and `⌘N` is New Space. The main line stays.

> 2026-12-22, decided by the owner. Other agent tools each have one thing they turn around: a worktree, a thread, or a terminal session. The owner asked what ours is and chose this line. The owner confirmed the boards the same day; code follows them.

> Amended by [0173](./0173-answers-that-cannot-go-wrong.md) (2026-12-23): a guardrail has no number keys, keys wait until a card has been in front for 600ms, and an answer from Home can be taken back for five seconds.

> Amended by [0174](./0174-options-are-equal-and-answered-where-they-are-read.md) (2026-12-23): no option is filled, and the focus on Home is settled.

## Background

Sigo runs agents on several computers, Bots that work alone, and a phone. It had good parts (terminals, chat, Inbox, Files, Explainers) and no order between them. The first page people saw was whatever terminal was open last, and a new terminal began with an empty prompt.

## Decision

### The line

**The thing Sigo turns around is the one that waits for you.** Every screen serves one step of this line, and leads to the next:

1. **Hand it off.** Say what you want, where it runs and who does it.
2. **It runs** on any of your computers. You need not watch.
3. **Answer when called.** One question, one short answer.
4. **Look at the result**, then keep it or ask for more.
5. **Next**, until nothing waits.

A new feature says which step it serves. If it serves none, it does not go on the main path.

### The next step has one place

Right above the message field of a chat there is one row for what comes next, always in the same place:

| The agent                        | The row                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| asks, with short options         | The question, then up to three buttons. The first is filled                                           |
| asks, with long or many options  | The question, then its options as rows, as before ([0117](./0117-chat-task-board-and-status-line.md)) |
| finished and changed files       | `Open a pull request` · `Explain it to me`                                                            |
| was just answered                | `Next: <name>`, the next thing that waits, with its red dot                                           |
| was just answered, nothing waits | `Back to Home`                                                                                        |
| works                            | Nothing                                                                                               |

- Keys `1` to `3` press these buttons while the message field is empty and not focused. `⇧⌘J` goes to the next thing from anywhere (`⌘J` stays New Scratch Terminal).
- `Open a pull request` and `Explain it to me` send those words to the agent, nothing more. Sigo adds no Git or review feature of its own.
- Short means: no descriptions, at most three options, each at most 28 characters. Other options stay rows, so nothing is cut.

### Home

Home (board `DeskHome`) is the first row of the sidebar and the page for the whole line. It opens when nothing else is open, with `⌘N`, and from `Back to Home`. New Space, which had `⌘N`, moves to `⇧⌘N`. It sits as one group in the middle of the page, so no large gap opens between its parts. From top to bottom:

1. **A title that is the state**: `3 things need you`, `1 result to look at`, or `What should we work on?`.
2. **What waits, as one stack of cards.** First what needs you, longest wait first, then results you have not opened. Agents, Bots, Workspace items and Explainer requests are in the same stack. One card shows who asks, where, since when, the question, one line of context, and its buttons. `Later` puts it at the back; `Open` goes to the agent. Once answered, the card leaves and the next one comes up.
3. **The message field to hand something off**: the text, the Space with its computer, and the agents installed there as icons. Sending without text just starts the agent. Three short suggestions under it fill the field and never send.
4. **Your computers**, one tray each, 36px under the suggestions: what runs now, with its latest line, and its Spaces. A click on a Space aims the field at it. An offline computer says so and takes no work.

When nothing waits, the stack is not drawn.

- A card has answer buttons only when Sigo can read the options; otherwise it has `Open` ([0057](./0057-mobile-inbox-cards-match-desktop.md)). Long options are rows on the card, as in the chat. An answer that could not be sent brings the card back with `Not sent`. Nothing is sent again by itself.
- A result card names its size (`2 files +38 −12`) and has the same two buttons as the chat.
- News that needs no answer (someone joined, a request was declined) is a card too, with `Got it`. It does not count, and the sidebar shows no dot for it.

### Several agents on one task

- Choose two or three agents before sending and each one does the same task in its own worktree (board `DeskTries`). They stand side by side with their steps; a finished one shows one sentence, its changes and `Keep this one`.
- Keeping one closes the others the way closing a tab does, with `Undo`. Their branches stay, so no work is lost.
- In the sidebar it is one row with the number of agents.

## Rationale

Some agent tools turn around a worktree, T3 Code around a thread, Rex around a session that never drops. People who run several agents on several computers run out of attention first, so ours turns around what waits. A fixed place for the next step means nobody has to look for it, and the stack on Home clears one card at a time instead of asking people to choose from a list.

## Rejected alternatives

Two other layouts of Home were drawn on 2026-12-22 and turned down by the owner in favor of this one with less empty space:

- **Three columns with everything on it** (what comes next, what finished, the last lines of every terminal): too heavy.
- **Text only, with the message field as the single box**: less good than the stack and the trays.

## Not covered

- iOS, iPad and Android keep their Inbox and one-by-one pages. They follow this line in a later pass.
- Starting an agent with a message, and running several agents on one task, need new work in the app and may not be possible for every agent. The boards show the goal.
- Merging, review comments and checks of a pull request.

## Superseded old decisions

- [0037](./0037-queue-mode.md): the full-screen one-by-one page, and its button, on the desktop. The stack on Home replaces them, and `⇧⌘J` now goes to the next thing. Mobile keeps it.
- [0080](./0080-no-welcome-sign-in-in-settings.md): the empty work area. With no terminals, Home is there instead; a missing core is still explained in place.
- [0116](./0116-chat-quiet-by-default.md) and [0117](./0117-chat-task-board-and-status-line.md): short options as rows inside the message field, on the desktop.

## Corresponding check rules

- Render `DeskHome`, `DeskTries` and `ChatThread` in light and dark. The next step is above the message field in every state that has one.
- Pending check: no automated check yet; relies on design review.
