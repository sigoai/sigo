---
status: accepted (working-tree status and diffs revised by ADR-0038: the Files context runs `git status` on demand; repository projection itself stays ref-only)
---

# Repository Projection Computed by the Environment Using Read-Only Git, Outside Core

The `Main` design board displays branch name, worktree count, and commits behind upstream in the Projects sidebar, plus worktree and branch in the status bar and pane subtitles. Previously, Sigo had no Git data at all. A Project is a core layout unit and is not permanently bound to a repository (see "Project repository" in [GLOSSARY.md](../../GLOSSARY.md)). Starting in SIGO-198, the sidebar lists only real Projects grouped by their actual checkout—nesting linked-worktree Projects under their repository's first main-checkout Project instead of listing bare worktrees on disk.

## Decision

- **Computed on the environment, not in `herdr-core`**: core manages terminal lifecycles and knows nothing about Git. Repository projection runs in a single React-free implementation on the environment side (in Companion, shared by Desktop under ADR-0014), delivered alongside layout projections and forwarded over the relay to trusted devices.
- **Derived, never stored**: a Project's repository is derived from its first terminal with a readable `cwd` (falling back to the Project's `folder`, its first terminal's initial working directory). When the terminal changes directory, the projection updates automatically. Users never manually bind a Project to a repository because static bindings drift from reality. Starting in SIGO-198, multi-pane `cwd` voting was replaced by this first-terminal rule so linked-worktree Projects group accurately under their own checkout.
- **Two-layer projection (repository + checkout)**: `commonDir` identifies the repository (Git common directory), `checkout` describes the Project's actual checkout (path, branch, short SHA, commits behind, whether it is a linked worktree), and `worktrees` lists all worktrees of the repository. The sidebar groups by `(target core, commonDir)` and shows `checkout.branch` and `checkout.behind`.
- **Cheap, read-only Git commands only**: `git rev-parse --show-toplevel --git-common-dir`, `git worktree list --porcelain`, `git rev-list --count HEAD..@{upstream}`, and `git symbolic-ref --short HEAD`. Never run `git status` (slow on large repos and triggers `fsmonitor`) and never `git fetch` (avoids network traffic and credential prompts).
- **Hardened against malicious repo configs**: because `.git/config` is attacker-controlled, every invocation passes `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c diff.external= -c core.pager=cat`, sets `GIT_OPTIONAL_LOCKS=0` and `GIT_TERMINAL_PROMPT=0`, invokes `execFile` directly (never a shell), and restricts itself to the subcommands above (which do not run `textconv` or external diffs). Every invocation has a timeout, and failures yield an empty projection without disrupting the UI.
- **Event-driven, not polled**: watch each worktree's `HEAD` plus `refs/` and `packed-refs` under the common directory, recomputing after debounce and on terminal `cwd` changes.
- **No agent-status aggregation in the sidebar**: repository projections carry only checkout/branch metadata; agents needing attention remain aggregated in Inbox.

## Considered options

- **Put Git projection inside `herdr-core`**: core knows terminal `cwd`, but Git is not terminal lifecycle and core is an independent project. Rejected.
- **Keep majority voting across pane `cwd`s**: unstable when a Project holds terminals in both main and linked worktrees, and cannot report each Project's own checkout branch/behind count. Replaced in SIGO-198.
- **Run `git status` for dirty file counts**: slow, exposes `fsmonitor`/hook attack surfaces, and not needed by the design. Rejected.
- **Periodic `git fetch` for fresher behind counts**: triggers network traffic, credential prompts, and silent ref mutation. Behind counts intentionally reflect local tracking refs as of the user's last fetch.

## Consequences

- Behind counts can be stale and represent locally known tracking refs rather than real-time remote state.
- Linked-worktree behind counts are computed and cached per checkout, recomputing when `HEAD`, refs, or worktrees change.
- One new environment-side projector runs inside Companion (hosted by Desktop under ADR-0014), taking terminal `cwd`s and Project `folder`s from core's terminal catalog and shared layout.
- Currently Git-only; future VCS support (such as `jj`) can plug into the same component without changing the projection shape.
