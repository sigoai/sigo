---
status: proposed
---

# Attempts Are Their Own Context, and the Assignee of the Task Supervises

> Amended 2027-01-01 by [ADR-0133](./0133-a-bot-is-a-personal-agent-with-hands.md): only work whose result has to be accepted is a Task; a Bot does other work in the conversation. Not implemented yet.

> Amended 2026-12-31 by [ADR-0132](./0132-sigo-is-built-with-sigo-tasks.md): an Attempt may run outside of a terminal. Then only a person supervises it.

Date: 2026-12-28. The owner set the direction below and chose the owning context. The rest was decided by the agent on delegation from the owner under the brief "the best user experience, no legacy constraints, no technical debt, no over-design, large changes are fine, sound architecture, best practice", and the owner has not reviewed it yet. One point of the direction was replaced on 2026-12-28 with the owner's confirmation and is marked below. Amends [ADR-0033](./0033-personal-accounts-and-boards.md) (the Task owner and the delegated Bot become one Assignee), [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md) (who owns Attempts, lending and taking back), [ADR-0103](./0103-one-task-kept-on-a-computer-or-a-workspace.md) (a Local Task has an Assignee; who keeps a Delivery revision) and [ADR-0031](./0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md) (what the `bots` context owns). Companions: [ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md), [ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md), [ADR-0117](./0117-after-accept-the-result-is-landed.md) and [ADR-0118](./0118-a-bot-from-the-first-use-and-trust-in-steps.md).

## Direction

Set by the owner on 2026-12-27:

1. The Task is the only record of work. A coding agent does the work. A Bot is one choice of who supervises it. `Accept` is always a person's.
2. A Workspace Task can be handed to a Bot. The Task owner is always a person, and the Bot is a second field that may be empty. _Replaced on 2026-12-28 by one Assignee, see below. The owner asked why a Task needs two fields and what the agent would recommend with no legacy in mind. The answer is the agent's, and the owner confirmed it on 2026-12-28._
3. Work starts in one way with three entrances: `Assign` on the Task, "do PAY-41" in the Bot conversation, and a coding agent that takes the Task in its terminal. All three give the same Attempt, recorded on the Task.
4. An Attempt does not belong to a Bot. Its supervisor is a person or a Bot and can change while the agent works. Lending a terminal is a case of this.
5. The Task page is the thread of its Task; the Bot conversation is for what spans Tasks.
6. `Blocked by` is needed, and decides what is worked first.
7. The first version covers a person's own Bots on that person's own computers. Handing out work and reviewing it ship together.

## What the code has (2026-12-27)

`sigo-bots` owns Attempts. `bot_task_work(task_id, bot_id NOT NULL)` is the root of every Attempt table and is deleted with its Bot, so an Attempt cannot exist without a Bot and a deleted Bot takes its work along. Yet `attempt_machine/` never names a Bot: only that root row, the effect queue and the tools do. A terminal that a person lent is a second table, `bot_terminal_loans`, beside the Attempt that runs in it. Delivery revisions with their review are `bot_delivery_revisions` in `sigo-bots`, and accepting one closes the Local Task through `TaskPort` in the same transaction.

## Decision

### One context for the work (P2)

- **`attempts` is a new context on the Environment side** (crate `sigo-attempts`, tables `attempt_` in `bots.sqlite`). It owns the Attempt, the terminal it works in and who started that terminal, the Requests of its agent with every answer and correction, report tokens, evidence snapshots, results that were sent back, the queue and recovery.
- **Dependencies point one way:** `bots` depends on `attempts`, which depends on `tasks/contract` and `terminals/contract`. `attempts` imports nothing from `bots`.
- **Terminals are unchanged.** `herdr-core` owns their life. `attempts` names a terminal by ID and label, never stores whether it is alive, and reacts to what core reports.
- **A Delivery revision and its Review request belong to the Task,** in the place that keeps it: `sigo-tasks` for a Local Task, the Workspace for a Workspace Task ([ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md)). `attempts` produces a result and hands it over with one call of `TaskPort`, `present`. The Task numbers it, closes the review of the revision before it and names the reviewer. `Accept` and `Request changes` are then one transaction inside Tasks, and `attempts` learns the outcome through the port. A decision and the revision it names never sit in two contexts.
- **A Task has at most one unfinished Attempt,** enforced by a unique index, beside the one for each terminal. Two agents racing on one Task would present revisions against each other.

