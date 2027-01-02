---
status: accepted
---

# Sigo Is Built with Sigo Tasks, and the Repository Keeps No Task System

Date: 2026-12-31. The owner decided the end state, that agents reach Workspace Tasks through the `sigo` CLI, and that Multica is left in one step without a transition. The details were decided by the agent on delegation from the owner, under the brief "the best possible user experience, no regard for history, no technical debt, large changes are fine, sound architecture, no over-design, Rust and nsh best practice". Amends [ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md) (when a blocker lets go, where an agent can take a Task, the order of building), [ADR-0114](./0114-attempts-are-their-own-context.md) (an Attempt may have no terminal) and [ADR-0029](./0029-english-only-product-and-terminology.md) (the maintainer workflow on Multica ends). Applies [ADR-0074](./0074-sub-task-tree-in-workspace-store.md) (no `stage`).

`tooling/ticket` is a second task product beside Sigo. It has its own order of work, start, finish, evidence, audit and pipeline state. To move only its reads and writes to Sigo would leave two systems that both say where work stands. What it needs is mostly planned or half built in the product.

## Decision

### The product owns the work, the repository owns its checks (P2, P3)

- **Every fact about work is kept on the Task:** order, who works on it, results, evidence and review. No file of the repository or of a checkout holds a copy.
- **The repository says only how this code is checked, built and released.** Its skills tell an agent which checks and reviews a change needs, and nothing about how a Task is tracked.
- **What the tooling needs and Sigo lacks becomes a product feature or is dropped.** There is no adapter, no plugin point for repository checks and no switch between trackers.

| Fact                       | Where it is                                                                   |
| -------------------------- | ----------------------------------------------------------------------------- |
| Order of work              | `Blocked by`. `Ready` and `Waiting on SIGO-8` are derived                     |
| Ready for an agent         | The status that holds the role for new work, `Todo`. `Backlog` is not triaged |
| Who works on it            | The work record of the Task                                                   |
| When it is done            | The Acceptance checklist in the description, which no tool rewrites           |
| Result of each item        | Published evidence of a Delivery revision                                     |
| Review                     | The Review request: `Accept` or `Request changes`                             |
| Whether the code is good   | `ci-ok` of the pull request                                                   |
| Where a parent Task stands | Derived from its Sub-tasks                                                    |

- **`Blocked` is a status of our own Workspace,** for what waits on a decision, a device or a credential. To wait for another Task is never a status.

### When a blocker lets go (P1)

ADR-0115 let work start only when every blocker is accepted. In our own data 659 Tasks have a blocker that is still in review, and 644 of them were delivered all the same. The strict rule would have stopped nearly all of that work.

- **Under one top-level Task a delivered blocker is enough.** Its parts are built on one branch and reviewed as a whole. Delivered means that its current Delivery revision is waiting for review or accepted.
- **Everywhere else a blocker has to be accepted or canceled.** There the result reaches the base branch by its own review.
- **`Request changes` on a blocker holds what has not started.** Work that has started goes on, and its Task and its revision say that SIGO-8 is being changed.
- **The rule is one pure function,** in `contexts/tasks` and in Rust, checked by one shared fixture. The Service applies it in the transaction that starts work, so an old replica cannot start a Task too early (P4). Clients and the CLI use it to show what is ready.
- **The newest revision decides, and the status does not.** A Task without any revision counts as delivered while a person put it in the status for review requests, unless that status also means started work or requested changes. So a Task that people work on by hand, and one that came from Multica in review, lets go inside its top-level Task and holds outside of it until it is closed.
- **Every start is checked,** also when the Task was worked on before. Work that runs is never stopped.
- **There is no way to start anyway.** A person who disagrees removes the relation, and the Activity shows who did.
- **A relation between a Task and one of its own ancestors is refused,** because the tree already says that one is part of the other. A move that would bring that about is refused too. A blocker of a parent does not hold its Sub-tasks.

### An agent takes a Task wherever it runs (P1, P2)

`sigo task start` refuses an agent outside of a terminal that `herdr-core` knows. People also use agents in desktop apps and editors.

