---
status: proposed
---

# A Workspace Task Is Worked on a Computer: a Shared Record and Private Work

> Amended 2026-12-31 by [ADR-0132](./0132-sigo-is-built-with-sigo-tasks.md) (accepted): under one top-level Task a delivered blocker is enough, an agent can take a Task outside of a Sigo terminal, and `Blocked by`, then delivery and review for a person's own agent, are built before Bots as Assignees. What this ADR says about Bots is still not reviewed.

Date: 2026-12-28. Decided by the agent on delegation from the owner, within the direction and under the brief recorded in [ADR-0114](./0114-attempts-are-their-own-context.md); the owner has not reviewed it yet. Builds on [ADR-0103](./0103-one-task-kept-on-a-computer-or-a-workspace.md), [ADR-0059](./0059-local-first-workspace-sync.md) and [ADR-0090](./0090-versioned-workspace-sync-contract.md). Amends [ADR-0033](./0033-personal-accounts-and-boards.md) (one Assignee in the contract; which Bots a Task can be assigned to, for now), [ADR-0063](./0063-sigo-cli.md) (Task commands) and [ADR-0112](./0112-task-comments-threads-and-per-person-updates.md) (which change raises the sync contract).

A Workspace Task and the work on it have never met in code. The Task can be given to a member and never to a Bot, and has no Execution state, no relations and no Delivery revisions, and the Task events are a closed list without any of them. Attempts, results and reviews exist for Local Tasks only, on the computer. The `sigo` CLI cannot write a description, labels, a Project or a parent, and has no way for an agent to take a Task. Mobile has no Workspace client at all.

## Decision

### What the Workspace keeps, and what stays on the computer (P2, P4)

| Kept on the Workspace, seen by members, readable with the computer offline | Kept on the computer, seen by its owner only                                            |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| The Task, with its Assignee and its `Blocked by` relations                 | Attempts, and results that were sent back                                               |
| The Execution state, and which computer and agent work it                  | Every Request of the agent, with its text, answer and correction                        |
| Events: assigned, started, ended                                           | Questions and Guardrails, with their text                                               |
| Delivery revisions with their Published evidence                           | The terminal, the agent's Conversation, the live preview                                |
| Review requests and decisions, with the feedback                           | The whole diff, the Worktree and every snapshot                                         |
| Comments                                                                   | The answers the Bot gave, what the owner corrected, and what the two said to each other |

- **What is private is never stored by the Service,** not even for one member. A change for one Account ([ADR-0113](./0113-changes-for-one-member-in-workspace-sync.md)) keeps a row from other members, but the Service can read it, and a Request quotes commands, paths and code. The owner's devices read the private part from the computer over the Secure channel, as they read a terminal.
- **Members see that a person is waited on, not why.** The Execution state reads `Waiting on Leen`, without the question.
- **Published evidence is a fixed list:** the agent's summary under `What the agent says`, each checklist item with its result and what shows it, the checks with their results, the changed files with their counts, pictures and recordings, and the commit and branch. The diff itself stays on the computer. A review by another member needs the diff to leave it, and is decided when that is built.

### Assigning a Task

- **`assignee` takes the place of `ownerId`:** empty, a member, or a Bot ([ADR-0114](./0114-attempts-are-their-own-context.md)). A Guest is never one. The picker lists the members, and under the person their own Bots, each with its computer.
- **A Bot joins a Workspace by its first Task.** The first time a Task there is assigned to it, a row is written with its name, avatar, owner and computer, so members can read who works. This is "adding a Bot to a Workspace" of ADR-0033, without a step of its own.
- **For now only the Bot's owner may assign a Task to their Bot.** The Service refuses anyone else. The delegation request of ADR-0033 comes with other people's Bots, and nothing here stands in its way. Every Member may assign a Task to a member or unassign it, as today.
- **`My tasks` holds what is assigned to me or to one of my Bots.** A list groups a Bot under its owner.
- **A member who leaves** has their Tasks, and those of their Bots, unassigned, as ADR-0033 says for a Task owner and a delegate.
- **The computer learns it from its own replica.** The Host daemon keeps a Workspace replica already. A Task assigned to a Bot of this computer, with no open blocker and no unfinished Attempt, is work to start, and starts the Runtime when it is not running. No second channel carries assignments.
- **The computer acts only on its owner's act** ([ADR-0114](./0114-attempts-are-their-own-context.md)). It starts work on a Task that the Account it is linked to assigned, and on nothing else that the replica holds.