### One Assignee, who also supervises (P2, P3)

- **A Task has one Assignee: a person, a Bot, or nobody.** It replaces the Task owner and the Bot field of the direction. The field is kept where the Task is kept.
- **The Assignee supervises.** A Bot answers the agent and checks its result. A person does what they do in any terminal. Nothing is derived: who has the Task and who supervises its work are the same value.
- **Every assigned Task has one person behind it:** the Assignee, or the owner of the Bot. A Bot has exactly one owner, so this needs no second field. That person reviews the work, and their access, model and computer are what it uses.
- **Work on a Task runs only on a computer of the person behind its Assignee.** `attempts` starts nothing else and ends what no longer fits (see Handing over).
- **A Local Task is always assigned,** to the owner of its computer or to one of their Bots there. Nobody else can see it.
- **An Attempt has no supervisor field.** `attempts` asks `TaskPort` at the moment it routes a Request or a result. A second copy would need a rule for which one wins.
- **`attempts` declares one port, `Supervisor`,** with three calls: judge a Request, check a result, and decide what follows an Attempt that ended without one. `bots` implements it. For a Task assigned to a person nothing is called: the Request is the person's as in any terminal, the agent's report is presented unchecked, and an end is shown and not acted on.
- **The commands of ADR-0104 become commands of `attempts`** that a supervisor sends: `Dispatch`, `Answer`, `Send back`, `Present`, `Restart` and `Stop`. Accepting, approving a Guardrail and lending are still not among them.
- **Guardrails are matched in `attempts`,** before the port is called. Which rules are on comes from the Bot. A person who supervises answers everything, so nothing is matched.
- **Deleting a Bot assigns its Tasks to its owner.** Their Attempts go on.

### One start, three entrances (P3)

`StartAttempt` takes a Task and a place: a new terminal in a Worktree or a named directory, or a terminal where an agent already runs.

