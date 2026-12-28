---
status: proposed
---

# After Accept, the Bot Lands the Result, and a Person Approves the Merge

Date: 2026-12-28. The owner leaned this way on 2026-12-27 and left the decision to the agent, within the direction and under the brief recorded in [ADR-0114](./0114-attempts-are-their-own-context.md); the owner has not reviewed it yet. Amends [ADR-0103](./0103-one-task-kept-on-a-computer-or-a-workspace.md) ("The computer that learns of the acceptance ends its work on the Task"), [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md) ("Nothing is checked out, pushed or signed") and [Design Decision 0067](../design/decisions/0067-delivery-and-review.md) ("merge stays on GitHub", "There is no merge button").

`Accept` ends everything today. The result is left on a local branch, and the person pushes it, opens the pull request, waits for the checks, fixes what fails and merges. That is the part of the work a person least wants back.

## Decision

- **`Accept` still judges the content, names one revision and is final** (ADR-0103). Nothing here adds a revision to an accepted Task or reopens it.
- **Landing is one more Attempt, not a new thing** (P3). After `Accept` the Bot gives the agent, in the same terminal and Conversation, requirements that Sigo writes: push the result branch, open a pull request that names the Task, bring its checks to pass without changing what the work does, ask to merge, and report. It is an Attempt with the origin `landing`, supervised and recovered like any other. Its result is the pull request and the state of its checks, kept on the Task as a link, and never a Delivery revision.
- **`Accept` covers the push and the pull request, and nothing more** (P4). The person has read that result, and the card says before the press that the Bot opens a pull request. Pushing a branch that is not the main one and opening a pull request are not Guardrails today, so the Bot answers those Requests against the landing requirements.
- **The merge is a person's, always.** `Merge into main` stays a Guardrail that no Bot answers. Its card says what the merge holds: `Nothing changed since r2, which you accepted`, or the files that changed while the checks were fixed, with their diff. Sigo has the snapshot of the accepted revision and compares against it.
- **A person may also merge on GitHub.** Sigo does not watch the pull request after the landing ended.
- **Landing ends** when the merge is done, when the pull request waits for something outside the computer, such as a review by someone else, or as a failure. A failure is a `Question` with the next steps, after the same two tries a result gets. The Task stays accepted throughout, and its Execution state reads `Landing`.
- **Only a Bot lands:** the Assignee at the moment of `Accept`. A Task assigned to a person gets the result on its branch, as ADR-0104 has it.
- **It is a setting of the Bot,** `After Accept`: `Open a pull request`, the default when the repository has a remote, or `Leave it on the branch`.
- **The Worktree stays until the landing has ended.** The rules of ADR-0103 for cleaning up apply then.

## Considered options

- **Open the pull request and wait for the checks before the review.** The person would decide once, with the checks already green, and a reviewer could read the diff on GitHub. But code would leave the computer before its owner has read it, on every Attempt, and work without a remote or without checks would need a second way. A Bot that may push unread work is a larger permission than one that pushes what was accepted.
- **Let `Accept` also merge.** One decision in all. A fix for a failing check would then enter the main branch without anyone having read it.
- **A landing state machine beside the Attempt.** It would repeat supervision, recovery and the Guardrail for one more message to the agent.
- **Leave it to the person,** as today. Sigo would stop one step before the work is done.

## Consequences

- The Execution state gains `Landing`. The glossary's **Review request** no longer says that accepting leaves everything to GitHub, and **Landing** is new.
- The `Merge into main` card reads the difference to the accepted snapshot, which exists since SIGO-1324.
- The number of decisions for each accepted Task goes up by one, the merge. It is the decision a person makes on GitHub today, and it is counted apart from the others.
- Built after [ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md), for Local Tasks and Workspace Tasks alike.
- **Design Decisions to revise:** [0067](../design/decisions/0067-delivery-and-review.md) and [0208](../design/decisions/0208-one-review-card-and-the-failed-question.md) (the line on `Accept`, the settled line, and the merge card).