### The Execution state is published by the computer that works

- **One computer works a Task at a time.** Starting is a write the Service accepts only when no other Environment holds unfinished work on that Task. It checks that the Environment is linked to the acting Account, and that this Account is the person behind the Assignee. A start needs a connection ([ADR-0132](./0132-sigo-is-built-with-sigo-tasks.md)). When the connection is lost right after it and another computer is faster, the Attempt ends as canceled and says which computer has the Task.
- **The computer writes each change** through the replica's outbox: `Queued`, `Waiting on blockers`, `Running`, `Waiting on <person>`, `Waiting for agent limit`, `Failed`, `Finished`. It writes changes of state only, never a heartbeat.
- **`Waiting for computer` is derived, never written.** A computer cannot report that it is gone. The Service knows from the Relay whether the computer of a Workspace is linked right now, and keeps that on the Bot's row and on the Execution state. A Task whose computer is offline reads `Waiting for computer`, whatever was reported last.
- **Task status moves with it,** through the status roles that exist: the first start, a presented revision and `Request changes` each move the Task as Design Decision 0065 says. A failed Attempt moves nothing.

### Delivery and review

- **Presenting is a write to the Workspace.** It carries the Published evidence and an ID the computer chose, so a repeat after a crash adds no second revision. It gets its number from the Service and waits in the outbox while the computer has no network. The Service refuses a revision on an accepted Task (ADR-0103).
- **The Review request names the person behind the Assignee:** the member, or the owner of the Bot. In this version that is also who assigned the Task and whose computer did the work.
- **`Accept` and `Request changes` are decided by the Service** and work while the computer is offline. The card then says that the diff is on a computer that is offline, above the buttons, and does not hide them: what a revision is does not change, and the person reads what they accept. Feedback waits on the Workspace and reaches the computer when it is back.
- **A decision made without the Service is queued like any other write** and names its revision. One for a revision that is no longer current comes back refused, and the card shows the current one.

### When something is offline (P1)

| What is unreachable            | The Task page shows                                                                                               | What still works                                                                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Nothing                        | The shared record and, for the owner, the private part in one timeline                                            | Everything                                                                                                                                 |
| The computer                   | The shared record, `Waiting for computer`, and for the owner the private part this device read last, with its age | Review decisions, comments, edits, `Assign`, `Unassign`. An answer to a Question or a Guardrail is refused and never kept to be sent later |
| The Service, from a device     | The replica, and the private part live                                                                            | Answers. Writes to the Task wait in the outbox                                                                                             |
| The network, from the computer | On that computer, everything                                                                                      | The agent works on. Starts, states and revisions wait in the outbox, and members read `Waiting for computer`                               |

No new store keeps the private part for an offline computer. A device shows what it read, as the Inbox does ([ADR-0054](./0054-offline-inbox-metadata-cache-and-terminal-byte-boundary.md)).

### `Blocked by`

- **Relations are a collection of their own,** `task_relations`, with the kinds of [Design Decision 0072](../design/decisions/0072-task-properties-relations-subtasks.md). `Blocked by` is built first. The Service refuses a cycle among blockers, because two Tasks that wait for each other never start.
- **Code decides what starts, not the model.** A Task assigned to a Bot with an open blocker reads `Waiting on PAY-38` and starts by itself when its last blocker is accepted or canceled. Tasks that can start are taken by priority, then by when they were assigned, up to the three of ADR-0104.
- **Work does not start on a result nobody has accepted.** A Task that follows another waits for that review.
- **The Worktree holds what the Task depends on.** It starts from the base branch when the accepted results of the blockers are in it, from the result branch of a blocker when one is not, and from a merge of them that Sigo makes before the first snapshot when several are not. A merge that conflicts is a `Question`.
- A Local Task has no relations.

