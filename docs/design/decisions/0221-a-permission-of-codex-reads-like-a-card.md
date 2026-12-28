---
id: 0221
title: "A permission from a terminal reads like a card: no keys of the agent, no command twice, no empty column"
group: Chat (decided 2026-12-28)
date: 2026-12-28
---

# 0221 A permission from a terminal reads like a card: no keys of the agent, no command twice, no empty column

> 2026-12-28, decided by the owner on a comparison of the real card of Codex and the board. Rule: [A5](../rules/answering.md). Board: [RequestCard](../RequestCard.dc.html), `longPermission`.
>
> Partly superseded by [0224](./0224-the-numbers-of-options-always-show-on-desktop.md) (2026-12-28): the numbers always show on Desktop, and the words no longer move.

## Background

The board had a short sample. The real card showed what Codex writes for its own screen: `(y)`, `(p)` and `(esc)` behind the options, `Environment: local` and `Reason:` before the reason, and a long command a second time inside an option. While the message field had the focus, no number showed, but its column stayed empty.

## Decision

- **The agent's own keys are left out** of the options of a permission. They do nothing in Chat.
- **`Environment: local` and the word `Reason:` are left out.** Another environment is named.
- **An option does not repeat the command of the card.** `commands that start with` and the whole command becomes `commands that start like this one`. A shorter start stays as it is, because it allows more than the command that is shown.
- **While no number shows, the words of the options start under the question** on Desktop. They move by 20px when the numbers come.

## Rejected alternatives

- **Numbers that always show.** They would promise keys that do not work (rule A6).
- **Cutting a long option after two lines.** It would hide what a `Yes` allows.
