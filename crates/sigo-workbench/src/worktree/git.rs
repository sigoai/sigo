use super::{
    BranchIntent, GIT_ADD_TIMEOUT, GIT_READ_TIMEOUT, GitCatalog, GitWorktreeEntry, Path, PathKind,
    WorktreeLocation, canonicalize_path, local_path_kind, short_sha, watch,
};
use sigo_host_core::git_support::{GitRunOutcome, run_readonly_git_full, run_worktree_git};

const GIT_READ_MAX_BYTES: usize = 8 * 1024 * 1024;

pub(super) struct GitOutput {
    pub(super) ok: bool,
    pub(super) exit_code: Option<i32>,
    pub(super) stdout: String,
    pub(super) stderr: String,
}

impl GitOutput {
    /// `Err` when Git did not finish, so nothing is known.
    pub(super) fn of(outcome: GitRunOutcome) -> Result<Self, ()> {
        let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
        match outcome {
            GitRunOutcome::Success { stdout, stderr } => Ok(Self {
                ok: true,
                exit_code: Some(0),
                stdout: text(stdout),
                stderr: text(stderr),
            }),
            GitRunOutcome::Failed { code, stderr } => Ok(Self {
                ok: false,
                exit_code: code,
                stdout: String::new(),
                stderr: text(stderr),
            }),
            GitRunOutcome::MaxBufferExceeded
            | GitRunOutcome::Timeout
            | GitRunOutcome::Cancelled
            | GitRunOutcome::SpawnFailed => Err(()),
        }
    }

    /// The first line that Git said, without its `fatal:` mark.
    pub(super) fn said(&self) -> &str {
        let line = self.stderr.lines().next().unwrap_or_default();
        line.trim_start_matches("fatal: ")
            .trim_start_matches("error: ")
    }
}

pub(super) async fn read_git(args: &[&str], cwd: &str) -> Result<GitOutput, ()> {
    let (_keep_open, mut cancel) = watch::channel(false);
    let outcome = run_readonly_git_full(
        args,
        Path::new(cwd),
        None,
        GIT_READ_MAX_BYTES,
        GIT_READ_TIMEOUT,
        &mut cancel,
    )
    .await;
    GitOutput::of(outcome)
}

pub(super) async fn git_location(place: &str) -> Result<Option<WorktreeLocation>, ()> {
    if !Path::new(place).is_absolute() {
        return Err(());
    }
    let top = read_git(&["rev-parse", "--show-toplevel"], place).await?;
    if !top.ok {
        if top.exit_code == Some(128)
            && (top.stderr.starts_with("fatal: not a git repository")
                || top
                    .stderr
                    .starts_with("fatal: this operation must be run in a work tree")
                || top.stderr.starts_with("fatal: cannot use bare repository"))
        {
            return Ok(None);
        }
        return Err(());
    }
    let checkout_raw = top.stdout.trim_end_matches('\n');
    let common = read_git(
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        place,
    )
    .await?;
    if !common.ok {
        return Err(());
    }
    let common_raw = common.stdout.trim_end_matches('\n');
    if !Path::new(checkout_raw).is_absolute() || !Path::new(common_raw).is_absolute() {
        return Err(());
    }
    let checkout = canonicalize_path(checkout_raw).map_err(|_| ())?;
    let common_dir = canonicalize_path(common_raw).map_err(|_| ())?;
    Ok(Some(WorktreeLocation {
        common_dir,
        checkout,
    }))
}

pub(super) async fn git_worktree_list(cwd: &str) -> Result<Vec<GitWorktreeEntry>, ()> {
    let out = read_git(&["worktree", "list", "--porcelain", "-z"], cwd).await?;
    if out.ok {
        return Ok(parse_worktree_list_z(&out.stdout));
    }
    if out.exit_code == Some(129) {
        let legacy = read_git(&["worktree", "list", "--porcelain"], cwd).await?;
        if legacy.ok {
            return Ok(parse_worktree_list_lines(&legacy.stdout));
        }
    }
    Err(())
}

