use super::{
    HashMap, Path, PathBuf, Serialize, UNIX_EPOCH, Value, canonicalize_path, checkout_worktree, fs,
    git_behind_count, git_has_local_branch, git_location, git_short_head, git_symbolic_branch,
    git_valid_branch, git_worktree_list, same_root_or_canonical, short_sha, space_places,
};

// ---------------------------------------------------------------------------
// Public helpers shared with `layout.rs` (hardened repo projection & worktree creation)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub(super) struct ProjectedRepoWorktree {
    path: String,
    branch: Option<String>,
    head: Option<String>,
}

#[derive(Serialize)]
pub(super) struct ProjectedRepoCheckout {
    path: String,
    branch: Option<String>,
    head: Option<String>,
    behind: Option<u64>,
    linked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectedRepository {
    common_dir: String,
    branch: Option<String>,
    head: Option<String>,
    behind: Option<u64>,
    worktrees: Vec<ProjectedRepoWorktree>,
    checkout: ProjectedRepoCheckout,
}

pub(super) type GitMetadataToken = (String, u128, u64);

pub(super) type SpaceRepositoryFingerprint = Vec<(String, String, Vec<GitMetadataToken>)>;

/// Computes a lightweight `.git` metadata fingerprint for all Spaces in `doc` using only
/// filesystem `stat()`/`read_to_string()` calls (zero `git` subprocesses).
///
/// Used by `LayoutService/WatchLayout` to skip redundant `git worktree list` polls when neither
/// Space places nor repository `.git` metadata changed, preventing idle subprocess churn and
/// matching the TS watcher's `.git`-triggered recomputation semantics.
pub(crate) fn space_repositories_fingerprint(
    doc: Option<&Value>,
    terminal_cwds: &HashMap<String, String>,
) -> SpaceRepositoryFingerprint {
    let Some(spaces) = doc.and_then(|d| d.get("spaces")).and_then(Value::as_array) else {
        return Vec::new();
    };
    let places = space_places(doc, terminal_cwds);
    let mut entries = Vec::with_capacity(spaces.len());
    for space in spaces {
        let Some(space_id) = space.get("id").and_then(Value::as_str) else {
            continue;
        };
        let place = places.get(space_id).cloned().unwrap_or_default();
        let meta = if place.is_empty() {
            Vec::new()
        } else {
            git_metadata_fingerprint(Path::new(&place))
        };
        entries.push((space_id.to_owned(), place, meta));
    }
    entries
}

pub(super) fn stat_token(path: &Path) -> Option<(u128, u64)> {
    let meta = fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    Some((mtime, meta.len()))
}

pub(super) fn resolve_git_dirs_fast(place: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut cur = Some(place);
    while let Some(dir) = cur {
        let dot_git = dir.join(".git");
        if let Ok(meta) = fs::metadata(&dot_git) {
            if meta.is_dir() {
                return Some((dot_git.clone(), dot_git));
            }
            if meta.is_file()
                && let Ok(content) = fs::read_to_string(&dot_git)
                && let Some(raw) = content
                    .lines()
                    .next()
                    .and_then(|line| line.strip_prefix("gitdir:"))
            {
                let target = raw.trim();
                let git_dir = if Path::new(target).is_absolute() {
                    PathBuf::from(target)
                } else {
                    dir.join(target)
                };
                let common_dir = fs::read_to_string(git_dir.join("commondir"))
                    .ok()
                    .map_or_else(
                        || git_dir.clone(),
                        |c| {
                            let trimmed = c.trim();
                            if Path::new(trimmed).is_absolute() {
                                PathBuf::from(trimmed)
                            } else {
                                git_dir.join(trimmed)
                            }
                        },
                    );
                return Some((git_dir, common_dir));
            }
        }
        cur = dir.parent();
    }
    None
}

pub(super) fn record_stat(out: &mut Vec<GitMetadataToken>, label: String, path: &Path) {
    if let Some((mtime, len)) = stat_token(path) {
        out.push((label, mtime, len));
    }
}

pub(super) fn git_metadata_fingerprint(place: &Path) -> Vec<GitMetadataToken> {
    let Some((git_dir, common_dir)) = resolve_git_dirs_fast(place) else {
        return Vec::new();
    };
    let mut out = Vec::new();

    let head_path = git_dir.join("HEAD");
    record_stat(&mut out, "HEAD".to_owned(), &head_path);
    if let Ok(head_text) = fs::read_to_string(&head_path) {
        let head_line = head_text.lines().next().unwrap_or("").trim();
        out.push((format!("HEAD:val:{head_line}"), 0, 0));
        if let Some(ref_name) = head_line.strip_prefix("ref:") {
            let trimmed = ref_name.trim();
            let ref_path = common_dir.join(trimmed);
            record_stat(&mut out, format!("ref:{trimmed}"), &ref_path);
            if let Ok(ref_val) = fs::read_to_string(&ref_path) {
                out.push((format!("ref:val:{}", ref_val.trim()), 0, 0));
            }
        }
    }

    for rel in [
        "packed-refs",
        "FETCH_HEAD",
        "logs/HEAD",
        "refs/heads",
        "refs/remotes",
        "worktrees",
    ] {
        record_stat(&mut out, rel.to_owned(), &common_dir.join(rel));
    }

    if let Ok(read_dir) = fs::read_dir(common_dir.join("worktrees")) {
        let mut names: Vec<String> = read_dir
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        names.sort();
        for name in names {
            let wt_head = common_dir.join("worktrees").join(&name).join("HEAD");
            record_stat(&mut out, format!("wt:{name}"), &wt_head);
        }
    }
    out
}

/// Projects per-Space repository metadata (ADR-0009, SIGO-198) for `LayoutService/ReadLayout`.
///
/// Returns `(repositories_json, pending_repositories)` matching `projectSpaceRepositories` in TS.
pub(crate) async fn project_space_repositories(
    doc: Option<&Value>,
    terminal_cwds: &HashMap<String, String>,
) -> (HashMap<String, String>, Vec<String>) {
    let Some(spaces) = doc.and_then(|d| d.get("spaces")).and_then(Value::as_array) else {
        return (HashMap::new(), Vec::new());
    };
    let places = space_places(doc, terminal_cwds);
    let mut by_place: HashMap<String, Option<String>> = HashMap::new();
    let mut repositories_json = HashMap::new();
    let mut pending = Vec::new();

    for space in spaces {
        let Some(space_id) = space.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(place) = places.get(space_id) else {
            pending.push(space_id.to_owned());
            continue;
        };
        if !by_place.contains_key(place) {
            let computed = compute_repository_projection_json(place).await;
            by_place.insert(place.clone(), computed);
        }
        if let Some(Some(json_str)) = by_place.get(place) {
            repositories_json.insert(space_id.to_owned(), json_str.clone());
        }
    }

    (repositories_json, pending)
}

pub(super) async fn compute_repository_projection_json(place: &str) -> Option<String> {
    let location = git_location(place).await.ok()??;
    let entries = git_worktree_list(&location.checkout).await.ok()?;
    let main = entries.first()?;

    let main_behind = if main.branch.is_some() {
        git_behind_count(&main.path).await
    } else {
        None
    };
    let main_head = if main.branch.is_none() {
        main.head.as_deref().map(short_sha)
    } else {
        None
    };

    let worktrees: Vec<ProjectedRepoWorktree> = entries
        .iter()
        .map(|wt| ProjectedRepoWorktree {
            path: wt.path.clone(),
            branch: wt.branch.clone(),
            head: wt.head.as_deref().map(short_sha),
        })
        .collect();

    let matching_wt = entries
        .iter()
        .find(|wt| same_root_or_canonical(&wt.path, &location.checkout));
    let (checkout_branch, checkout_head) = if let Some(wt) = matching_wt {
        let head = if wt.branch.is_some() {
            None
        } else {
            wt.head.as_deref().map(short_sha)
        };
        (wt.branch.clone(), head)
    } else {
        let branch = git_symbolic_branch(&location.checkout).await;
        let head = if branch.is_some() {
            None
        } else {
            git_short_head(&location.checkout).await
        };
        (branch, head)
    };

    let checkout_behind = if same_root_or_canonical(&main.path, &location.checkout) {
        main_behind
    } else {
        git_behind_count(&location.checkout).await
    };

    let main_dot_git = Path::new(&location.checkout).join(".git");
    let linked = Path::new(&location.common_dir) != main_dot_git;

    let projection = ProjectedRepository {
        common_dir: location.common_dir,
        branch: main.branch.clone(),
        head: main_head,
        behind: main_behind,
        worktrees,
        checkout: ProjectedRepoCheckout {
            path: location.checkout,
            branch: checkout_branch,
            head: checkout_head,
            behind: checkout_behind,
            linked,
        },
    };
    serde_json::to_string(&projection).ok()
}

/// Hardened worktree creation for `LayoutService/EditLayout` (`create-terminal` with `new_worktree`).
///
/// Mirrors `contexts/environment/src/infrastructure/worktree-add.ts`:
/// - Always resolves target next to the MAIN worktree (`worktrees[0]`), even when `base_dir` is a linked worktree.
/// - Blocks repo hooks (`core.hooksPath=/dev/null`), fsmonitor, repo-scoped filter drivers, and submodule recursion.
/// - Treats an existing worktree at `target` on the same `branch` as idempotent success.
pub(crate) async fn add_new_worktree(
    base_dir: &str,
    name: &str,
    branch: &str,
) -> Result<String, &'static str> {
    if name.is_empty()
        || name.len() > 32
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    {
        return Err("invalid_worktree_name");
    }

