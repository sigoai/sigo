---
board: TaskResult
component: apps/web/src/features/tasks/task-result.tsx#TaskResult
---

# TaskResult

What came of a Task that a person supervises: its Delivery revisions, the newest open and the earlier ones as lines below it. Board [TaskResult](../../../../../docs/design/TaskResult.dc.html), decided in [Design Decision 0067](../../../../../docs/design/decisions/0067-delivery-and-review.md) and [0273](../../../../../docs/design/decisions/0273-the-task-page-answers-each-item-once.md), and [ADR-0132](../../../../../docs/adr/0132-sigo-is-built-with-sigo-tasks.md). `TaskDetailView` places it between the sub-tasks and the Activity. The decision itself is in `TaskReviewCard`, below what is read.

## Structure

- Heading: `Result`, the revision and the agent that speaks (`r2 by Claude Code`), who accepted it, and when it was delivered.
- What the reviewer asked for, when changes were requested.
- The claim of the agent: the summary as Markdown, pictures and recordings, the checks that did not pass, those that passed in one line, and the pull request.
- `Recorded by Sigo`: the changed files, the branch and the commit in one row that opens the files.
- Earlier revisions: one row each, which opens in its place and has its own checklist.

The verdicts on the checklist stand in the description ([TaskChecklist](./task-checklist.spec.md)). The Result has them only when the description cannot show them, because its checklist was changed.

## Variants

- `TaskResultFiles` shows pictures and recordings as tiles. `TaskResultViewer` opens them over the window: the arrow keys go round all of them, `Esc` closes it, and the focus returns to the tile that was pressed. Any other file is a row that saves it.
- A recording is read when it is opened, because it can be large. One that this browser cannot play becomes a file to save.
- `TaskResultSource` says why nothing was recorded in place of the branch.

## States

- `state`: waiting / checks / files / earlier / changes / accepted / risks / long / bare / list-changed / not-recorded

`waiting`, `changes` and `accepted` are the decision about the newest revision. In `checks`, `files` and `earlier` a row is open. In `risks` a check failed, `long` also has one that was skipped, and `bare` has only a summary. In `list-changed` the checklist is another one than the agent answered, and the items stay as it was given them. In `not-recorded` the agent did not work in a Git repository, or Sigo could not read it.

## Props mapping

| Board      | Code                         | Notes                                                                     |
| ---------- | ---------------------------- | ------------------------------------------------------------------------- |
| `state`    | `deliveries`, `stand`        | Derived from the newest revision. `stand` says where the verdicts are     |
| `revision` | `deliveries[0].revision`     | Written as `r2`                                                           |
| none       | `roster`, `currentAccountId` | Names whoever decided: `you`, the name of today, or the one saved with it |
| none       | `workspaceId`                | Addresses the files, which are read with the credential of the Account    |
| `who`      | `deliveries[0].agentName`    | The mark and the name of the agent or Bot that delivered                  |
| `placed`   | none                         | The page places it; only the board draws a stage                          |

## Tokens

- `fill-faint`: what the reviewer asked for
- `status-done`, `fg`: the marks of the checks, which also differ in shape
- `fg-diff-added`, `fg-diff-removed`: line counts
- `surface-pane-dim`, `line-hair`: file tiles
- `fill-scrim`, `surface-popover`: the viewer
- `fg-subtle`: names of the parts and times

## Accessibility

- The section is named by its heading. Checks, files, changed files and earlier results are lists or groups with a name.
- A check that did not pass has a word beside its mark and is never folded.
- The viewer is a modal dialog named after the file, and it reads out its place among them.
- Rows that open carry `aria-expanded`. Links to other sites open in a new tab and name what they open.

## Do not

- Do not present what the agent says as checked. It stays under its own name, apart from what Sigo recorded.
- Do not fold or shorten what did not pass, and do not draw it red: red is for what needs you and for errors.
- Do not put `Accept` or `Request changes` here. They are the next step of the page.
- Do not promise the text of the changes. It never leaves the computer.
