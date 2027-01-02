# Implementing a Parent Task

> **Maintainer-only**: see [issue-tracker.md](./issue-tracker.md).

What `/implement-spec SIGO-<p>` does differently in this repository. It is a skill of the Matt Pocock set that each maintainer installs, and where the two disagree, this file wins. Order, status and results are on the Tasks, so read them again before each step and a new session can take over at any time.

## Authorization

A maintainer who invokes `/implement-spec SIGO-<p>` has approved all of this for that Task and its Sub-tasks:

- the order of `sigo task next`, subagents that run at once, and routine decisions;
- status changes, comments and reports on the Tasks, and the board changes that the spec names;
- the first publish of the integration branch, later fast-forward pushes, and one pull request.

State the plan in one message and start in the same turn.

Stop and ask for a push to `main`, a force push, a merge, a deployment or a tag, production credentials, any other irreversible action, an Acceptance checklist that is missing or ambiguous, a product decision that the spec leaves open, a blocker outside of the parent that nobody works on, a Sub-task that fails again after a follow-up, or a conflict that is not trivial. Go on with the Sub-tasks that do not depend on the answer.

## Start

1. Create the integration branch with its worktree as in [Worktrees](#worktrees).
2. Run `sigo task start SIGO-<p>` there before the first dispatch: Sigo compares from here, so the result of the parent has all changes. Keep the report command that it prints. To take over from another session, add `--take-over` in the same worktree.
3. Write the branch, the worktree and the base commit in a comment on the parent.

## Dispatch

- Dispatch what `sigo task next SIGO-<p>` lists as ready. When the Sub-tasks touch the same code without an order, add it first: `sigo task edit SIGO-<n> --blocked-by SIGO-<m> --reason '<why>'`.
- Run Sub-tasks at once only when their files are disjoint. Root `package.json`, `pnpm-lock.yaml`, `tooling/typescript-config`, `.oxlintrc.json` and one bounded context are never disjoint.
- Every subagent uses your model and gets this prompt, because a model cannot invoke the skill:

  ```text
  Follow .agents/skills/ship-ticket/SKILL.md for SIGO-<n>. You are a subagent of /implement-spec SIGO-<p>. Work in <worktree>, commit without pushing, and stop after the report.
  ```

## Check Each Result

1. Read it with `sigo task view SIGO-<n> --json`, where `deliveries[0]` is the newest. Without a new one the subagent gave up or stopped: read why, then answer it or ask the maintainer.
2. Check it against the branch: the commits are there, the tree is clean, and each `met` has evidence that shows it. Keep `not met` and `not verified` for the report.
3. Send findings back with their repros as commits for the same Sub-task, and note the fix in a comment. Its result stays as delivered.
4. Merge the branch into the integration branch before you dispatch what builds on it: Sigo lets a Sub-task start as soon as its blocker is delivered, and does not know whether it was merged.
5. Hand deviations and temporary workarounds to the Sub-task that they concern, in a comment with the source and the commit.

`sigo task next` lists under `Not ready` what it never offers again by itself. Dispatch `Changes requested` again. Set a `Blocked` or given up Sub-task to `Todo` once its question is answered.

Done when every Sub-task is in review or closed. When nothing is ready or working and some are left, tell the maintainer what is missing.

## Review and Hand Over

1. Over `<base>..HEAD` of the integration branch, run `code-review` and [interrogate](../../.agents/skills/interrogate/SKILL.md). A change of a contract also needs a proven [blast-radius](../../.agents/skills/blast-radius/SKILL.md) fact.
2. Rebase onto `origin/main` before the first push, and merge `origin/main` after it. Verify the whole as in [acceptance.md](./acceptance.md), with `pnpm check:affected`.
3. [Push](../../.agents/skills/push/SKILL.md) and mark the pull request ready. `ci-ok` on its last commit is the gate.
4. Report on the parent with the command from the start, against its checklist. Name the pull request, the reviews, deviations, each decision that you made for the maintainer with its reason, and what was not verified. Keep apart what you checked yourself and what a subagent said.

Accepting the results and merging are the maintainer's.

## Worktrees

Create the integration branch and every other worktree with the `worktree` skill, which copies the gitignored `.env*` and `.dev.vars` files:

```sh
bash .agents/skills/worktree/worktree-manager.sh create <branch> <integration-branch>
```

Before the first dispatch, bring the integration branch up to `origin/main` and look up the highest ADR and Design Decision numbers, because a spec that was written earlier may name numbers that are taken.

Temporary files of the whole work are in `.scratch/SIGO-<p>/` of the primary checkout. Before you delete a worktree, move what you need from its `.scratch/` there.

## Shared Files and Fixtures

- When Sub-tasks that run at once create or touch one file (a package's `vitest.config.ts`, the root `projects` entry, a shared fixture), decide before the dispatch which one creates it. The others wait for it or append to it.
- When a Sub-task changes what shared fixtures rely on (onboarding, rate limits, default flags), its subagent writes `Affects fixture: <file>` in the summary of its report. Run the specs that use it right after the merge.
- Before a subagent fixes an unrelated flaky test or fixture, it writes `<problem> fixed by SIGO-<n>` in `.scratch/SIGO-<p>/shared-fixes.md` of the primary checkout, so that the others take that fix.

## Known Failures

| Symptom                                                                         | Action                                                                                                        |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A new worktree has no dependencies                                              | `pnpm install --frozen-lockfile`                                                                              |
| Tooling tests fail resolving `packages/*/dist`                                  | `pnpm build`                                                                                                  |
| Desktop specs fail with `Unable to locate the nsh ... CLI executable`           | Install `nsh` >= 0.10.1 on `PATH` or set `NSH_BIN`                                                            |
| `pod install` fails with `Unicode Normalization not appropriate for ASCII-8BIT` | `export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` in the iOS shell                                                 |
| A subagent stopped without a report, and the Task says `Working`                | Have it report. When it is gone, a new one goes on with `sigo task start SIGO-<n> --take-over`                |
| `sigo task next` stops because the data is not current                          | Run what it names. Dispatch nothing from an older answer                                                      |
| The report was sent, but the Task does not show it                              | The computer is offline, or the Service refused it: `sigo workspace unsent` has the reason                    |
| A subagent asks to skip a failing check or pass `--no-verify`                   | Refuse. It fixes the check, or reports the item as `not met`                                                  |
| Metro port 8081 is busy                                                         | Use `--port 809x`, and stop only processes you started                                                        |
| Two subagents need one simulator, emulator or display                           | The locks of [acceptance.md](./acceptance.md#code--device-ownership) decide. On a timeout use another or wait |
