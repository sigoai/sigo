---
name: interrogate
description: Adversarial correctness review where fresh-context adversaries try to break a change or design and only findings reproduced by a run survive. Use when asked to interrogate, stress test, or tear apart a change, or when `ship-ticket` or `/implement-spec` reaches its correctness review.
---

# Interrogate

Adversaries try to **break** a change. A finding survives only when you rerun its command and see the failure. This skill reports findings; the caller fixes them.

It covers correctness only. `code-review` covers Standards and Spec, and [blast-radius](../blast-radius/SKILL.md) covers breakage outside the diff.

## 1. Frame

- **Scope**: what the caller names, otherwise the branch diff from its merge base with `main` plus task-owned uncommitted and untracked files. Stop if the scope is empty.
- **Intent**: restate in two or three sentences what the change must do, from the ticket, spec, commits, and user message. Ask when these disagree.
- **Adversaries**: two by default. Use three when the change touches a contract (persisted data, protocol, trust boundary) or concurrency. Use different models when the harness offers them.

## 2. Isolate

Give each adversary its own detached worktree at the commit under review. Run from the checkout that holds the change:

```sh
PRIMARY=$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)
W="$PRIMARY/.worktrees/interrogate-<slug>-<n>"
git worktree add --detach "$W" <commit>
# Only when the scope has uncommitted work; <paths> are the task-owned files
git diff --binary HEAD -- <paths> | git -C "$W" apply --binary --allow-empty
git ls-files -z --others --exclude-standard -- <paths> | xargs -0 -I{} rsync -R {} "$W/"
```

Run `pnpm install --frozen-lockfile` in each worktree when repros need dependencies. Done when `git -C "$W" status --short` lists exactly the uncommitted scope.

## 3. Fan out

Launch all adversaries in parallel, each with a fresh context. Give each one the worktree path, scope, intent, and this brief. Leave out your own suspicions and the implementer's reasoning, so that the read stays independent.

> Break this change. Work only in your worktree. Read `AGENTS.md` and the docs it names for the area you test.
>
> Hunt for wrong results, lost or duplicated work, races, missing cleanup, failed recovery (network loss, sleep, core restart), auth gaps, and focus or key handling errors.
>
> Prove each finding with a run against the real code: a failing test, a repro script, or a command. For a design, run a prototype or probe the current tree. Any core, Host daemon, app, or device run follows the isolation and device-lock rules in `docs/agents/acceptance.md`. Stop every process you started.
>
> Report per finding: title, `file:line`, exact command, the output it printed, and the output the intent requires. List anything you suspect but could not run under `Unproven`, one line each. No findings is a valid result.

## 4. Verify

Rerun every finding's command yourself in that adversary's worktree. Judge each one:

- **Confirmed**: the output shows the failure, and the failure breaks the intent. When the base commit fails the same way, mark it `pre-existing`.
- **Dropped**: it did not reproduce, the repro is wrong, or it does not break the intent. Record why.

Merge findings that share a root cause. Done when every finding has a verdict from your own run.

## 5. Report and clean up

- **Intent**: the restatement.
- **Confirmed**: title, `file:line`, command, actual and required output, `pre-existing` if so. Write `No confirmed findings` when none survive.
- **Unproven**: suspicions that need a device, credential, or environment this run lacked, with what would settle them.
- **Dropped**: count and reasons.

Save repros the caller needs under the primary checkout's `.scratch/`, then remove only the worktrees this run created: `git worktree remove --force "$W"`.

A confirmed finding's repro becomes the red test for its fix.

---

Adapted from `interrogate` in [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT, Copyright (c) 2026 Lauren Tan).
