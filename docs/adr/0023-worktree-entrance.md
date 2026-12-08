---
status: accepted
---

# Worktree Entrance: List Real Checkouts, Enter Existing Projects, or Create New Ones on Demand

SIGO-195 restricted the Projects sidebar to real, openable Projects and moved "open existing worktree" and "create new worktree" into a dedicated control. After SIGO-198 grouped Projects by checkout and removed bare on-disk worktrees from the sidebar, users needed a direct way to jump to or create Projects for worktrees of the current Project's repository.

## Decision

- **Located in each computer group header**: each computer header in the Projects section adds a worktree button next to `+` (branch icon, accessible name "Open or create worktree"), sharing one picker dialog across Web and Electron. Enabled whenever the group has at least one Project; if the current Project is not in a Git repository, the dialog explains why without browsing arbitrary directories.
- **Lists only checkouts of the current Project's repository**: reads `repositories[space].worktrees` (from `git worktree list`), showing the main checkout first followed by linked worktrees with directory name, branch/short SHA, and absolute path. Checkouts that already have a Project show an "Open · <Project name>" indicator; other repositories and arbitrary directories are never listed.
- **Selecting a checkout with an existing Project navigates directly without starting a new shell**: matches by `(target core, checkout path)` in the repository projection, switches to that Project, and focuses its first tab's first pane without restarting or spawning terminals.
- **Selecting a checkout without a Project creates one there**: sends a single `create-terminal` intent (`space` placement, `worktree` set to that checkout path, no `folder`). The environment `stat`-verifies that the directory still exists—rejecting deleted directories with a clear error instead of falling back to the home directory or creating a bogus Project—writes the actual `cwd` to `Space.folder`, and focuses the new Project's first terminal.
- **Creating a new worktree starts from the current Project's checkout**: reuses the worktree form from New Terminal (name required; branch defaults to name), setting both `folder` and `worktree` to the current Project's checkout plus `newWorktree`. The environment creates `<repo-name>.worktrees/<name>` next to the repo and launches the first shell inside it.
- **Retry-safe with worktree reuse**: invalid names/branches are caught client-side; name/branch collisions, git errors, and shell launch errors display in a dialog Alert. Retrying the same gesture reuses the same creation ID and reuses an already-created matching worktree so a successful retry leaves exactly one Project and one shell.
- **Grouping and order follow SIGO-198**: because the new Project's first terminal starts in the new worktree, the sidebar automatically nests it under the repository's first main-checkout Project and writes the converged order back to the shared layout.

## Tab bar Create menu

SIGO-443 adds two explicit worktree actions to the shared Web and Electron Tab bar Create menu. The sidebar entrance keeps its combined picker and form.

- **New worktree** accepts a branch name. Git validates it and previews the action on the captured target. A new branch starts at the captured Project checkout's HEAD. An existing local branch retains its commit. A checked-out branch offers to open its checkout. The worktree directory is next to the main checkout, within `<repo-name>.worktrees`; the branch name forms one path component with slashes replaced by plus signs. Existing directories and symlinks are treated as conflicts.
- **Open worktree** shows verified checkouts of the captured repository. The current checkout comes first, followed by recent visits and then stable path order. The filter matches branch names, detached short commits, directory names, and paths. Arrow keys and Enter select and open from the filter.
- Both actions verify the source repository and chosen checkout on the target before entering. Entry matches the target core and checkout path, restores the last available Tab of an existing Project, or falls back to its first Tab. A checkout without a Project gets one Project and its first shell. Creation and entry share checkout identity so concurrent requests and retries converge.
- The dialogs keep input and report errors in place. Escape restores focus to the Create button. Success hands focus to the opened Tab only if the originating scene is still current.
- The Create menu distinguishes a repository check in progress, a failed check, and a confirmed non-Git Project. Only a confirmed non-Git Project disables both worktree actions.

## Considered options

- **Keep bare on-disk worktree sub-rows in the sidebar**: violates "sidebar lists only real Projects." Rejected.
- **Put the entrance in a global menu scanning the home directory**: ambiguous across multiple computers/cores and bypasses the current Project's checkout. Rejected.
- **Create the worktree directory first and make the user create a Project separately**: extra friction compared to Herdr App. Rejected.
- **Open a second shell on a checkout that already has a Project**: leaves duplicate shells for one checkout. Rejected.

## Consequences

- Depends on `commonDir`, `checkout.path`, and `worktrees` from repository projection; older environments without those fields report "Not in a Git repository" rather than falling back to directory browsing.
- `create-terminal`'s `space` placement can combine `folder`, `worktree`, and `newWorktree` (all optional on the wire, preserving compatibility).
- `prunable` entries in `git worktree list` (deleted directories) are dropped during projection so deleted checkouts do not reappear.
- Retries never delete a created worktree (worktree deletion remains out of scope); reopening the picker shows it as an available checkout to create a Project in one click.
- The sidebar picker uses standard primitives and is recorded as a deviation in `docs/design/manifest.json` (SIGO-199). The Tab bar dialogs are specified in `docs/design/DeskWorktrees.dc.html`.
