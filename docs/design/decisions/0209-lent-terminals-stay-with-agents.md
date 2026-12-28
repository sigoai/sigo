---
id: 0209
title: A lent terminal stays where it was
group: Bots (decided 2026-12-26)
date: 2026-12-26
---

# 0209 A lent terminal stays where it was

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): the terminals a Bot proposes stand in the one card at the bottom, and a whole row lends.
>
> **Revised 2026-12-28 by [ADR-0114](../../adr/0114-attempts-are-their-own-context.md) (proposed)**: `Take back` assigns the Task to the person and the work goes on, and a terminal is listed by who supervises it now.

## Background

A person can lend a terminal that already runs an agent to a Bot ([ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md)). A Bot terminal, which the Bot started itself, is not in `Agents`: the Bot is responsible for it from the start. A Lent terminal is the person's own. The person must still find it, see who answers there now, and be able to end that, without being called for each request the Bot is about to answer.

## Decision

- **A Lent terminal stays in `Agents`**, with its own name, mark and place in the list. The face of the Bot stands before the time. Nothing is listed twice.
- **While the Bot judges, the agent is `Working`.** No `Needs you`, no red dot, no count, no card on Home and no push. The title row of the terminal says `PR acceptance is answering`. The person can still answer there, and the first answer counts (rule A13).
- **What the Bot does not answer moves that same row to `Needs you`, once**, with one push: a guardrail, a request the Bot cannot read or passes on, a Bot that failed or has no working model. The row opens the terminal, as always, because the agent there is the person's own; no second row stands for the Bot. A guardrail of a Bot terminal still opens the Bot conversation.
- **One step to lend.** `Lend to a Bot…` is in the menu of the agent's row and of the terminal's title. It opens a dialog, on the phone a sheet, with nothing to fill in: the sentence of ADR-0104 with the name of the Bot, and `Lend`. With several Bots on that computer they are rows, and the last one used is chosen.
- **What guardrails cannot see is said before `Lend`.** An agent that skips permission prompts: `This agent does not ask before it acts, so guardrails will not see what it does.` An agent that skips some, or for which Sigo cannot tell: `This agent may act without asking. Guardrails see only what it asks.` This is text, not red, and never blocks.
- **A terminal that cannot be lent says why, and has the next step as its button.** The menu row stays on, because the reason does not fit in a menu. It is off only while the computer is offline. A shell without an agent has no such row.
- **`Take back` is in sight in the title row of the terminal** on Desktop and Web, and in both menus, the Task card and the phone's menu. It never asks, because lending again undoes it. It is `Assign to me` for the Task of that terminal: the agent goes on, its report still counts, and only who supervises it changes.
  - An open request needs the person at once, and an answer of the Bot that comes later is dropped. A result the Bot was checking is shown at once, with every item `Not verified`. What the Bot answered before stays listed with `Correct…`.
  - The Task stays open with the person as its Assignee and offers `Lend again…` and `Cancel Task…`, which asks once (rule A22). Lending again hands the same work back; it does not start over, and it gives the agent no extra tries.
- **A terminal follows who supervises it.** A Bot terminal whose Task the person took over is in `Agents` like any other while they supervise. Sigo still stops it and cleans up after it, because a Bot started it. A terminal a person started is never stopped or closed by Sigo, whoever supervises.
- **A Bot asked in words proposes terminals and lends none.** Its card lists them, each with its own `Lend`, under the same sentence. One press lends.
- **The drafted Task is a card without a filled button.** It waits for nobody, so it does not count as `Needs you`. It says when the agent gets it, and why not yet when the person has text in the field of the terminal. `Edit` opens fields in the card.
- **An agent that stops in a Lent terminal sends no `Done` push.** The Bot checks first and brings the result as a Review: the same card, in the same three places, as for any other work of the Bot ([0208](./0208-one-review-card-and-the-failed-question.md)). The row under `Needs you` is then that of the Bot. After `Accept` it never offers `Discard changes…`, because the files belong to the person.
- **The Review says whose changes it shows.** Sigo counts them from the moment of `Lend` and cannot tell who made an edit. A muted line under the changes says so, on every client: `Counted from when you lent the terminal. Your own edits since then may be among them.` It stands only where files changed. The Bot reads the same when it checks the result.

## Rationale

P1: the point of lending is not to be called for what the Bot can answer. A row that turns red and back within seconds is the interruption that lending should remove. Moving the terminal elsewhere would make the person look for their own work.

P4 over P1: a Bot starts to answer at once, so the sentence about access comes before the press and not after. That is why there is a dialog, although taking back is easy.

## Rejected alternatives

- A group `Lent` in `Agents`, or the terminal under its Bot: a second place for one agent, and the state order of rule M3 would break.
- `Needs you` with a note that the Bot is on it: it still counts and still pushes.
- Lending with one press and an undo: the Bot may have answered before the undo.
- An off menu row with the reason in brackets for every case: it cannot hold the next step.
- A red warning for an agent that skips prompts: the person chose that mode; it is a fact, not an error.

## Not covered

- What happens when a Bot takes very long to judge. The longest wait belongs to the answering of requests (SIGO-1325); when it ends, the row moves to `Needs you` as above.
- Remote machines, and agents that Sigo cannot read. They cannot be lent yet, and the dialog says so.
- What the Review card shows ([0208](./0208-one-review-card-and-the-failed-question.md)).

## Corresponding check rules

- Rules A24, M2 and M3.
- `pnpm design:check`: every state of `DeskLend`, `IOSLend`, `LendDialog` and `BotLendCard` has a record in the manifest, `not-started` until it is built.