pub(super) fn parse_worktree_list_z(output: &str) -> Vec<GitWorktreeEntry> {
    let mut worktrees = Vec::new();
    let mut current: Option<GitWorktreeEntry> = None;
    let mut prunable = false;

    for field in output.split('\0') {
        if field.is_empty() {
            if let Some(entry) = current.take()
                && !prunable
            {
                worktrees.push(entry);
            }
            prunable = false;
            continue;
        }
        apply_worktree_porcelain_field(field, &mut current, &mut prunable);
    }
    if let Some(entry) = current.take()
        && !prunable
    {
        worktrees.push(entry);
    }
    worktrees
}

pub(super) fn parse_worktree_list_lines(output: &str) -> Vec<GitWorktreeEntry> {
    let mut worktrees = Vec::new();
    let mut current: Option<GitWorktreeEntry> = None;
    let mut prunable = false;

    for raw in output.split('\n') {
        let field = raw.strip_suffix('\r').unwrap_or(raw);
        if field.is_empty() {
            if let Some(entry) = current.take()
                && !prunable
            {
                worktrees.push(entry);
            }
            prunable = false;
            continue;
        }
        apply_worktree_porcelain_field(field, &mut current, &mut prunable);
    }
    if let Some(entry) = current.take()
        && !prunable
    {
        worktrees.push(entry);
    }
    worktrees
}

pub(super) fn apply_worktree_porcelain_field(
    field: &str,
    current: &mut Option<GitWorktreeEntry>,
    prunable: &mut bool,
) {
    let (key, value) = match field.find(' ') {
        Some(idx) => (&field[..idx], &field[idx + 1..]),
        None => (field, ""),
    };
    if key == "worktree" {
        *current = Some(GitWorktreeEntry {
            path: value.to_owned(),
            branch: None,
            head: None,
            locked: false,
        });
        return;
    }
    let Some(entry) = current.as_mut() else {
        return;
    };
    match key {
        "branch" => {
            let trimmed = value.strip_prefix("refs/heads/").unwrap_or(value);
            entry.branch = (!trimmed.is_empty()).then(|| trimmed.to_owned());
        }
        "HEAD" => {
            entry.head = (!value.is_empty()).then(|| value.to_owned());
        }
        "locked" => {
            entry.locked = true;
        }
        "prunable" => {
            *prunable = true;
        }
        _ => {}
    }
}

pub(super) async fn git_valid_branch(branch: &str, cwd: &str) -> Result<bool, ()> {
    let out = read_git(&["check-ref-format", "--branch", branch], cwd).await?;
    if out.ok {
        return Ok(out.stdout.trim_end_matches('\n') == branch);
    }
    if out.exit_code == Some(128) {
        return Ok(false);
    }
    Err(())
}

pub(super) async fn git_has_local_branch(branch: &str, cwd: &str) -> Result<bool, ()> {
    let ref_name = format!("refs/heads/{branch}");
    let out = read_git(&["show-ref", "--verify", "--quiet", &ref_name], cwd).await?;
    if out.ok {
        return Ok(true);
    }
    if out.exit_code == Some(1) {
        return Ok(false);
    }
    Err(())
}

pub(super) async fn git_behind_count(cwd: &str) -> Option<u64> {
    let out = read_git(&["rev-list", "--count", "HEAD..@{upstream}"], cwd)
        .await
        .ok()?;
    if !out.ok {
        return None;
    }
    out.stdout.trim().parse::<u64>().ok()
}

