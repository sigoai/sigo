# Multi-Ticket Orchestration

> **Maintainer-only**: This document governs multi-ticket orchestration against Sigo's internal Multica tracker. External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../CONTRIBUTING.md)) and do not need this workflow.

When orchestrating SIGO child tickets via `/implement-spec` or `ticket-pipeline`, use this reference to manage worktrees, coordinate shared fixtures, and close tickets.

## Child Session Model

When using `/implement-spec` or `ticket-pipeline` for Sigo child tickets, use the current orchestrator session's model for all child sessions.

## Shared Files and Fixtures

- If parallel tickets create or touch a shared file (package `vitest.config.ts`, root `projects` entry, `HostDaemonManager`, shared test fixture), record which ticket creates the file before dispatch. Instruct sibling implementers to wait for it or append cleanly without recreating it.
- **Fixture-affecting changes**: If a ticket introduces global behavior affecting shared fixtures (onboarding, rate limits, default flags), the implementer notes `Affects fixture: <file>` at the top of its notes; the orchestrator runs affected specs on the integration branch immediately after merging that ticket.
- Before fixing an out-of-scope intermittent failure or fixture bug, the implementer records `<issue> fixed by SIGO-<n>` in `shared-fixes.md` so parallel tickets can share the fix.

## Worktrees

Create the integration branch checkout and every implementer worktree with the `worktree` skill so gitignored `.env*` / `.dev.vars` files are copied into place:

```sh
bash .agents/skills/worktree/worktree-manager.sh create <ticket-branch> <integration-branch>
```

Keep a dedicated checkout for the integration branch so closing commands run there cleanly. Before dispatching the first implementer, ensure the integration branch includes latest `origin/main` and verify the live highest ADR and Design Decision numbers (specs written before recent merges may reference stale numbers).

## Frontier & Status Updates

Keep the Multica board synchronized with actual progress. Update the parent ticket via `multica issue status <ID> <status> --no-start`; update child tickets via `tooling/ticket/cli.mjs`:

| Milestone                                | Parent        | Child                                           |
| ---------------------------------------- | ------------- | ----------------------------------------------- |
| Before dispatching the first implementer | `in_progress` | None                                            |
| Implementer dispatched                   | None          | `in_progress` (implementer runs `start --here`) |
| Merged into integration branch           | None          | `in_review` (`close --in-review`)               |
| Final integration verification complete  | See Closing   | See Closing                                     |

Always run `close <prereq> --in-review` before dispatching a dependent ticket: `start --here` enforces stage barriers and rejects prerequisites still in `in_progress`.

## Quality-Gate Coordination

`pnpm check` and `pnpm check:full` share `<git common dir>/sigo-check/run.lock` across all worktrees so only one check runs at a time (`pnpm check:full` runs the quick-check steps in-process under the same lock). Implementer subagents can iterate with targeted package tests plus `pnpm design:check`, `pnpm lint`, and `pnpm types:check`, letting `close <ID> --in-review` on the integration checkout run the cached `pnpm check` once per merge instead of duplicating full-package sweeps. Native mobile builds and benchmarks are still serialized by the orchestrator. Final sign-off comes from `pnpm check` on the integration branch; the full suite is left to scheduled CI.

Run `close` in the foreground on the integration checkout; background shells whose `cwd` sits inside that checkout will be flagged by `close` as leftover processes.

## Closing

Always write evidence and statuses via `tooling/ticket/cli.mjs`, never via manual `multica` write commands:

1. Instruct each implementer to run `node tooling/ticket/cli.mjs start <ID> --here` in its worktree and fill `.scratch/ticket/<ID>/evidence.md` before reporting back.
2. After merging a child branch into the integration branch, copy `<implementer-worktree>/.scratch/ticket/<ID>/` into the integration checkout at the same relative path (`.scratch/` is gitignored), then run `node tooling/ticket/cli.mjs close <ID> --in-review` from the integration checkout.
3. After `code-review` fixes merge, run verification on the integration branch per [acceptance.md](./acceptance.md), update each ticket's evidence, run `pnpm check` (not needed when `ci-ok` already passed on GitHub for the exact commit being closed), and run `node tooling/ticket/cli.mjs close <ID>` to transition fully verified tickets to `done` (leaving manual-only tickets in `--in-review`).
4. Before deleting an implementer worktree, move any extra artifacts (screenshots, logs) under its `.scratch/` to the primary checkout's `.scratch/<task>/`.