- **An Attempt has a place: a terminal, or outside.** It is one enum in `sigo-attempts`. Only the terminal variant has a terminal, a conversation, Requests and a hold, so no code can ask an outside Attempt for one.
- **An outside Attempt has the same work record, requirements, report token and evidence.** It names the agent as [ADR-0077](./0077-task-writes-record-the-acting-agent.md) does: the CLI reads it from the environment of the agent, or takes `--via`. A shell that names no agent is still refused and told how to go on.
- **Its directory is the one the command ran in.** Sigo records the commit there at the start and what changed at the report, as in a terminal.
- **Only a person supervises it.** A Bot has nothing to read or type into, so assigning the Task to a Bot ends the work, and the question before it says so.
- **Sigo does not know when such an agent is gone, and does not guess.** The Task shows the agent, the computer and the start, with no mark for running. There is no time limit.
- **`sigo task start --take-over` ends the former Attempt as lost and starts a new one,** for the same person on the same computer. A person can end it on the Task page too.
- **Taking over is two writes, an end and a start, in that order.** When the Service refuses the start, the former work is over all the same and nobody has the Task. Both agents are told at their report: the former that another agent took over, the new one why its start was refused. The computer applies the rule about blockers to confirmed data first, so taking over a blocked Task is refused while the former work goes on. One write that does both would leave work on the Workspace that the computer has already given away.
- **The new Attempt goes on from the start of the former one when it works in the same directory,** because its changes are part of the result.
- **Sigo's own observation comes before the name an agent gives.** An agent in a terminal whose conversation Sigo cannot read counts as outside, under the name `herdr-core` reports.
- **The agent of a Bot cannot take a Workspace Task,** and a caller that Sigo cannot place is asked to run the command again.
- **An Attempt outside does not keep the Runtime running.** The computer learns that its work was ended on the Workspace when the agent reports or a Task is started.
- **Trust does not change (P4).** Only a local caller on the socket of the Host daemon can start work, for the Account that the computer is linked to. No agent gets a token.

### Delivering and reviewing a Workspace Task (P1, P2)

