---
status: accepted
---

# Creating Terminals: Same Permission as Taking Control, Launched via Core `run`

The `DeskNewTerminal` design board requires Sigo to ask core to launch a new terminal—choosing computer, Space, worktree (or creating a new worktree), command, task name, and placement. Mobile boards (`AndroidInbox` FAB) have the same requirement. Previously, Sigo could only view and take control of existing terminals, and every layout intent required an existing terminal address.

## Decision

- **Same permission as taking control**: any device authorized to take control of terminals on an environment (a trusted device or local owner) can create new terminals. Taking control already permits running arbitrary shell commands, so launching a new terminal does not expand privilege; no separate permission tier or "allow creating terminals" toggle is added. Access checks both with the same predicate. Relayed create requests are end-to-end encrypted and verified solely by the environment.
- **Launch via core `run`, never by typing into an existing shell**: core already supports `run` (`argv`, `cwd`, `name`, `labels`, preserving exit code on exit). The environment launches commands wrapped as `[$SHELL, "-l", "-c", <command>]` so they inherit the user's login shell `PATH`, or launches a bare login shell when "shell" is selected. Agent presets (`claude` / `codex` / `opencode`) simply prefill command text rather than introducing a separate execution channel. Exit codes belong directly to the terminal (powering `DeskStatePanes`'s exit-code and rerun UI), and terminal names and Space ownership are written into labels.
- **Working directory chosen only from environment-offered options**: `cwd` must be one of the worktrees of the Space's repository ([ADR-0009](./0009-repository-projection.md)), or the environment user's home directory if the Space is not in a repository. Clients send a worktree identifier rather than an arbitrary path, and the environment resolves it. (Revised for new Spaces in SIGO-197—see protocol change below.)
- **Environment creates new worktrees at a deterministic path**: `git worktree add` runs only on the Space's repository, always creating `<repo-parent>/<repo-name>.worktrees/<name>` outside the repository so it never appears as untracked files. Names follow core's terminal-name charset (`a-z 0-9 - _`, 1–32 chars); branch names are validated with `git check-ref-format --branch` and branched from `HEAD`, using the hardened git flags from ADR-0009.
- **Create and place in one atomic request**: a single `create-terminal` intent carries both terminal parameters and placement (new tab, split right, split down). The environment runs first and then writes layout; if writing layout fails, it kills the newly created terminal so no orphan terminals remain.
- **Direct splits and direct tabs inherit current working directory**: Split shortcuts (`Cmd+D` / `Cmd+Shift+D`), toolbar split buttons, and the Desktop new-tab shortcut (`Cmd+T` / `Ctrl+Shift+T`) open a login shell directly. The tab bar `+` on Desktop and Web opens the Create menu. Its **Terminal** action uses the same new-tab flow, and **New space** uses the one-step Space creation flow. `split-current-directory` inspects the target pane's source terminal on the environment, preferring its foreground process's `cwd` and falling back to the target machine's home directory. `tab-current-directory` appends an unnamed tab to the target Space, preferring the focused pane terminal's foreground `cwd`, falling back to the Space's repository checkout or directory, and finally to the target machine's home directory. Older environments reject these placements cleanly with `400`; the **New terminal** dialog remains available via the sidebar `+` button, Command Palette, and Desktop menu to pick target computer/Space/worktree, command, task name, and placement.
- **No transitional picker**: do not ship a temporary "`+` pick an existing terminal" intermediate flow before this lands.

## Considered options

- **Type commands into a fresh shell**: easier to implement, but exit codes belong to the shell rather than the program, breaking exit status and rerun. Rejected.
- **Separate "can create terminals" permission**: adds an always-on switch with no security benefit beyond takeover. Rejected.
- **Accept arbitrary `cwd` paths from clients**: flexible, but unnecessarily widens the relayed request surface. Rejected.

## Consequences

- `create-terminal` enters the `layout` contract shared across all three platforms; mobile only needs to add UI.
- Creating a worktree adds a sibling directory next to the repo; worktree deletion is out of scope. If terminal launch or layout write fails after creating the worktree, the directory and branch remain and a retry of the same creation reuses them.
- `git worktree add` and `git worktree remove` are the only git commands that check out or delete files. (Amended by SIGO-1324: [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md) snapshots a worktree. That writes objects and one ref below `refs/sigo/`, through an index file of its own, and leaves `HEAD`, branches, reflogs, the index and files as they are. Only `snapshot_worktree` in `sigo-git` does it. Amended by SIGO-1320: `put_on_a_branch` in `sigo-git` puts an accepted snapshot on a new local branch. That writes at most one commit and one branch that did not exist, and touches no `HEAD`, index, file or other branch. `restore_worktree` in `sigo-git` makes a snapshot a worktree again: it runs `git worktree add` on the snapshot and then moves the detached `HEAD` of that new worktree to the commit the snapshot was taken on. It writes nowhere else.) Beyond ADR-0009's hardening flags, each of them clears repo-local/worktree filter drivers and disables recursive submodules and auto-gc, while keeping global user filters (such as `git-lfs`) intact.

## Protocol change: removing `create-space` / `create-tab` (SIGO-111, recorded in SIGO-97)

- Before `create-terminal`, creating a Space or tab placed an existing terminal via `create-space` / `create-tab`. Starting in SIGO-111, both go through `create-terminal`, and those two intents are removed from the layout contract.
- Rather than keeping a compatibility shim, environments return `400 unsupported_intent` (distinct from malformed `400 invalid_request`) so older clients and diagnostics can distinguish protocol evolution from bad payloads.
- On layout version conflicts, `create-terminal` retries placement against the latest document a bounded number of times while the target still exists; only if the target disappears, retries exhaust, or writing fails does it reclaim the new terminal using an independent timeout.
- Starting in SIGO-197, `create-terminal` for a new Space may include `folder` (the focused terminal's actual `cwd` on the target machine), which the environment validates as an existing directory before using—relaxing the earlier no-path restriction while keeping worktree identifiers resolved by the environment. New terminals also carry shared `herdr.space` / `herdr.tab` labels (see [ADR-0021](./0021-one-step-space-and-terminal-lifecycle.md)).
