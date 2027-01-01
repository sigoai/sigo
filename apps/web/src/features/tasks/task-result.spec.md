---
board: TaskResult
component: apps/web/src/features/tasks/task-result.tsx#TaskResult
---

# TaskResult

What came of a Task that a person supervises: its Delivery revisions, the newest open and the earlier ones as lines below it. Board [TaskResult](../../../../../docs/design/TaskResult.dc.html), decided in [Design Decision 0067](../../../../../docs/design/decisions/0067-delivery-and-review.md) and [ADR-0132](../../../../../docs/adr/0132-sigo-is-built-with-sigo-tasks.md). `TaskDetailView` places it between the sub-tasks and the Activity. The decision itself is in `TaskReviewCard`, below what is read.

## Structure

- Heading: `Result`, the revision, who accepted it, and when it was delivered.
- What the reviewer asked for, when changes were requested.
- What the agent says: the summary as Markdown, a finding for each checklist item, the checks with their links, the pull request, and the files.
- What Sigo recorded: branch, commit, whether the folder has changes that are not committed, and the changed files behind one row.
- Earlier revisions: one row each, which opens in its place.

## Variants

- `TaskResultFiles` shows pictures and recordings as tiles that open over the page. Any other file is a row that saves it.
- A recording is read when it is opened, because it can be large. One that this browser cannot play becomes a file to save.
- `TaskResultSource` says why nothing was recorded in place of the branch.

## States

- `state`: waiting / checks / files / earlier / changes / accepted / risks / long / bare / list-changed / not-recorded

The board follows [Design Decision 0273](../../../../../docs/design/decisions/0273-the-task-page-answers-each-item-once.md), which the code does not do yet: the verdicts move to the description, and `checks` and `risks` are new. In `checks` the checks that passed are open, in `risks` one failed.

`waiting`, `changes` and `accepted` are the decision about the newest revision. In `files` and `earlier` a row is open. `long` has many items and a failed check, `bare` only a summary. In `list-changed` the checklist is another one than the agent answered, and the items stay as it was given them. In `not-recorded` the agent did not work in a Git repository, or Sigo could not read it.

## Props mapping

| Board      | Code                         | Notes                                                                     |
| ---------- | ---------------------------- | ------------------------------------------------------------------------- |
| `state`    | `deliveries`, `description`  | Derived from the newest revision and from the checklist as it reads now   |
| `revision` | `deliveries[0].revision`     | Written as `r2`                                                           |
| none       | `roster`, `currentAccountId` | Names whoever decided: `you`, the name of today, or the one saved with it |
| none       | `workspaceId`                | Addresses the files, which are read with the credential of the Account    |
| `who`      | `deliveries[0].agentName`    | The mark and the name of the agent or Bot that delivered                  |
| `placed`   | none                         | The page places it; only the board draws a stage                          |

## Tokens

- `fill-faint`: what the reviewer asked for
- `status-done`, `fg`: the marks of the findings, which also differ in shape
- `fg-diff-added`, `fg-diff-removed`: line counts
- `surface-pane-dim`, `line-hair`: file tiles
- `fg-subtle`: names of the parts, times and what is met

## Accessibility

- The section is named by its heading. Checklist, checks, files, changed files and earlier results are lists or groups with a name.
- A finding has a word beside its mark. What is not met or not verified comes first and is never folded.
- Rows that open carry `aria-expanded`. Links to other sites open in a new tab and name what they open.

## Do not

- Do not present what the agent says as checked. It stays under its own name, apart from what Sigo recorded.
- Do not fold or shorten what is not met or not verified.
- Do not put `Accept` or `Request changes` here. They are the next step of the page.
- Do not promise the text of the changes. It never leaves the computer.
