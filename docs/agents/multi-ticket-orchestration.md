# Multi-Ticket Orchestration

> **Maintainer-only**: see [issue-tracker.md](./issue-tracker.md).

What sessions that build Sub-tasks of one Task share, whether `ticket-pipeline` or `/implement-spec` dispatches them. Every session uses the model of the orchestrator. Order, status and results are on the Tasks.

## Worktrees

Create the integration branch and every other worktree with the `worktree` skill, which copies the gitignored `.env*` and `.dev.vars` files:

```sh
bash .agents/skills/worktree/worktree-manager.sh create <branch> <integration-branch>
```

Before the first session starts, bring the integration branch up to `origin/main` and look up the highest ADR and Design Decision numbers, because a spec that was written earlier may name numbers that are taken.

An agent that works in a worktree of its own delivers from there. Bring its branch into the integration branch before you dispatch what builds on it: Sigo lets a Sub-task start as soon as its blocker is delivered, and does not know whether it was merged.

Before you delete a worktree, move what you need from its `.scratch/` to `.scratch/<task>/` of the primary checkout.

## Shared Files and Fixtures

- When Sub-tasks that run at once create or touch one file (a package's `vitest.config.ts`, the root `projects` entry, a shared fixture), decide before the dispatch which one creates it. The others wait for it or append to it.
- When a Sub-task changes what shared fixtures rely on (onboarding, rate limits, default flags), its session writes `Affects fixture: <file>` in the summary of its report. Run the specs that use it right after the merge.
- Before a session fixes an unrelated flaky test or fixture, it writes `<problem> fixed by SIGO-<n>` in `.scratch/ticket-pipeline/SIGO-<p>/shared-fixes.md` of the primary checkout, so that the others take that fix.

## Checks

Each branch runs targeted tests and `pnpm check:affected`. CI runs the full matrix, and `ci-ok` on the last commit of the pull request is the gate. Verify the whole on the integration branch as in [acceptance.md](./acceptance.md) after the review fixes are in.
