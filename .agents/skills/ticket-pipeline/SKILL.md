---
name: ticket-pipeline
description: Maintainer-only skill. Orchestrate the Sub-tasks of one SIGO Task - dispatch each to a fresh session, check its result, hand over, review the whole, and open one pull request.
disable-model-invocation: true
---

> **Maintainer-only**: needs the `SIGO` Workspace. External contributors use GitHub Issues and pull requests ([CONTRIBUTING.md](../../../CONTRIBUTING.md)).

You are the **orchestrator** of `ticket-pipeline SIGO-<p>`: you order, dispatch, check, hand over and review. Each Sub-task is implemented in a fresh session by [ship-ticket](../ship-ticket/SKILL.md), never by you.

Order and progress live on the Tasks, so a new session can take over at any time. Read them again before each step:

```sh
sigo task next SIGO-<p>             # what can start, what waits on what, who works
sigo task view SIGO-<n> --json      # `deliveries[0]` is the newest result
```

Read [docs/agents/acceptance.md](../../../docs/agents/acceptance.md) and [multi-ticket-orchestration.md](../../../docs/agents/multi-ticket-orchestration.md) first.

**Decision log**: add a row to `.scratch/ticket-pipeline/SIGO-<p>/decisions.tsv` whenever you decide for the maintainer (`time`, `task`, `decision`, `why`, `evidence`, `result`). Correct a wrong one with a new row.

## 1. Plan

- Create one integration branch and its worktree with the [worktree](../worktree/SKILL.md) skill, and write both with the base commit in a comment on the parent, where the next orchestrator finds them. Prepare it as in [failure-modes.md](references/failure-modes.md).
- Compare `sigo task next` with what the Sub-tasks touch. Missing order becomes a relation: `sigo task edit SIGO-<n> --blocked-by SIGO-<m> --reason '<why>'`.
- Sub-tasks run one after another in the integration worktree. Run two at once only when their files are disjoint. Root `package.json`, `pnpm-lock.yaml`, `tooling/typescript-config`, `.oxlintrc.json` and one bounded context are never disjoint.
- Draft an Acceptance checklist for the parent when it has none.

## 2. Confirm (Single Human Gate)

Show the maintainer the order, what runs in parallel and why, the devices or credentials that are needed, Sub-tasks in `Backlog` or `Blocked`, changes of design boards, and the drafted checklist. Ask whether you may decide routine questions and push the integration branch for a pull request. Write what was confirmed onto the Tasks.

Then take the parent with `sigo task start SIGO-<p>` in the integration worktree, before the first dispatch: Sigo compares from here, so the result of the parent has all changes. Keep its report command for step 6. A new orchestrator takes over with `--take-over` in the same worktree.

## 3. Dispatch

Use your own model for every session. With `start_session`, follow [desktop.md](references/desktop.md). In a terminal, follow [hc.md](references/hc.md).

Dispatch what `sigo task next` lists as ready, in its order. A Sub-task waits until its blockers have delivered, and `sigo task start` refuses it before that.

## 4. Check Each Result

When a session ends:

1. Read the result with `sigo task view`. No new revision means that it gave up or stopped: read why, then answer it or put the question to the maintainer.
2. Check what the agent says against the integration branch: the commits are there, the tree is clean, and each `met` has evidence that shows it. `not met` and `not verified` go on the list for the maintainer.
3. Run [interrogate](../interrogate/SKILL.md) on its commits when they change runtime behavior. A contract needs a proven [blast-radius](../blast-radius/SKILL.md) fact.
4. Send findings with their repros to the same session, as commits for the same Sub-task. Its result stays as delivered, so note the fix in a comment: `sigo task comment SIGO-<n> --body-file <file>`.
5. Hand deviations and temporary workarounds to the Sub-task that they concern with a comment that names the source and the commit. Check that the workaround is gone when that one delivers.

Then go back to step 3. `sigo task next` lists under `Not ready` what it will never offer again by itself:

- `In review` or closed: done for this pipeline.
- `Changes requested`: dispatch it again.
- `Blocked`, or given up: once the question is answered, set it to `Todo` with `sigo task edit` and dispatch it again. Its label stays `ready-for-agent`.

Go on to step 5 when every Sub-task is in review or closed. When nothing is ready or working and some are left, stop and tell the maintainer what is missing and which Sub-tasks wait for it. Leave them out of this round only when the maintainer says so.

## 5. Review the Whole

Run the reviewers of [review.md](references/review.md) over `<base>..HEAD`, decide each finding as `Fix` or `Won't fix: <reason>`, and dispatch one session for the fixes. Every commit that names a Task outside of the parent needs a reason.

## 6. Hand Over

1. Rebase onto `origin/main`, run `pnpm check:affected`, and stop on a conflict that is not trivial.
2. With the go-ahead of step 2, [push](../push/SKILL.md) and open one pull request. `ci-ok` on its last commit is the gate.
3. Report on the parent with the command from step 2, against its checklist, with the pull request and the review as checks.

Report to the maintainer: each Sub-task with its commit and revision, what is left for a person to check, deviations, decisions from the log, and what was not verified. Keep apart what you checked yourself and what a session said. Accepting the results and merging are the maintainer's.

## Stop and Ask

A checklist that is missing or ambiguous, a blocker outside of the parent that nobody works on, an irreversible action, a session that fails again after a follow-up, or a conflict that is not trivial.

Try changes to this skill on an isolated Workspace ([run-workspaces](../run-workspaces/SKILL.md)), never on `SIGO`.
