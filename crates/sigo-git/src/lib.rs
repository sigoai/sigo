//! Scoped Git commands for Files, Workbench, Explainers and the Runtime.

mod files_root;
mod git_support;

pub use files_root::{ResolvedFilesRootPath, resolve_local_root_path};
pub use git_support::{
    CONFIG_LISTING_ARGS, GitArgsError, GitReadScope, GitRunOutcome, NO_FETCH_ENV, SnapshotError,
    SnapshotLimits, TreeState, UNSCOPED_CONFIG_LISTING_ARGS, WorktreeSnapshot,
    build_hardened_readonly_git_args, is_on_a_branch, put_on_a_branch, reads_file_content,
    repository_command_overrides, restore_worktree, run_readonly_git_full, run_scoped_readonly_git,
    run_worktree_git, snapshot_worktree,
};
