---
name: worktree
description: Use when creating, listing, identifying, or removing isolated git worktrees for Sigo under `.worktrees/`, finding processes that were left behind in one, or running local `pnpm dev` and parallel worktree dev servers (`--dev-core` for agents, `pnpm dev:core status|stop`). `create` fetches by default, branches from the primary checkout's current branch, and copies gitignored `.env*` / `.dev.vars` snapshots; `remove` keeps branches by default, rejects dirty trees, and unlinks the worktree's computer with `SIGO_TOKEN`; `prune` cleans stale records and `.trash`.
---

# Git Worktree Management

All linked worktrees live under **`<primary-checkout>/.worktrees/<flattened-branch>`**, where `/` in the branch name is flattened to `-` (for example `feat/login` → `.worktrees/feat-login`, while keeping branch name `feat/login`).

```sh
bash .agents/skills/worktree/worktree-manager.sh <create|list|processes|remove|prune> ...
```

- `.claude/skills` is a symlink to `.agents/skills`; both paths are equivalent.
- The script locates the primary checkout via `git rev-parse --git-common-dir`, so worktrees always land under the primary checkout's `.worktrees/`.
- Output contract: **the last line of stdout is always the absolute path of the created worktree**; all other logs go to stderr.

The script never installs dependencies or starts services.

## When to Use

- Working on parallel branches, verifying changes, or running isolated experiments without switching the primary checkout.
- Checking whether a directory is the primary checkout or a linked worktree, or cleaning up finished checkouts.

## Creating a Worktree

```sh
# Fetch origin and branch from the primary checkout's current branch
bash .agents/skills/worktree/worktree-manager.sh create feat/login

# Specify an explicit base (branch, tag, or commit)
bash .agents/skills/worktree/worktree-manager.sh create feat/login main
bash .agents/skills/worktree/worktree-manager.sh create feat/login <commit-sha>

# Offline mode using local refs only
bash .agents/skills/worktree/worktree-manager.sh create feat/login --no-fetch

# Skip copying gitignored env snapshots
bash .agents/skills/worktree/worktree-manager.sh create feat/login --no-env
```

Behavior:

1. Runs `git fetch origin` first by default and aborts on failure (pass `--no-fetch` to use local refs only).
2. Branch resolution after fetch:
   - Local branch exists → attach it to the new worktree.
   - Only `refs/remotes/origin/<branch>` exists → create a tracking branch.
   - Neither exists → create a new branch from `base` with `--no-track`.
3. Default `base` is the **primary checkout's current branch** (falling back to `HEAD` when detached). Pass a second argument to override.
4. Fails immediately without overwriting if the directory already exists, the branch is already checked out, the branch name is invalid, or `.worktrees/` is not gitignored.
5. Refuses to create a worktree from inside a linked worktree (must run from the primary checkout).
6. Copies gitignored `.env*` and `.dev.vars` files from the primary checkout (excluding `.env.example`, `node_modules`, `.worktrees`, and `.scratch`) without overwriting existing target files.
7. Does not run `pnpm install`, start core/Host daemon, or touch other worktrees.

After creation, install dependencies (`pnpm install --frozen-lockfile`) and verify with `pnpm check`.

## Listing & Inspecting Worktrees

```sh
bash .agents/skills/worktree/worktree-manager.sh list
git worktree list --porcelain
git -C <path> status --short --branch
git -C <path> rev-parse --show-toplevel
```

- The first entry of `git worktree list` is the primary checkout; the rest are linked worktrees (whose `.git` is a file, not a directory).
- Normalize paths with `cd <path> && pwd -P` before comparing (`/var` vs `/private/var` on macOS).
- Stop and confirm ownership before removing or resetting unfamiliar checkouts.

## Processes Left Behind

Run this in a linked worktree before you report work as done or remove the worktree:

```sh
bash .agents/skills/worktree/worktree-manager.sh processes
```

It lists shells, Metro, Host daemons, and other processes that still run there, and exits 1 when there are any. Stop the ones that you started. While one lives, `hc wait` reports your session as working.

## Parallel Development Across Worktrees (`pnpm dev`)

After running `pnpm install` inside a worktree, run `pnpm dev` from its root. Each worktree runs its own Host daemon and Vite HMR server. By default `pnpm dev` connects to the developer's daily `herdr-core` (`default` session); **agents starting dev instances must pass `--dev-core`** to connect to the shared development core (`sigo-dev` under `~/.sigo-dev`) rather than touching the daily core:

```sh
pnpm dev                    # connects to daily core (errors if not running) and opens browser
pnpm dev --dev-core         # connects to shared dev core, starting it if needed (use for agents)
pnpm dev --isolated         # starts a disposable isolated core and tears it down on exit
pnpm dev --core <socket>    # connects to an explicit core socket without stopping it on exit
pnpm dev --no-open          # prints the local-owner URL without launching a browser
pnpm dev:core status        # inspects shared dev core status and active instances
pnpm dev:core stop          # stops the shared dev core
```

- Per-worktree state lives in `.scratch/dev/state` (gitignored), giving each worktree independent access state, inbox marks, local credentials, and single-instance locks.
- Vite picks the first free port starting at `5173`, Host daemon uses an OS-assigned port, and local-owner cookie names include a hash of the state directory so multiple instances coexist in one browser without logging each other out.
- Ctrl+C stops only that instance's Host daemon, Vite, and (if `--isolated`) isolated core.
- For Workspace work without a core, use `pnpm dev:workspace` ([run-workspaces](../run-workspaces/SKILL.md)).
- Formal acceptance verification still uses a fresh isolated core per `verify-web` / `verify-desktop`, not `--dev-core`.

