---
status: accepted
---

# One Task, Kept on a Computer or on a Workspace

Date: 2026-12-26. Decided with the owner on 2026-12-26 under the brief "the best user experience, no legacy constraints, no technical debt, no over-design, large changes are fine". Amends [ADR-0033](./0033-personal-accounts-and-boards.md) and [Design Decision 0065](../design/decisions/0065-task-first-class.md) ("A Task belongs to exactly one Workspace"), [ADR-0031](./0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md) and [ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md) (the `BotTask` aggregate), and [Design Decision 0067](../design/decisions/0067-delivery-and-review.md) (who is named, and what happens after acceptance). Companion to [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md).

Sigo has two things called a task. A **Workspace Task** lives in the Service and has a number, a status and members. A `bot_tasks` row lives in `bots.sqlite` on one computer and is what a Bot creates when its owner asks for work. The documents say a Bot that accepts work "creates a Workspace Task"; the code never connects the two, and Delivery revisions and Review requests exist only in documents. A person who is not signed in can have a Bot and has no Workspace, so a Bot must be able to work without one.

## Decision

- **One domain object.** A Task is a title, a description that may hold an Acceptance checklist, and whether it is open, accepted at one named Delivery revision, or canceled. Who created it, a person or a Bot acting for a person, is a recorded fact and changes nothing else.
- **Two places to keep it.** A **Local Task** is kept on one computer, seen only by its owner, and has nothing beyond the three parts above. A **Workspace Task** is kept on one Workspace and adds the number, Task status, Task owner, labels, Project, relations, sub-tasks and comments. In Rust this is one `Task` with a `kept` enum, so a Local Task with a number cannot be built.
- **A Bot never holds a Task.** A Bot holds the work done on a Task ([ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md)) and reaches the Task through one narrow port declared on the Bots side, with an implementation for each place. An Attempt records which description it was given; that is history, not a second copy.
- **The place that keeps a Task decides whether it is accepted.** The computer decides for a Local Task, so it can be read and accepted only while the computer can be reached, and the phone says `Computer offline` otherwise. The Service decides for a Workspace Task: an `Accept` counts the moment the Service records it, with the executing computer online or not.
- **Acceptance names one revision and is final.** A decision sent for a revision that is no longer current is rejected and the card refreshes (Decision 0067, unchanged). An accepted Task takes no further revisions. The computer that learns of the acceptance ends its work on the Task exactly as it does when its owner accepts in person. If the Worktree holds changes beyond the accepted revision, it is not cleaned up, and the Bot's owner is told once, with `Open follow-up Task` and `Discard changes`. Without such changes there is nothing to decide. The Worktree is then removed if it holds nothing new, or if a local or remote-tracking branch has the accepted result, which Sigo sees to first ([ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md), "The branch of an accepted result"). Otherwise it stays, because no screen shows a copy under `refs/sigo/`, and the Task names its folder as the place of the result.
- **One person is named.** A Review request names one person: the computer's owner on a Local Task, a Workspace member on a Workspace Task. A Bot that asks for a review names the person who delegated the Task to it, or else the Task owner, or else nobody, and the Task then offers `Request review...`. A Bot never decides a review.
- **Questions and guardrails go to the Bot's owner, reviews go to the reviewer.** The first two ask what may happen on a computer, with its terminals and credentials; the third asks whether the work is right. On a shared Workspace these may be different people. `Request changes` from a reviewer starts a new Attempt on the Bot owner's computer without asking again: accepting the delegation covered it.
- **Moving goes one way.** The owner of a Local Task may move it to a Workspace. It stays the same Task and gains a number. A Workspace Task never moves to a computer, because members have seen it.
- **Where a Bot creates a Task.** On the Workspace or Project its owner named, and otherwise on the computer.

## Considered options

- **Two kinds, a Bot work order linked to a Workspace Task.** This is what the code has. Title, checklist and "is it done" then exist on both sides, and a rule must say which one wins. The link was never built.
- **Every Task on a Workspace, solo use on a private Workspace.** One store and one schema, and the local replica already works offline. Ruled out because a person without an account can have a Bot.
- **Reopen an accepted Task when a later revision arrives.** No work would wait for a decision, but `Accepted` would change under members because one computer came online.

## Consequences

- `bot_tasks` goes. A one-time migration of `bots.sqlite` turns its rows into Local Tasks, kept by the Tasks context on the computer and outside the `bot_` tables; no code reads the old shape afterwards.
- The Service rejects a new Delivery revision on an accepted Task. This is a new validation and is recorded in the sync contract ([ADR-0090](./0090-versioned-workspace-sync-contract.md)).
- GLOSSARY.md gains **Local Task** and **Workspace Task**. `docs/domain-model.md` loses `BotTask` and names the owner of Delivery revision and Review request.
- Delegating and reviewing a Workspace Task through a Bot is built after the Local Task loop works end to end.