pub(super) async fn git_symbolic_branch(cwd: &str) -> Option<String> {
    let out = read_git(&["symbolic-ref", "-q", "--short", "HEAD"], cwd)
        .await
        .ok()?;
    if !out.ok {
        return None;
    }
    let trimmed = out.stdout.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub(super) async fn git_short_head(cwd: &str) -> Option<String> {
    let out = read_git(&["rev-parse", "--short=7", "HEAD"], cwd)
        .await
        .ok()?;
    if !out.ok {
        return None;
    }
    let trimmed = out.stdout.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

#[derive(Debug, thiserror::Error)]
pub(super) enum CheckoutError {
    #[error("Git could not create the checkout. {0}")]
    Refused(String),
    /// Git did not finish, so the checkout can exist.
    #[error("Git did not finish.")]
    Unfinished,
}

/// Checks `branch` out at `target`.
pub(super) async fn checkout_worktree(
    base: &str,
    target: &str,
    branch: &str,
    create_branch: bool,
) -> Result<(), CheckoutError> {
    let args = if create_branch {
        ["add", "--quiet", "-b", branch, "--", target, "HEAD"].to_vec()
    } else {
        ["add", "--quiet", "--no-guess-remote", "--", target, branch].to_vec()
    };
    let outcome = run_worktree_git(&args, Path::new(base), None, GIT_ADD_TIMEOUT).await;
    match GitOutput::of(outcome) {
        Ok(out) if out.ok => Ok(()),
        Ok(out) => Err(CheckoutError::Refused(out.said().to_owned())),
        Err(()) => Err(CheckoutError::Unfinished),
    }
}

pub(super) async fn verify_git_checkout(
    source: &WorktreeLocation,
    path: &str,
) -> Result<Option<String>, ()> {
    if local_path_kind(path)? != PathKind::Directory {
        return Ok(None);
    }
    let found = git_location(path).await?;
    let canonical = canonicalize_path(path).map_err(|_| ())?;
    if let Some(loc) = found
        && loc.common_dir == source.common_dir
        && loc.checkout == canonical
    {
        return Ok(Some(loc.checkout));
    }
    Ok(None)
}

pub(super) async fn read_git_catalog(source: &WorktreeLocation) -> Result<GitCatalog, ()> {
    let entries = git_worktree_list(&source.checkout).await?;
    let main_raw = entries.first().ok_or(())?.path.clone();
    let mut checkouts = Vec::new();
    for entry in entries {
        if let Some(verified) = verify_git_checkout(source, &entry.path).await? {
            checkouts.push(GitWorktreeEntry {
                path: verified,
                branch: entry.branch,
                head: entry.head.as_deref().map(short_sha),
                locked: entry.locked,
            });
        }
    }
    if !checkouts.iter().any(|c| c.path == source.checkout) {
        return Err(());
    }
    let main = canonicalize_path(&main_raw).map_err(|_| ())?;
    Ok(GitCatalog {
        source: source.clone(),
        main,
        checkouts,
    })
}

pub(super) async fn compute_branch_intent(
    catalog: &GitCatalog,
    branch: &str,
) -> Result<BranchIntent, ()> {
    let name = branch.replace('/', "+");
    if name.starts_with('-') || name.len() > 255 || name.contains('\\') {
        return Ok(BranchIntent::Invalid);
    }
    let base = &catalog.source.checkout;
    if !git_valid_branch(branch, base).await? {
        return Ok(BranchIntent::Invalid);
    }
    if let Some(existing) = catalog
        .checkouts
        .iter()
        .find(|entry| entry.branch.as_deref() == Some(branch))
    {
        return Ok(BranchIntent::Open(existing.path.clone()));
    }
    let main_path = Path::new(&catalog.main);
    let main_name = main_path.file_name().and_then(|s| s.to_str()).ok_or(())?;
    let parent = main_path
        .parent()
        .ok_or(())?
        .join(format!("{main_name}.worktrees"));
    let target = parent.join(&name);
    let parent_str = parent.to_string_lossy().into_owned();
    let target_str = target.to_string_lossy().into_owned();

    let parent_kind = local_path_kind(&parent_str)?;
    if parent_kind == PathKind::Other
        || (parent_kind == PathKind::Directory
            && local_path_kind(&target_str)? != PathKind::Missing)
    {
        return Ok(BranchIntent::Conflict(target_str));
    }
    if git_has_local_branch(branch, base).await? {
        Ok(BranchIntent::ExistingBranch(target_str))
    } else {
        Ok(BranchIntent::NewBranch(target_str))
    }
}
