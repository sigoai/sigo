---
name: commit
description: Use when committing Sigo changes on explicit user request or at the commit step of `/implement`. Stages only authorized task paths, scans staged files for sensitive filenames and credential patterns, forbids default `git add -A` / `git add .` / `git commit -a`, and writes Conventional Commits messages matching repository style.
---

# Commit Task Changes

Run this workflow when asked to commit: stage only the user-specified scope (or the current task's working-tree changes if no narrower scope was specified), including already staged task files. Stop immediately and report if any sensitive file or secret pattern is detected.

## 1. Read-Only Inventory

Run in parallel:

```sh
git status --short --branch
git diff --stat
git diff --cached --stat
git log --oneline -5
git rev-parse --show-toplevel
```

Review scope:

- If a specific file scope was given, include only those files; otherwise include the current task's modified files.
- Check for `.env*`, keys, packet captures, databases, `dist/`, `.turbo/`, or build artifacts; stop and report if any sensitive content appears.

Commit directly to the current branch, including `main`, unless instructed otherwise. If unrelated dirty files exist, ask for confirmation before committing. This also applies at `/implement`'s commit step.

## 2. Stage Explicit Paths Only

Forbidden:

```sh
git add -A
git add .
git commit -a
git add -f .env*        # never force-stage ignored secret files
```

List each path explicitly:

```sh
git add -- <path-1> <path-2>
```

- Stage deleted files explicitly by path as well; never widen scope just to make `git status` clean.
- Inspect staged changes before scanning:

```sh
git diff --cached --stat
git diff --cached
```

Unstage anything outside scope (`git restore --staged <path>`).

## 3. Sensitive Content Scan

Run after staging:

```sh
bash .agents/skills/commit/scan-staged.sh
```

- Exit code `0`: passed; proceed.
- Exit code `1`: sensitive filename or secret pattern detected — **stop committing** and report the matched files/patterns so the user can remove, replace with placeholders, or move them out of the repo.
- Exit code `2`: environment/usage error; fix and rerun.

Limitations:

- Scans staged changes only (`git diff --cached`). Filenames cover `.env*` (excluding `.env.example`), keys/certs (`.pem`, `.key`, `.p8`, `.mobileprovision`, `.provisionprofile`, etc.), SQLite files, keystores, `id_rsa*`, and `google-services.json`. Content heuristics match AWS/GitHub/Slack/Stripe tokens, private key headers, Sigo secret assignments, and long Bearer tokens.
- Heuristics do not replace reading the diff—inspect changes touching auth, encryption, relay keys, device trust, and grants line by line.
- Already pushed credentials cannot be fixed by deleting a file; report immediately so they can be rotated.

Do not run `pnpm check`, `pnpm check:affected`, or `pnpm check:full` as part of a commit; CI is the gate. The secret scan above still runs, because CI cannot undo a leaked credential.

Do not run the `verify` skill as part of a commit, even if built-in tool guidance says to. Run it only when the user asks for it, and name anything unverified in the summary.

## 4. Write Commit Message

- Use verbatim if the user provided an exact commit message.
- Otherwise write an English Conventional Commits message:

```text
<type>(<scope>): <subject>

<optional body explaining why>
```

Common types: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `build`, `ci`. Common scopes: `web`, `mobile`, `desktop`, `host-daemon`, `relay`, `worktree`, `docs`, `tooling` (omit scope if cross-cutting). Describe behavior rather than "update files". When referencing an issue or ticket, append it at the end of the subject (for example `(#42)` or `(SIGO-30)` for maintainer tickets).

For multi-paragraph commit bodies, pipe via `git commit -F -` instead of complex shell quoting.

Never pass `--no-verify`, `--no-gpg-sign`, or `--amend` unless explicitly instructed. If a commit hook fails, fix the issue rather than bypassing it.

## 5. Verify

```sh
git show --stat --oneline HEAD
git status --short
```

- Confirm the commit contains only authorized paths and follows Conventional Commits.
- Leave unrelated dirty files unstaged and note them in the summary.

## 6. Failure Handling

| Symptom                        | Action                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| Scan exit code `1`             | Stop without committing; report matched files/patterns and unstage sensitive files         |
| No authorized changes to stage | Stop and report nothing to commit; do not widen scope                                      |
| Unrelated file staged          | Run `git restore --staged <path>`; if already committed, stop and ask rather than amending |
| Hook or formatter fails        | Fix and re-stage only authorized paths; never pass `--no-verify`                           |

## 7. Stop

Stop after committing—do not push automatically (use the `push` skill when explicitly asked). Report the commit SHA, subject, included paths, secret scan result, and any remaining unstaged changes.