### The `sigo` CLI

- **`sigo task start <task>`** is how an agent takes a Task. The Host daemon finds the calling terminal from the process ancestry of the caller, as it does for Agent context (ADR-0063), so nothing is passed and nothing can be claimed for another terminal. It prints the requirements and the report command with its token, and the agent reports with `sigo attempt report` like any other.
- **Taking a Task assigns it.** An unassigned Task is assigned to the person whose terminal it is, in the same write as the start. A Task of that person, or of one of their Bots on this computer, keeps its Assignee. A Task of anyone else is refused with its Assignee named: an agent does not take work from another person.
- **It refuses with the next step** when the caller is not an agent whose conversation resolves ([ADR-0086](./0086-chat-view-over-the-agents-own-program.md)), is on a Remote machine, or when the Task is already worked. A person in a plain shell is told to run it in an agent or to assign the Task to a Bot.
- **A refused socket is not "offline".** A sandbox that blocks `daemon.sock` makes every Task command say that the sandbox blocked it and that the same command must be run outside the sandbox, as `sigo attempt report` already does. Today such a call reads as a missing replica.
- **`sigo task create` and `edit` write every field a person can:** description, labels, Project, parent, `Blocked by` and the Assignee. A Bot writes through the same Workspace mutations and not through the CLI.

### Contracts (P4)

- **The sync contract is raised once.** Two things break older clients: `ownerId` becomes `assignee`, and the Task event kinds are a closed list that clients validate. The other fields, collections and mutations are additions. From this version on a client shows an event of a kind it does not know as a plain line, so that later kinds are additions. If this lands with the first stage of ADR-0112, both share the one raise.
- **No path for older clients.** The Service, Web, Desktop and the CLI go out in one promotion (ADR-0090). The replicas are rebuilt.
- The Workspace migrations add tables and columns, and rewrite the owner of each Task, and of each saved view or filter that names one, as an Assignee.

## Mobile

The phone answers Questions, Guardrails and Reviews through the computer on `Home`, as it does for Local Tasks. It gets the Task page when it gets a Workspace client, which is its own work. Until then a phone shows nothing of a Workspace Task whose computer is offline.

## Order

1. The Assignee in place of the Task owner, the CLI fields, and `sigo task start` with a person supervising. This needs no Bot and proves the record end to end.
2. A Bot as the Assignee, the Execution state, Delivery revisions and Review on the Workspace, for one's own Bot.
3. `Blocked by`.
4. Mobile, with its Workspace client.

## Considered options

- **Keep the private part on the Workspace, for one Account.** The Task page would read from one place and work offline. Commands, paths and code would then lie readable on the Service.
- **An encrypted snapshot of the private part on the Service,** like the Bot conversation has. It reads offline and keeps the boundary. Nothing can be answered while the computer is offline, so it buys reading old questions at the price of a second copy to keep right. It can be added without changing anything here.
- **A channel from the Service to the computer for assignments.** The replica already brings every Task to the computer, also after a night offline.
- **Start a Task on the result of its blocker before that is reviewed.** More is done by morning. A blocker that is sent back leaves the work after it built on something that changes.
- **Add the events without raising the contract,** in a second list beside the Task events. Two timelines to merge for good, to save one update.

## Consequences

- The Service gains a link from an Environment to the Workspaces that name it, to pass on whether it is linked.
- `Task owner` leaves the contract, the code and the documents for Assignee. The interface said `Assign` and `Unassigned` already ([ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md) lists the words).
- **Design Decisions to revise:** [0065](../design/decisions/0065-task-first-class.md) (the Execution states, and one Assignee in place of a Task owner and a delegated Bot), [0066](../design/decisions/0066-task-detail.md) (the primary button, the offline line), [0067](../design/decisions/0067-delivery-and-review.md) (the evidence on a card, the offline card), [0068](../design/decisions/0068-workspace-bots.md) (a Bot joins by its first Task) and [0072](../design/decisions/0072-task-properties-relations-subtasks.md) (the Assignee property, cycles, and what a blocked Task starts from).
