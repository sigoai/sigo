---
name: push
description: Use when the user explicitly asks to push the current Sigo branch to a remote. Re-checks actual remote and branch state, verifies only authorized commits are included with a clean working tree and passing quality gate, and stops for explicit confirmation before irreversible pushes (first publish, pushing `main`, or force pushes).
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

- Execute only when the user explicitly asks to push; committing never triggers a push automatically.
- Never run `git push --force`, `--force-with-lease`, `--mirror`, `--delete`, `+refspec`, or `--no-verify`. If requested to rewrite or delete remote history, stop, explain the impact, and ask for explicit confirmation.
- Working tree must be clean (`git status --porcelain` empty; gitignored files do not count). Commit task changes via the `commit` skill first; stop and ask if unrelated WIP exists.
- Ensure the quality gate passes on the exact checkout containing the commits (`pnpm check`, or `pnpm check:full` when full E2E verification is required before publishing).
- Never push tags, other branches, or `--all` unless explicitly requested.

## Preconditions

Verify all before pushing:

1. **Clear authorization**: remote and target branch match the user's request and current checked-out branch.
2. **Valid branch**: `git branch --show-current` is non-empty (not detached HEAD) with at least one commit.
3. **Clean working tree**: `git status --porcelain` is empty.
4. **Passing quality gate**: run in the checkout holding the commits:

   ```sh
   pnpm install --frozen-lockfile   # only if dependencies are not installed yet
   pnpm check                       # plus the Playwright specs for the area changed; CI runs the rest
   ```

5. **Verified commit range**:
   - Existing remote branch: `git fetch origin` then `git log --oneline "origin/$BRANCH..HEAD"` to verify only authorized commits are being pushed.
   - First publish: inspect `git log --oneline --decorate --max-count=20` and `git show --stat` to ensure no credentials or unrelated WIP are included.
6. **Reachable remote**: `git ls-remote --heads origin` succeeds. Stop and report on auth or network failures without modifying git config or SSH keys.

## Push

Always dry-run first:

```sh
git push --dry-run origin "$BRANCH"
```

**Stop and obtain explicit confirmation** before executing the real push if any of the following applies:

- Target branch is `main`
- `git ls-remote --heads origin "refs/heads/$BRANCH"` is empty (first publish of this branch)
- Remote SHA differs from local and is not a direct fast-forward ancestor
- Any force, deletion, or history rewrite was requested

Once confirmed:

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

Confirm both SHAs match and `rev-list` prints `0 0` (0 behind, 0 ahead). If `ls-remote` cannot run due to network/auth issues, report "remote update unverified" rather than claiming success. Report the pushed branch, commit range, quality-gate result, and any unverified items.

## Failure Diagnosis

| Symptom                                       | Action                                                                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `non-fast-forward` / remote has newer commits | Stop; never force-push. Run `git fetch origin`, inspect diff, and ask user how to proceed |
| Auth failure (`Permission denied`, etc.)      | Stop and report remote URL and error; do not modify SSH keys or remotes                   |
| Quality gate fails                            | Fix on the current branch and rerun; never skip checks                                    |
| Unsure whether pushing is safe                | Stop, preserve local commits, and report completed checks                                 |
