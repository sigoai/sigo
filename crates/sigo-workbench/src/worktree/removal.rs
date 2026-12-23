//! `WorktreeService/RemoveWorktree`: deletes the folder of the linked worktree a Space works in.
//! Git decides what a linked worktree is; the main checkout and unknown folders always stay.

use super::{
    GIT_ADD_TIMEOUT, GIT_READ_TIMEOUT, Path, RemoveWorktreeRequest, RemoveWorktreeResponse,
    StatusCode, Trailer, Value, WorktreeManager, WorktreeRemovalRefusal, canonicalize_path, codes,
    collect_space_terminals, git_location, git_worktree_list, read_git_catalog, read_layout_doc,
    repository_filter_overrides, run_hardened_git, space_places, validate_id, validate_path,
};

/// What removing the checkout of one Space means, before anything changes.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct WorktreeRemoval {
    pub(super) main: String,
    pub(super) path: String,
    pub(super) branch: String,
    pub(super) changed_files: u32,
    pub(super) refusal: WorktreeRemovalRefusal,
}

impl WorktreeRemoval {
    fn refused(refusal: WorktreeRemovalRefusal) -> Self {
        Self {
            refusal,
            ..Self::default()
        }
    }

    fn into_response(self, removed: bool) -> RemoveWorktreeResponse {
        RemoveWorktreeResponse {
            removed,
            path: self.path,
            branch: self.branch,
            changed_files: self.changed_files,
            refusal: self.refusal as i32,
        }
    }
}

fn unreadable() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        codes::WORKTREE_CATALOG_UNAVAILABLE,
        "Git could not read this folder.",
    )
}

/// Reads what Git says about the checkout around `place`. `other_places` are the folders of the
/// other Spaces.
pub(super) async fn plan_worktree_removal(
    place: &str,
    other_places: &[&str],
) -> Result<WorktreeRemoval, Trailer> {
    if !Path::new(place).is_dir() {
        return Ok(WorktreeRemoval::refused(WorktreeRemovalRefusal::NoFolder));
    }
    let Some(source) = git_location(place).await.map_err(|()| unreadable())? else {
        return Ok(WorktreeRemoval::refused(
            WorktreeRemovalRefusal::NotWorktree,
        ));
    };
    let catalog = read_git_catalog(&source).await.map_err(|()| unreadable())?;
    let Some(entry) = catalog.checkouts.iter().find(|c| c.path == source.checkout) else {
        return Ok(WorktreeRemoval::refused(
            WorktreeRemovalRefusal::NotWorktree,
        ));
    };
    let shared = other_places.iter().any(|other| {
        canonicalize_path(other).is_ok_and(|other| Path::new(&other).starts_with(&entry.path))
    });
    let refusal = if catalog.main == entry.path {
        WorktreeRemovalRefusal::MainCheckout
    } else if entry.locked {
        WorktreeRemovalRefusal::Locked
    } else if shared {
        WorktreeRemovalRefusal::Shared
    } else {
        WorktreeRemovalRefusal::Unspecified
    };
    Ok(WorktreeRemoval {
        changed_files: changed_files(&entry.path).await?,
        path: entry.path.clone(),
        branch: entry.branch.clone().unwrap_or_default(),
        refusal,
        main: catalog.main,
    })
}

async fn changed_files(checkout: &str) -> Result<u32, Trailer> {
    let mut args = repository_filter_overrides(checkout)
        .await
        .ok_or_else(unreadable)?;
    args.extend(
        [
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ]
        .map(str::to_owned),
    );
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run_hardened_git(&args, checkout, GIT_READ_TIMEOUT)
        .await
        .ok()
        .filter(|out| out.ok)
        .ok_or_else(unreadable)?;
    let count = out.stdout.split('\0').filter(|line| !line.is_empty());
    Ok(u32::try_from(count.count()).unwrap_or(u32::MAX))
}

