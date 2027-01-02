---
name: push
description: Use when the user explicitly asks to push the current Sigo branch to a remote, or when `/implement-spec` publishes its integration branch. Re-checks actual remote and branch state, verifies only authorized commits are included with a clean working tree, and stops for explicit confirmation before pushes that nobody authorized yet (first publish, pushing `main`, or force pushes).
---

# Push Current Branch

## Re-Check Actual Repository State

Never assume branch layout from memory. Run first:

```sh
BRANCH="$(git branch --show-current)"
git status --short --branch
git remote -v
git branch -vv
git ls-remote --heads origin
git log --oneline --decorate -10
```

Commands below assume `origin`; if `git remote -v` shows a different target remote, stop and confirm before changing it.

`main` is protected against force pushes and branch deletion ([ADR-0041](../../../docs/adr/0041-ci-tiers-and-trunk-promotion.md)): maintainers can push directly to `main` or squash-merge a PR with a Conventional Commit title, and a code push to `main` releases to staging, then production, after `ci-ok` passes and while releases are enabled. Push feature branches here; open a PR and enable auto-merge only when the user asks. Add the `ci:full` label when a PR changes the terminal protocol, Host daemon, Relay transport, or the renderer. Confirm with the user before pushing tags or triggering deployments.

## Guardrails

- Execute only when the user explicitly asks to push, or has invoked `/implement-spec`, which authorizes the pushes of its integration branch ([Authorization](../../../docs/agents/implement-spec.md#authorization)); committing never triggers a push automatically.
- Never run `git push --force`, `--force-with-lease`, `--mirror`, `--delete`, `+refspec`, or `--no-verify`. If requested to rewrite or delete remote history, stop, explain the impact, and ask for explicit confirmation.
- Working tree must be clean (`git status --porcelain` empty; gitignored files do not count). Commit task changes via the `commit` skill first; stop and ask if unrelated WIP exists.
- Do not run `pnpm check`, `pnpm check:affected`, or `pnpm check:full` as part of a push; CI is the gate, and `ci-ok` blocks the release that follows the push.
- Never push tags, other branches, or `--all` unless explicitly requested.

## Preconditions

Verify all before pushing:

1. **Clear authorization**: remote and target branch match the user's request and current checked-out branch.
2. **Valid branch**: `git branch --show-current` is non-empty (not detached HEAD) with at least one commit.
3. **Clean working tree**: `git status --porcelain` is empty.
4. **Verified commit range**:
   - Existing remote branch: `git fetch origin` then `git log --oneline "origin/$BRANCH..HEAD"` to verify only authorized commits are being pushed.
   - First publish: inspect `git log --oneline --decorate --max-count=20` and `git show --stat` to ensure no credentials or unrelated WIP are included.
5. **Reachable remote**: `git ls-remote --heads origin` succeeds. Stop and report on auth or network failures without modifying git config or SSH keys.

## Push

Always dry-run first:

```sh
git push --dry-run origin "$BRANCH"
```

**Stop and obtain explicit confirmation** before executing the real push if any of the following applies:

- Target branch is `main`
- `git ls-remote --heads origin "refs/heads/$BRANCH"` is empty (first publish of this branch), unless the user asked to publish it or `/implement-spec` authorizes it
- Remote SHA differs from local and is not a direct fast-forward ancestor
- Any force, deletion, or history rewrite was requested

Once confirmed or already authorized:

```sh
# First push of this branch (sets upstream)
git push -u origin "$BRANCH"

# Subsequent push on an already tracked branch
git push origin "$BRANCH"
```

Do not wait for CI as a completion gate, and never trigger deployments automatically after pushing.

## Verification

```sh
git rev-parse HEAD
git ls-remote origin "refs/heads/$BRANCH"
git status --short --branch
git rev-list --left-right --count "$BRANCH@{upstream}...HEAD"
```

Confirm both SHAs match and `rev-list` prints `0 0` (0 behind, 0 ahead). If `ls-remote` cannot run due to network/auth issues, report "remote update unverified" rather than claiming success. Report the pushed branch, commit range, the CI run link when the push started one (`gh run list --commit "$(git rev-parse HEAD)"`), and any unverified items. State that no local gate ran.

## Failure Diagnosis

| Symptom                                       | Action                                                                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `non-fast-forward` / remote has newer commits | Stop; never force-push. Run `git fetch origin`, inspect diff, and ask user how to proceed |
| Auth failure (`Permission denied`, etc.)      | Stop and report remote URL and error; do not modify SSH keys or remotes                   |
| Unsure whether pushing is safe                | Stop, preserve local commits, and report completed checks                                 |
