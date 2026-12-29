---
status: proposed
---

# Each Routine hit starts its own conversation

2026-12-29. Reconstructed from [SIGO-1445](https://multica.sigla.pro/sigo/issues/SIGO-1445), pending owner review. The tickets call this proposal ADR-0121. That number belongs to [document revisions](./0121-document-revisions.md).

## Why give each hit a conversation?

A daily digest can take several minutes. While the Bot reads, the owner may ask it an unrelated question. Putting both in Main could steer the digest, include external content in later prompts and make the owner's question wait. A separate conversation lets the owner reply to yesterday's digest even after today's arrives (P1). Each starts with fresh context.

This changes where Routine work starts in [ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md). Main keeps one slot. Routine and [Outside conversations](./0105-outside-conversations.md) share three others. A conversation carries its scope explicitly. Its ID identifies it without conferring authority (P4).

## From trigger to report

The routines context owns the hit, its due time, any wait and one eventual outcome. The bots context owns the private conversation, its first turn (the Routine turn) and later replies. Runtime connects them through a start port. Retrying delivery with the same operation ID finds the same turn. The transaction that ends the turn also records its outcome (P2, P4).

The Bot uses its owner's Bot model for every hit, revising [ADR-0057](./0057-bots-answer-only-with-a-real-model.md). The owner supplies instructions. Sigo supplies the trigger, due and current times, condition reading and previous report's time and short summary. All webhook input is fenced as external data.

| Trigger | Initial trust and authority |
| --- | --- |
| Schedule or Condition | Start untainted. The Bot can create and assign a Task. |
| Webhook with a verified signature | Start tainted. The Bot can create and assign a Task. Changes to its own state need approval. |
| Webhook without verification | Start tainted. The Bot can read and propose a Task. Only the owner can start it. |

These limits persist through replies. Every external send requires approval. No Routine conversation can manage Routines. A Main turn that reads a tainted report inherits its taint.

The final reply is the report. Main shows a link with the Routine name and first line outside model context. Mark the Bot unread. Only a decision counts towards `Needs you`. Respect mute and cooldown for push and paired private chat delivery. A quoted reply goes to the original conversation when the chat app supplies the reference. See [decision 0233](../design/decisions/0233-a-routine-has-a-page-and-each-time-a-conversation.md).

Calling `routine_nothing_to_report` records a quiet hit visible only in history. A failure records a reason and next step. Notify at most once per Routine per 24 hours, including connection failures left open in [ADR-0110](./0110-connectors.md). Disable after five consecutive failures. Supersession is the fourth outcome.

## Waiting and recovery

Schedules must leave at least five minutes between hits. Disable shorter schedules on upgrade and explain how to fix them. Condition checks do not call a model and keep their cadence.

Keep the latest pending Schedule or Condition hit while offline, waiting for the model or waiting for capacity. Coalesce pending webhook calls by entity. Each Routine has one active first turn at a time. Waiting for a decision releases capacity. A newer Schedule or Condition hit supersedes older unanswered cards for that Routine. Webhook cards remain independent.

Restart an interrupted turn at most three times. Retain the latest 100 hits and their conversations plus any with unanswered cards or owner replies until Routine deletion.

## Acceptance

Use an isolated core and a scripted model through the compiled CLI (P5).

1. After downtime, one conversation starts with the original due time.
2. Killing and restarting Runtime mid-turn leaves one conversation and one report.
3. The same Task request yields a proposal without webhook verification and an assigned Task with verification.
4. A quiet hit leaves no push or Main entry.
5. A concurrent Main message gets its own answer and never steers the Routine turn.

## Open

- How reliably does each model call the quiet tool when there is nothing to report?
- Which chat apps preserve a quoted report's message ID?
- After sleep interrupts a turn, does retry suffice or should startup wait for connectivity?