| Entrance                        | What it does                                                                                                                                                                                                                                                          |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Assign` to a Bot on the Task   | The computer of that Bot sees it, and the Bot dispatches into a new terminal                                                                                                                                                                                          |
| "Do PAY-41" to the Bot          | The Bot assigns the Task to itself, then the same                                                                                                                                                                                                                     |
| `sigo task start` in a terminal | An agent takes the Task in the terminal it runs in ([ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md)). An unassigned Task is assigned to the person whose terminal it is. An Assignee that is this person, or one of their Bots on this computer, stays |
| `Lend to a Bot...`              | Starts an Attempt in that terminal, on a Local Task that is drafted as in ADR-0104 and assigned to the Bot                                                                                                                                                            |

- **A Lent terminal is derived, not stored:** a terminal a person started whose Task is assigned to a Bot. `bot_terminal_loans` goes. What ADR-0104 says about which terminals can be lent, and that the loan is one conversation, becomes the rule for starting an Attempt in an existing terminal.
- **Who started the terminal is stored, and decides who may end it.** A Bot terminal is stopped and cleaned up by Sigo under the rules of ADR-0103 and ADR-0104, whoever supervises now. A terminal a person started is never stopped or closed by Sigo, and its Worktree is never touched.
- **A person who supervises is not told what they did themselves.** Closing the terminal of an Attempt they supervise ends it as lost with a line on the Task and no `Needs you`.

### Handing over (P1)

Assigning a Task at work from a Bot to its owner, from a person to one of their Bots on the computer that works it, or between two such Bots, hands the supervision over. The Attempt, its terminal and its conversation go on.

- **Open Requests follow the Task.** From a Bot to a person, every Request the Bot was judging is the person's at once, and an answer of the Bot that arrives later is a Stale request. From a person to a Bot, open Requests go to the Bot, which may pass them back. A Guardrail and a Question that already name a person stay with that person.
- **Answers stay where they were given.** A Delegated answer belongs to its Request and names the Bot that gave it. It stays listed with `Correct...` under any supervisor, because a correction is typed by Sigo and needs no model.
- **Counts belong to the work, not to the supervisor.** The two send-backs and the one restart are counted since the last decision of a person on that Task. A handover does not reset them, so handing back and forth buys no extra tries. `Request changes` resets them, as before.
- **A result that was being checked is presented at once** when the Task goes from the Bot to the person, with every item `Not verified`. A person who supervises gets no check, and the agent's report is presented as it is.
- **`Take back` is `Assign to me` from the terminal.** The Attempt is no longer canceled: the agent keeps its report command, and the Task stays open with the person supervising. `Cancel Task...` is still there.
- **Any other assignment ends the work on this computer.** `Unassign`, another member, or a Bot on another computer: the Attempt ends as canceled, the Task stays open, and its timeline says who did it. A Bot terminal is treated as ADR-0104 treats that of a canceled Attempt, and a terminal a person started is left alone. `Unassign` on a Task at work says before the press that it stops the agent.
- **A terminal follows its supervisor in the lists.** While a person supervises, the agent is in `Agents` like any other. While a Bot does, the rules of [Design Decision 0209](../design/decisions/0209-lent-terminals-stay-with-agents.md) hold.

### Requirements change only by the owner's act (P4)

A Workspace Task can be edited by every Member, and its Attempt runs on one person's computer with that person's access. The requirements an Attempt works from change only when the person on whose computer it runs changed the Task, or agreed to another Member's change in a `Question` that shows it. Comments of other people are data for the Bot and never an instruction. This is code in `attempts`, not prompt.

## Considered options

- **Put Attempts into `sigo-tasks`.** One context would then know records, Worktrees, terminals and tokens. A Workspace Task is kept by the Service and its Attempt by a computer, so the two do not even share a store.
- **Keep them in `sigo-bots` with an optional Bot.** The smallest change. The types could not refuse an Attempt of a person that still carries a Bot, and a context named after Bots would own work no Bot touches.
- **A Task owner who is always a person, and a second field for the Bot,** as the direction first said and ADR-0033 has it. A person is then named on every Task, also while a Bot works it. Here that person is known from the Bot, which has one owner. The second field cost a third, derived role (who supervises while the Bot is empty), a Task that names one member while the agent of another works it, and two sets of words for who has a Task. What one field gives up: "Mei answers for it, Leen's Bot works it" cannot be said. Who assigned a Task is in its events, and a reviewer other than the person behind the Assignee is decided together with other people's Bots.
- **A supervisor on each Attempt.** It reads well, but the Task also has to say who has it before any Attempt exists and while its computer is offline. Two fields for one fact.
- **Keep the Attempt running after `Unassign`,** supervised by whoever owns the computer. A Task that nobody has would then be worked.
- **Cancel the Attempt on `Take back`,** as today. The person then has an open Task, a working agent and no connection between them.

## Consequences

- **One migration of `bots.sqlite`,** with no code that reads the old shape afterwards. The Attempt tables move from `bot_` to `attempt_`. `bot_task_work.bot_id` becomes the Assignee of the Local Task. An open loan becomes the terminal record of its Attempt. `bot_delivery_revisions` moves to `sigo-tasks`. Ended Attempts are kept as history.
- **Decisions about a Task leave `bot_decision_cards`.** A Question, a Guardrail and a Review are read from `attempts` and Tasks. The Bot keeps settings cards and the failure of its own turn.
- **The Environment protocol goes up once** ([ADR-0108](./0108-one-answer-to-compatibility.md)): the calls for Tasks and Attempts leave `sigo.bots.v1` for a service of their own. Desktop is released before Web and Mobile, as in ADR-0104.
- **The Runtime starts for an unfinished Attempt,** not only for a Bot or a Routine, because a person can be the Assignee on a computer that has no Bot.
- `sim_attempt_crash.rs` moves with the code. The two numbers of ADR-0104 are still recorded, per Bot.
- GLOSSARY.md has the terms, marked as not implemented. `docs/domain-model.md` shows the target beside what runs today, and `docs/agents/storage-dictionary.md` changes with the code.
- **Design Decisions to revise:** [0049](../design/decisions/0049-bot-model.md) and [0068](../design/decisions/0068-workspace-bots.md) (an Attempt is not the Bot's), [0209](../design/decisions/0209-lent-terminals-stay-with-agents.md) (`Take back`, and a Bot terminal that a person supervises).
