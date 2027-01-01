# Dispatching Sessions on Desktop (`start_session`)

Only a turn of the user can start sessions without a card. So start the sessions of all open Sub-tasks, and the one for review fixes, in the turn that confirms the plan. Each waits for its blockers.

| Parameter        | Value                                                                  |
| ---------------- | ---------------------------------------------------------------------- |
| `initiation`     | `user_asked`                                                           |
| `context`        | `fresh`                                                                |
| `cwd`            | Absolute path of the integration worktree                              |
| `use_worktree`   | `false`, or `true` for a Sub-task that runs beside another (see below) |
| `name`           | `sigo-<n>`                                                             |
| `wake_when_done` | `true`                                                                 |
| `title`          | `SIGO-<n> <title>`                                                     |
| `background`     | Goal of the parent, place in the order, worktree path                  |

Leave `model` out, so that the session inherits yours.

## Prompts

`/ship-ticket` has to come first, because the skill cannot be invoked by a model.

Ready now:

```text
/ship-ticket SIGO-<n> Child session of SIGO-<p>. Work in the current checkout, commit without pushing, and stop after the report.
```

Waiting:

```text
/ship-ticket SIGO-<n> Child session of SIGO-<p>. Wait for the message "SIGO-<n> can start" before you read or change anything. Then work in the current checkout, commit without pushing, and stop after the report.
```

Review fixes (`sigo-<p>-review`):

```text
Wait for the message "Review ready". Then fix every item marked `Fix` in .scratch/ticket-pipeline/SIGO-<p>/review.md, commit with (SIGO-<p>) without pushing, run pnpm check:affected, and report what became of each item.
```

Send the message with `SendMessage` once `sigo task next` lists the Sub-task as ready, the handover comments are posted, and no other session uses the worktree.

## Running Beside Another

Start with `use_worktree: true` and `source_branch` set to the integration branch, without `cwd`. The session installs dependencies itself. Bring its branch into the integration branch and run `pnpm check:affected` before anything that builds on it starts.