/// Deletes the planned worktree. Without `discard_changes` Git checks once more by itself that
/// nothing would be lost.
pub(super) async fn delete_worktree(
    removal: &WorktreeRemoval,
    discard_changes: bool,
) -> Result<(), Trailer> {
    let mut args = repository_filter_overrides(&removal.path)
        .await
        .ok_or_else(unreadable)?;
    args.extend(["worktree", "remove"].map(str::to_owned));
    if discard_changes {
        args.push("--force".to_owned());
    }
    args.extend(["--".to_owned(), removal.path.clone()]);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let Ok(out) = run_hardened_git(&args, &removal.main, GIT_ADD_TIMEOUT).await else {
        return Err(Trailer::error(
            StatusCode::Unavailable,
            codes::OUTCOME_UNKNOWN,
            "Git did not finish in time. Look at the folder before you try again.",
        ));
    };
    if out.ok {
        return Ok(());
    }
    // A program that still runs there can write a file while Git deletes the folder. Git then
    // reports an error, but it has already let the worktree go.
    let listed = git_worktree_list(&removal.main).await;
    if listed.is_ok_and(|entries| {
        !entries
            .iter()
            .any(|entry| canonicalize_path(&entry.path).is_ok_and(|path| path == removal.path))
    }) {
        return Ok(());
    }
    let said = out.stderr.lines().next().unwrap_or_default();
    let said = said
        .trim_start_matches("fatal: ")
        .trim_start_matches("error: ");
    Err(Trailer::error(
        StatusCode::FailedPrecondition,
        codes::FAILED,
        format!("Git did not remove it: {said}"),
    ))
}

impl WorktreeManager {
    /// Handles `WorktreeService/RemoveWorktree`.
    pub async fn remove_worktree(
        &self,
        req: RemoveWorktreeRequest,
        may_control: bool,
    ) -> Result<RemoveWorktreeResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        validate_id(&req.space_id, "space_id")?;
        if let Some(path) = &req.expected_path {
            validate_path(path, "expected_path")?;
        }
        if !req.check_only && !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::CONTROL_DENIED,
                "Control permission is required to remove a worktree.",
            ));
        }
        let Some((_, session)) = self.streams.find_core_session(&req.core_id).await else {
            for (_, _, session) in self.streams.live_core_sessions().await {
                if let Ok(list) = session.machine_list().await
                    && crate::layout::select_machine_by_id(&list.machines, &req.core_id).is_some()
                {
                    return Ok(
                        WorktreeRemoval::refused(WorktreeRemovalRefusal::RemoteMachine)
                            .into_response(false),
                    );
                }
            }
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        // Opening and removing worktrees of one core take turns.
        let lock = self.core_enter_lock(&req.core_id).await;
        let _guard = lock.lock().await;

        let snapshot = read_layout_doc(&session).await.map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::WORKTREE_CATALOG_UNAVAILABLE,
                "Could not read layout document.",
            )
        })?;
        let space = snapshot
            .value
            .as_ref()
            .and_then(|doc| doc.get("spaces")?.as_array())
            .into_iter()
            .flatten()
            .find(|space| space.get("id").and_then(Value::as_str) == Some(&req.space_id));
        let Some(space) = space else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::NOT_FOUND,
                "This Space is no longer open.",
            ));
        };
        // `box/t1` runs on the machine `box`, so its folder says nothing about this disk.
        if collect_space_terminals(space)
            .iter()
            .any(|address| address.contains('/'))
        {
            return Ok(
                WorktreeRemoval::refused(WorktreeRemovalRefusal::RemoteMachine)
                    .into_response(false),
            );
        }

        let cwds = self.collect_terminal_cwds(&req.core_id, &session).await;
        let places = space_places(snapshot.value.as_ref(), &cwds);
        let Some(place) = places.get(&req.space_id) else {
            return Ok(
                WorktreeRemoval::refused(WorktreeRemovalRefusal::NoFolder).into_response(false)
            );
        };
        let others: Vec<&str> = places
            .iter()
            .filter(|(id, _)| **id != req.space_id)
            .map(|(_, place)| place.as_str())
            .collect();
        let mut removal = plan_worktree_removal(place, &others).await?;
        if req
            .expected_path
            .as_ref()
            .is_some_and(|expected| *expected != removal.path)
        {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::WORKTREE_SOURCE_CHANGED,
                "This Space works in another folder now. Look again before you remove it.",
            ));
        }
        if req.check_only || removal.refusal != WorktreeRemovalRefusal::Unspecified {
            return Ok(removal.into_response(false));
        }
        if removal.changed_files > 0 && !req.discard_changes {
            removal.refusal = WorktreeRemovalRefusal::ChangedFiles;
            return Ok(removal.into_response(false));
        }
        delete_worktree(&removal, req.discard_changes).await?;
        Ok(removal.into_response(true))
    }
}
