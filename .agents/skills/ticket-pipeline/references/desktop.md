# Dispatching Sessions on Desktop (`start_session`)

> **Maintainer-only**: Reference for `ticket-pipeline` when running in a desktop app that exposes `start_session` and `SendMessage`.

Three platform constraints shape this workflow:

- **Only user turns can spawn sessions**: `start_session` is rejected during wakeups from other sessions, so pre-launch all pending ticket sessions and the unified review-fix session during Step 2 (confirmation).
- **`/implement-ticket` must start the first prompt** because it sets `disable-model-invocation: true`.
- **Background polling loops may drop on app restart/idle**: always send an explicit `SendMessage` wake-up upon release.

## Pre-Launch Parameters

Start one fresh session per pending ticket. Omit the `model` parameter so the child session inherits the orchestrator's model.

| Parameter        | Value                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------- |
| `initiation`     | `user_asked`                                                                          |
| `context`        | `fresh`                                                                               |
| `cwd`            | Absolute path to the implementation worktree (shared across tickets on the same line) |
| `use_worktree`   | `false` (true only for an explicit parallel line; see below)                          |
| `name`           | Lowercase ticket ID, e.g., `sigo-57` (used as `SendMessage` recipient)                |
| `wake_when_done` | `true`                                                                                |
| `title`          | `SIGO-<n> <ticket title>`                                                             |
| `background`     | Parent goal, ticket position, worktree path, and upstream ticket (>= 80 chars)        |

## Prompt Templates

First ticket on a line:

```text
/implement-ticket SIGO-<n> Start with `start SIGO-<n> --here`. Closing: stay strictly in scope; commit per commit skill without pushing; run pnpm check:full on the final tree; stop and report once `close` passes with all ✓.
```

Queued downstream ticket:

```text
/implement-ticket SIGO-<n> Queue: before reading or editing code, run `until node tooling/ticket/cli.mjs pipeline ready SIGO-<p> SIGO-<n>; do sleep 60; done` in background and wait for it to exit or for the orchestrator's release message. Start with `start SIGO-<n> --here`. Closing: (same as above).
```

Unified review-fix session (`name`: `sigo-<p>-review`):

```text
Wait for `.scratch/ticket-pipeline/SIGO-<p>/review.md` (`until test -f ...; do sleep 60; done` in background) or the orchestrator's "review ready" message, then fix every item marked `Fix`: tag commits with `(SIGO-<p>)`, do not push, pass `pnpm check:full` on the final tree, and report each item's resolution.
```

## Release Sequence

1. Confirm prior ticket passed `audit` with all `✓` and all handoff comments are posted on downstream tickets.
2. Confirm prior ticket is marked `done`/`review` in pipeline state (backfill via `pipeline set` if needed).
3. Call `SendMessage` to the next session starting with `SIGO-<prev> released; start now`.

## Parallel Lines

Only open a separate line for same-stage tickets with disjoint files justified in the confirmation table:

- Launch with `use_worktree: true` and `source_branch` set to the implementation branch (omit `cwd`), instructing the session to install dependencies (`pnpm install --frozen-lockfile`) and warm up the worktree per [failure-modes.md](failure-modes.md).
- After the parallel ticket closes, merge/rebase it back into the implementation worktree and run `pnpm check:full` before releasing the next stage.