### Signed-in Desktop for agents (`pnpm dev:desktop --agent`)

Agents that need a signed-in Desktop in a worktree use a personal access token instead of browser OAuth:

```sh
# Once per worktree: put a token from Settings -> Personal access tokens into the gitignored .env.local
printf 'SIGO_TOKEN=%s\n' "<token>" >> .env.local        # never commit or echo the token
pnpm dev:desktop --agent --dev-core
# ... READY service=https://api.staging.sigo.sh account=<account-id> cdp=http://127.0.0.1:<port>
```

- Wait for the single `READY` line; Desktop runs natively (`apps/desktop`) with embedded Web surface on `sigo-app://web/`.
- Service defaults to staging; set `SIGO_SERVICE_ORIGIN` (shell or `.env.local`; the shell wins) to target another Service, such as a local Miniflare Service.
- Each worktree has its own state dir (`.scratch/dev/state`), so its own Environment id and key, and it appears in "My computers" as a separate computer named `<computer name> (<worktree directory>)`, `(main)` for the primary checkout. Settings > Devices lists it under `Development`; release builds show it nowhere else.
- The token stays in the Desktop main-process memory: it is not written to the session file, logs, or the `READY` line, and Host daemon, Vite, and the renderer never receive it. Revoke it in Settings when done.
- A missing, malformed, or rejected token prints an `ERROR` line and the command exits non-zero; a token expiring within 7 days prints a `WARN` line before `READY`.
- Packaged Sigo ignores `--agent` and `SIGO_TOKEN`.
- `worktree-manager.sh remove` unlinks this computer from the account before deleting the worktree (see Removing a Worktree), so repeated agent worktrees do not fill the account's computer quota.

## Removing a Worktree

```sh
# Remove directory only (rejects dirty trees; preserves branch)
bash .agents/skills/worktree/worktree-manager.sh remove feat/login

# Discard uncommitted changes only when explicitly confirmed
bash .agents/skills/worktree/worktree-manager.sh remove feat/login --force

# Also delete the branch if already merged (`git branch -d`)
bash .agents/skills/worktree/worktree-manager.sh remove feat/login --with-branch
```

Safety rules:

- Accepts only registered linked worktrees under `.worktrees/`; always rejects the primary checkout and paths outside `.worktrees/`.
- Rejects uncommitted or untracked changes by default (`git status --porcelain`).
- Unlinks the worktree's computer before deleting it (see below).
- Moves the directory into `.worktrees/.trash/` first, runs `git worktree prune`, and deletes asynchronously in the background (any interrupted cleanup is cleared by `prune`).
- Never kills processes automatically; find them with `processes` and stop only the ones you started.

### Computer unlink on removal

A worktree that ran `pnpm dev:desktop --agent` is linked as its own computer. Before moving the directory, `remove` reads the Environment id and account link from `<worktree>/.scratch/dev/state` and sends `DELETE /v1/account/environments/<id>` with `If-Match` (the link ETag) and `SIGO_TOKEN` from the worktree's `.env.local` (the shell wins). Removal always proceeds; the script prints one line:

| Line                                                                   | Meaning                                                                                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `Unlinked computer <id> on <service>.`                                 | The computer left "My computers"                                                                                    |
| `Skipped computer unlink: no SIGO_TOKEN ...`                           | No token in `.env.local` or the shell; no request was sent                                                          |
| `Skipped computer unlink: this worktree never linked a computer.`      | No dev state or no account link (never ran `--agent`, or already unlinked)                                          |
| `Skipped computer unlink: the computer is no longer linked ...`        | Already removed on the Service (or DELETE returned 404)                                                             |
| `Skipped computer unlink: SIGO_TOKEN belongs to another account ...`   | Token and link disagree; nothing was deleted                                                                        |
| `Warning: could not unlink computer <id> on <service> (<reason>). ...` | Network failure, rejected token, rate limit (429), or Service error: remove it manually in Settings -> My computers |

- The token is never printed. The helper is `tooling/dev/src/worktree-unlink.ts`; it runs from the checkout that holds the script (falling back to the removed worktree) and needs `pnpm install` there, otherwise unlink is skipped with a notice.
- The helper never creates dev state: a worktree without `.scratch/dev/state/environment.sqlite` is skipped without any request.

## Pruning Stale Records

```sh
bash .agents/skills/worktree/worktree-manager.sh prune
```

Cleans stale git worktree metadata and empties `.worktrees/.trash/` without touching active checkouts.

## Troubleshooting

| Symptom                                | Resolution                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| Directory already exists               | Run `list`; clean up via `remove` instead of overwriting                              |
| Branch already checked out             | Work in the existing checkout or choose another branch name                           |
| Inside a linked worktree               | Switch to the primary checkout before running `create`                                |
| `.worktrees/` is not gitignored        | Verify root `.gitignore` includes `.worktrees/`; never force-add worktrees            |
| Not a registered worktree              | Run `prune` and verify ownership of any leftover directory manually                   |
| Removal rejected (uncommitted changes) | Commit via the `commit` skill or confirm before passing `--force`                     |
| Worktree is locked                     | Confirm no active process/session before unlocking (`git worktree unlock`)            |
| Missing `.env*` files                  | Check whether `--no-env` was passed or whether ignored `.env*` exists in primary root |

## Design Notes

- **No git/tool hooks**: this repository does not intercept raw `git worktree add`; use `list` to inspect all worktrees.
- **Fail closed on fetch**: `create` fails if `git fetch origin` fails so stale remote refs are never used silently (pass `--no-fetch` intentionally for offline work).
- **No automatic `.gitignore` mutation**: the script errors if `.worktrees/` is not ignored instead of editing repository files.