    let entries = git_worktree_list(base_dir)
        .await
        .map_err(|()| "worktree_failed")?;
    let main = entries.first().ok_or("worktree_failed")?;
    let main_canonical = canonicalize_path(&main.path).unwrap_or_else(|_| main.path.clone());
    let main_path = Path::new(&main_canonical);
    let main_name = main_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("worktree_failed")?;
    let parent = main_path.parent().ok_or("worktree_failed")?;
    let target = parent
        .join(format!("{main_name}.worktrees"))
        .join(name)
        .to_string_lossy()
        .into_owned();

    // Idempotent retry if the target directory is already a worktree of this repo on the same branch.
    for wt in &entries {
        if same_root_or_canonical(&wt.path, &target) {
            return if wt.branch.as_deref() == Some(branch) {
                Ok(canonicalize_path(&wt.path).unwrap_or_else(|_| wt.path.clone()))
            } else {
                Err("worktree_exists")
            };
        }
    }

    if !git_valid_branch(branch, base_dir)
        .await
        .map_err(|()| "worktree_failed")?
    {
        return Err("invalid_branch");
    }

    if Path::new(&target).exists() {
        return Err("worktree_exists");
    }

    if git_has_local_branch(branch, base_dir)
        .await
        .map_err(|()| "worktree_failed")?
    {
        return Err("worktree_exists");
    }

    if let Err(said) = checkout_worktree(base_dir, &target, branch, true).await {
        tracing::warn!(said, "Git could not create a worktree");
        return Err("worktree_failed");
    }

    Ok(canonicalize_path(&target).unwrap_or(target))
}
