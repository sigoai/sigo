---
id: 0049
title: "Bot model: one kind of Bot, a single session, and two layers of task and Run"
group: Bots (decided 2026-12-03)
date: 2026-12-03
---

# 0049 Bot model: one kind of Bot, a single session, and two layers of tasks and Runs

> Amended by [0236](./0236-a-bot-has-more-conversations-with-its-owner.md) (2026-12-29): a Bot has a Main conversation and any number of Side conversations with its owner, listed in Bot home. The sidebar still has one row for the Bot.

> **Amended 2026-12-26 by [ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md).** `Run` is replaced by **Attempt**, Terminal, Conversation and Worktree. The Bot checks a result and sends it back at most twice before a person sees it. Autonomy has two levels.

> **Partly superseded 2026-12-27 by [0219](./0219-outside-conversations-are-read-in-bot-home.md)**: a Bot still has one conversation with its owner (amended by [0236](./0236-a-bot-has-more-conversations-with-its-owner.md): a Main conversation and any number of Side conversations); what other people say to it in a chat app is in Outside conversations.

## Background

The PRD in SIGO-309 proposes Sigo Bots: a resident agent that receives external events, dispatches agents to do work, and hands back verifiable results. There are two kinds of reference products:

- In one comparable product, a Bot follows a computer, and one Bot can have multiple sessions;
- Grok Bot is an always-on chat partner, and one Bot has only one session.

Before drawing the boards, we first need to settle the Bot's classification, session structure, and unit of work.

## Decision

- **There is only one kind of Bot.** The runtime environment is an attribute of the Bot: local machine or cloud environment. There is no split into "local Bot" and "cloud Bot". In the model, a cloud environment is just an environment (Environment).
- **The Bot's brain follows its runtime environment.** The brain handles conversation, memory, receiving triggers, and dispatching work.
  - A local Bot's brain runs on the user's computer, hosted by Host daemon;
  - A cloud Bot's brain runs in the user's own cloud environment.
  - Conversation and code context never pass through the Sigo backend. When the local machine is offline, external events are queued by the relay.
- **A Bot has one conversation with its owner** (amended by [0236](./0236-a-bot-has-more-conversations-with-its-owner.md): it has one Main conversation, and any number of Side conversations that the owner starts, each with its own context). Each outside thread has its own Outside conversation ([ADR-0105](../../adr/0105-outside-conversations.md), [0219](./0219-outside-conversations-are-read-in-bot-home.md)). The Bot page shows the owner's conversation and decisions. Bot home lists Outside conversations for reading. Each conversation has its own sequence, turn and model context.
- **The unit of work has two layers:**
  - **Task**: visible to the user. It has a number (`#41`) and fields for title, source, description, status, questions waiting for your answer, delivery evidence, and PR.
  - **Run**: one Agent session, that is, the existing "worktree + terminal + agent". Its lifecycle belongs to core.
  - A task can attach multiple Runs, for retries, parallel attempts, and keeping reproduction and fixes separate. The word "Run" does not appear in the UI. When a task has only one Run, that layer is not shown.
- **Task statuses** (superseded by [0065](./0065-task-first-class.md)): Planned, In progress, Waiting, Needs you, Done, Failed, Canceled.
  - Waiting means waiting on an external condition, including CI, review, local release, and quota.
  - Needs you has three types: a question, a guardrail approval, and acceptance pending.
  - There is no "error" status. When a Run fails, the Bot retries first. Only if retrying cannot resolve it does it escalate to Needs you.
- **Delegated answers:** when a Run stops to ask a question, the question goes to the Bot first, and the Bot answers within the authorized level.
  - Levels: "ask me about everything", "answer routine questions for me" (default), and "answer for me except guardrails".
  - Only when the Bot cannot answer or the answer exceeds its authorization is the question escalated to the user. Guardrail approvals are always handled by the user.
- **The Bot's work enters the Inbox per task** (mapping table superseded by [0067](./0067-delivery-and-review.md)). One task is one row, with the Bot's avatar. Runs under it do not get their own rows.

| Task status          | Inbox group |
| -------------------- | ----------- |
| Needs you            | Needs you   |
| In progress, Waiting | In progress |
| Done (unread)        | Done        |
| Planned, Canceled    | Not shown   |

- **Spaces created by a Bot do not appear in the Spaces list by default.** The entry points are the cards in the session and the tasks on the Bot's home page.

## Rationale

- **Only one kind of Bot:** moving from local to cloud only requires migrating the whole Bot, not rebuilding it. This is also the paid entry point.
- **The brain follows the environment:** this keeps the end-to-end encryption boundary intact. The cost is that a local Bot cannot chat in real time while offline. The interface states this cost clearly, and it is also a paid feature.
- **One place to speak:** the owner can start typing on the Bot page. Outside transcripts open in Bot home, and the owner speaks in the original chat app.
- **Two-layer model:** it meets the four conditions that call for splitting a layer in systems like this:
  1. one task corresponds to multiple executions;
  2. the task exists before execution starts;
  3. the task must keep existing after execution ends;
  4. acceptance and sign-off apply to the task, not to a single execution.

  This split also aligns with the boundary that "core owns the terminal lifecycle".

- **Delegated answers:** the Bot absorbs most interruptions for the user, so "sign-off" is left only for things that truly need a human.

## Superseded old decisions

None. The "Decisions / Evidence" segment added to the Run details in the SIGO-309 PRD is replaced by [0050](./0050-bot-chat-and-cards.md).

## Corresponding check rules

Pending check: none yet; relies on design review. The discussion record is in the "interface discussion final" comment on SIGO-309.

## Revision

- 2026-12-06: SIGO-391 Workspace collaboration. The Task moves from the Bot to the Workspace and the Bot becomes a delegate; status becomes workflow only with a separate execution line ([0065](./0065-task-first-class.md)). Inbox mapping for Task rows is in [0067](./0067-delivery-and-review.md). The single session belongs to the owner of the bound computer ([0068](./0068-workspace-bots.md)).