- **The part of ADR-0115 that a person supervises is built first:** Delivery revisions, Published evidence, the Review request and its decision, on the Workspace. Bots as Assignees come later and add nothing to these.
- **A report is data that is checked before it is sent.** `sigo attempt report --done` takes the summary and a file, or stdin, with a finding for each checklist item (`met`, `not met` or `not verified`, the words of today's review card), a reason for each that is not met or not verified, the checks with their links, the pull request, and pictures or recordings. A missing item is refused with its text, and the agent sends the report again with the same token.
- **Findings of a person's agent are marked as what the agent says.** No Bot has checked them. What Sigo read itself, the commit, the branch and the changed files, stands apart from them.
- **The report makes one write:** it ends the work, adds the revision, asks the person behind the Assignee to review it and moves the Task to the status for review. It waits in the outbox while the computer is offline, and a repeat adds no second revision.
- **After `Request changes` the next `sigo task start` gives the agent the feedback** with the requirements, and its report is the next revision.
- **Accepting is a person's.** The CLI has no command for it, and `sigo task done` from an agent is refused while a review is open. This stops mistakes and is no trust boundary ([ADR-0063](./0063-sigo-cli.md)).

Decided while it was built:

- **One work makes at most one revision, and the revision has the ID of the work.** A repeat finds it also after the Service has forgotten the mutation (P2, P4).
- **The reviewer is derived and never stored:** whoever has the Task while it is open and its newest revision has no decision. The question follows a new Assignee, and nobody is asked while the Task is unassigned. Only that person decides. Anybody else presses `Review it myself`, which assigns the Task to them (P2).
- **A change of the status by hand decides nothing.** Closing the Task asks nobody any more, and opening it again asks again, so `Undo` needs no rule of its own. A closed Task takes no decision (P2).
- **A finding keeps the words of the item that the agent was given.** When the checklist is edited later, the page says so and shows what the agent answered (P2).
- **New work may start while a review is open.** The review stays, and `Accept` ends that work. The next report comes before the older revision, and a decision about a revision that is no longer the newest is refused with its number. The text of `Request changes` goes back to its field (P1).
- **What leaves the computer is a type without a field for anything else** (P4). It has the summary, findings, checks, pull request and files of the agent, with report tokens taken out, and from Sigo the branch, the commit, whether something is uncommitted, and the paths and line counts of up to 200 changed files with the totals. It never has a folder, a path outside of the repository, a command, its output, the text of a change, the commits of Sigo's own snapshots, what was left out, or why something could not be read. The computer keeps a copy of what it published.
- **Files are uploaded before the report that names them,** each under an ID that was chosen when the report was made. A repeat after a lost answer or a restart changes nothing (P4).
- **A report that the Service refuses is kept,** with the reason, in `sigo workspace unsent`. One that has no valid sign-in waits for it. A report waits as long as it takes: the limit of seven days for a repeat does not hold for it, because its work names it for good (P1).
- **A waiting review is the third reason of [ADR-0125](./0125-what-waits-for-a-person-reaches-the-phone.md).** Reading does not settle it. The account Inbox has it in a field of its own, because installed apps refuse a reason that they do not know (P4).
- **`tasks.endWork` with `completed` stays for computers before contract version 8.** It moves the status and makes no revision, because there is nothing to show.

### The CLI (P3)

- `sigo task next <parent>` lists the Sub-tasks that can start and what each other one waits for. It is the only command that explains order.
- `sigo task list` filters by parent, label and `--ready`. JSON has the names of labels, the relations, and whether the data is current.
- `sigo task create` and `edit` take `--blocked-by`, `--related-to` and `--duplicate-of`. `sigo task create --from <file>` makes a parent with its Sub-tasks and relations in one transaction.
- A file for `create --from` holds up to 100 Tasks. The Service creates all of them or none.
- `sigo task comment` takes its text from a file or stdin, and files with `--attach`.
- `sigo task start` prints everything that the agent has to know until its report. A skill does not repeat it.
- **A command that decides from data which may be old stops and names the next step.** Reading stays possible offline and says how old the data is. These commands are `task next`, `task list --ready` and a new `task start`. The agent that has a Task still gets its requirements again offline, and its report waits in the outbox.
- **`cache.current` in the JSON says whether the Service confirmed the rows for this answer.** It is true when the Service was asked for this answer and gave it, or when the live stream is connected and has delivered everything. It is false after a failed pull, and from the moment the stream loses its connection. A connection can die without a sign, so the commands that decide do not trust the stream and always ask.
- **Every write of an agent carries its name** ([ADR-0077](./0077-task-writes-record-the-acting-agent.md)): what the Host daemon sees, else what the environment or `--via` says.

### What leaves the repository (P4)

- `tooling/ticket` with its tests, the pipeline state in the Git directory, and the `commit-msg` hook.
- `docs/agents/multica.md` and `docs/agents/triage-labels.md`, and the labels `ready-for-agent`, `needs-triage`, `needs-info` and `wontfix`. A status says each of them.
- `ship-ticket` and `ticket-pipeline` are rewritten for Tasks. They keep what needs judgement: checks, reviews, dispatch and handing over.
- `pnpm harness status` checks `sigo` in place of `multica`: signed in, the Workspace reachable, its data current.
- The check of a board before UI work is `pnpm design:check <Board>` in `tooling/design`, and the check for processes that were left behind is `worktree-manager.sh processes`.
- Work lands through pull requests. `ticket land` has no successor.

Decided while it was done:

- **`design:check` already did what the ticket tooling did for boards:** it compares the hash of a board with the one in its spec and names what to run. So nothing moved, and the second implementation is gone (P3).
- **`pnpm check` records nothing any more.** Only `ticket close` read the records of a passed tree. `ci-ok` of the exact commit says whether the code is good (P3, P5).
- **The repository has no Git hook.** The only one read a ticket from Multica, so `.githooks` and the `prepare` script that selected it are gone.
- **`pnpm harness status` asks one question:** `sigo task list --workspace SIGO --ready`. The CLI answers it only when it is signed in, can open the Workspace and has data that the Service just confirmed, and otherwise names the next step itself (P3).
- **No skill needed a new command.** What the old tooling did and the CLI does not, such as the verdict on a working tree or a file of pipeline state, is dropped or is judgement that the skill asks for (P3).

### One cutover

- **Everything above ships first, then Multica is left in one step.** Nothing is written to both, no part of the old tooling stays, and there is no way back to plan for. A fault after it is fixed in Sigo.
- **The step:** stop writing to Multica, bring over what changed since the import, turn blockers into relations, delete the labels above with the `Stage` group, and merge the change to the repository.
- **The labels are not simply deleted.** `Todo` meant "ready" only together with `ready-for-agent`. A Task in `Todo` without that label goes to `Backlog`, or to `Blocked` when it is marked `ready-for-human`, or agents would take what nobody has checked. A Task in `Blocked` stays there whatever its labels say, because a person or an agent put it there with a reason. Started and closed Tasks keep their status.
- **Edits on both sides since the import are not resolved by the script.** It compares the import, Multica now and Sigo now for each field, carries over what changed only in Multica, keeps what changed only in Sigo, and stops with a list when both changed (P4).
- **Blockers come from the `## Blocked by` text.** A Task of a later stage that names no blocker from an earlier one gets the Tasks of the stage before it. The rehearsal gave 1,790 named blockers, 97 added for the stage before, one `Duplicate of`, and no cycle. One reference to the Task's own ancestor is dropped and listed. An earlier dry run counted 1,771 references and dropped 56 as unknown: 55 of them name a Task by `HERD`, the former key of the same Workspace with the same numbers, and one names an ADR. Reading `HERD-4` as `SIGO-4` finds them, so 59 guesses from the stage are not needed. The import had also written 21 blockers into the text that Multica kept only as relations. The text stays as it was written, and nothing reads it again.
- **Tasks in review stay in review without a revision.** Sigo does not invent evidence. They let go what they block inside their top-level Task and hold the rest, and nobody is asked to review them. A person can close them together.

## Amended 2027-01-01: the role labels stay

The owner decided that the triage roles of the Matt Pocock skills stay visible as labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human` and `wontfix`. The decision above to delete them is withdrawn. On the board a status alone did not show what triage had decided.

The owner also narrowed `Blocked`: it is for work that had started and was stopped from outside. `needs-info` and `ready-for-human` have not started, so they are in `Backlog`. They are not in `Todo`, because an agent may take whatever is there.

- **The status still decides.** Order, `--ready` and every start read the status and never a label. The label shows the role.
- **Both are written in one command,** and a Task has one role label. The cost is a second place that can disagree (P2), accepted for what a person sees at a glance (P1). An agent that finds them in disagreement asks before it starts.
- **The cutover deletes only the `Stage` group.** It still settles each status from the labels, with `Backlog` for `needs-info` and `ready-for-human`.
- `docs/agents/triage-labels.md` does not come back. The table is in [issue-tracker.md](../agents/issue-tracker.md).

## Order

1. `Blocked by` with `Duplicate of`, the rule above, and the CLI for reading and writing it.
2. Attempts outside of a terminal.
3. Delivery revisions and review on the Workspace, with the checked report. Built.
4. Skills, documents and harness, built. Then the cutover, which is a step of the owner.

Parts 1 and 3 raise the sync contract together, to version 8, because neither was released before the other ([ADR-0090](./0090-versioned-workspace-sync-contract.md)). Boards come before their Web pages. Desktop shows the Workspace pages of Web, so no native page is added.

## Considered options

- **Swap the tracker behind `tooling/ticket`.** The fastest way off Multica. Rejected (P2): it keeps the second system and brings `stage` back as a label, which ADR-0074 refused.
- **Cut over early and post evidence as comments until revisions exist.** Rejected (P4): it is a format to write, read and remove.
- **Let every delivered blocker go.** Rejected: outside of one branch the work would be built on something that is not in the base branch and may still change.
- **Require a Sigo terminal.** Simpler, and Sigo sees more there. Rejected (P1): it refuses agents that people use now, ours included.
- **End an outside Attempt after some hours without a sign.** Rejected: silence is no proof, and a wrong end would throw away a report.
- **A token for agents and the Service API.** Rejected (P4): a Personal access token has the authority of the whole account.

## Consequences

- The tooling that builds Sigo needs a released Sigo that works. Nothing in the repository requires a Task, so a fix for a broken release goes through a branch and a pull request alone.
- Multica stays in use until the cutover.
- `GLOSSARY.md` has the terms, marked where they are not implemented.
- A backup counts the files of a revision with those of descriptions and comments. A rebuild has to know `task_deliveries` and keep the references of the kind `task_delivery`.
- **Design Decisions to revise with their boards:** [0065](../design/decisions/0065-task-first-class.md) (an agent outside of a terminal), [0067](../design/decisions/0067-delivery-and-review.md) (findings of a person's agent) and [0072](../design/decisions/0072-task-properties-relations-subtasks.md) (when a blocker lets go).

## Amended 2027-01-01: one round of work is reviewed once

An agent that worked through a Task with 17 open Sub-tasks would have asked its person 17 times, and once more for the whole. None of the first answers let anything go on, because a delivered blocker is enough under one top-level Task (P1).

- **A result is reviewed with the topmost open Task above it that is in a round and has the same person.** A Task is in a round while an agent works on it, or while it has a result that is not accepted. So it stays one question while changes to the whole are made. Every other result is asked about by itself, as before.
- **This is derived and never stored (P2).** One rule in `contexts/tasks/src/domain/task-review.ts` serves the Service and the page. There is no setting, and Sigo does not look at which skill the agent runs.
- **When the round ends without a result,** or a Task leaves it by a move, a new Assignee or a restore, the person is asked about what was delivered meanwhile.
- **`Accept` names the results below that the person saw,** each with its revision. The Service accepts those in the same write and leaves out one that has a newer revision, is worked on again, is closed, has another person or is not below the Task. What is left out is asked about by itself, so nobody accepts what they did not see (P4).
- **`Request changes` still works on one Sub-task** while the whole is in work. It holds again what has not started.
- **The Task row counts the items that are not met or not verified,** because the results of Sub-tasks are not on the device until their page is opened. `unmet` and the named results are optional fields, so the sync contract keeps its version ([ADR-0090](./0090-versioned-workspace-sync-contract.md)).

The cost is that a Sub-task that went wrong can be noticed later. The card of the whole names the Sub-tasks with open items for that reason.

Rejected: never asking about a Sub-task, because one that is worked on alone would wait unnoticed. A setting, because it is one more decision for the person. Letting an agent accept, because accepting stays with a person.
