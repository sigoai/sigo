# Worktree entrance: open the current repo's checkouts from the machine group header

## Background

After SIGO-198 the sidebar lists only the real Projects in the shared layout, grouped by the checkout where each Project actually lives. Worktrees on disk that have no Project are no longer drawn as child rows. Users still need entries for "open an existing worktree" and "create a new worktree", and these entries must be anchored to the current Project's repo. They must not guess the repo or open arbitrary directories.

## Decision

- Each machine group header has a branch icon button beside "+", with the accessible name "Open or create worktree". Web and Electron open the same dialog.
- The dialog body is a list of checkout rows in the order of `git worktree list`: directory name, branch (a detached HEAD uses the short commit id), and absolute path. The main checkout is marked "Main checkout". Rows that already have a Project show "Open · Project name" on the right.
- Clicking a row for an existing Project goes straight into that Project, and focus goes to the first pane of its first tab. No new shell is opened.
- Clicking a row without a Project creates a Project in one step for that checkout directory. The login shell's actual cwd is this directory.
- "Create new worktree" at the bottom of the dialog expands to the same name/branch form as creating a terminal. It explains that the worktree is created from the current checkout's HEAD in a `.worktrees` directory next to the repo. The submit button reads "Create and open". Once created, go straight into the new Project.
- When the current Project is not inside a Git repository, the dialog shows only the reason and no checkout list. While loading, or when there is no Project, the group header button is disabled.
- Errors are shown uniformly in a destructive Alert inside the dialog: invalid name or branch, a directory or branch with the same name, a git failure, or a shell startup failure. Input is kept so the user can retry.

## Rationale

- The entry sits right on the machine group. The target repo and core are determined by the current Project, so no extra path picker is needed.
- "An existing Project opens directly" reuses the shared layout and sidebar navigation without creating a second shell. "No Project creates one for this directory" lets real checkouts on disk be picked up directly.
- Creating a worktree reuses the generation path and shared grouping from ADR-0008, so the new Project is immediately indented by its checkout. Herdr App / rodeo open the same document.

## Superseded old decisions

- The on-disk worktree child rows under a sidebar Project row (removed by SIGO-198, ADR-0022): those rows might have no Project and could not be opened. They are replaced by an explicit entry.

## Check rules

- The worktree dialog must list only the `worktrees` in the current Project's repo projection. It must not create entries for arbitrary directories.
- Clicking a checkout that already has a Project must not send `create-terminal`. Verify with the test core's terminal count and `runs`.
- The create-worktree request must carry the current checkout's `folder` / `worktree` base. A retry reuses the same creation id. On success there is exactly one target Project and one first shell.
- When entering an existing Project, first switch to the tab that contains the target pane, then focus it. The focus request must be cleared once it is fulfilled. `prunable` checkouts must not appear in the list. If a deleted directory is selected, only report an error and do not create a Project.

## Tab bar actions (SIGO-443)

The Tab bar Create menu opens the Compact New worktree and Open worktree dialogs directly. Each starts with focus in its single input. New worktree previews the checkout path and Git action. Open worktree puts the current checkout first, then orders the rest by recent visits with a stable fallback. The filter keeps focus while arrow keys move selection, and the status beneath the results describes what Enter will do. Cancel or Esc returns to the Create button. A successful action focuses the restored or newly created Tab unless another scene has taken over.
