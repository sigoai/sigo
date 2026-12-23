use super::{
    BranchIntent, Command, Duration, GIT_ADD_TIMEOUT, GIT_HARDENING, GIT_READ_TIMEOUT, GitCatalog,
    GitWorktreeEntry, HashSet, Path, PathKind, Stdio, WorktreeLocation, canonicalize_path,
    local_path_kind, short_sha,
};

// ---------------------------------------------------------------------------
// Hardened Git primitives
// ---------------------------------------------------------------------------

pub(super) struct GitOutput {
    pub(super) ok: bool,
    pub(super) exit_code: Option<i32>,
    pub(super) stdout: String,
    pub(super) stderr: String,
}

pub(super) async fn run_hardened_git(
    args: &[&str],
    cwd: &str,
    timeout: Duration,
) -> Result<GitOutput, ()> {
    let mut cmd = Command::new("git");
    cmd.args(GIT_HARDENING)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(key);
        }
    }
    cmd.env("LC_ALL", "C")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0");

    let output = tokio::time::timeout(timeout, cmd.output())
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
    Ok(GitOutput {
        ok: output.status.success(),
        exit_code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

pub(super) async fn git_location(place: &str) -> Result<Option<WorktreeLocation>, ()> {
    if !Path::new(place).is_absolute() {
        return Err(());
    }
    let top = run_hardened_git(&["rev-parse", "--show-toplevel"], place, GIT_READ_TIMEOUT).await?;
    if !top.ok {
        if top.exit_code == Some(128)
            && (top.stderr.starts_with("fatal: not a git repository")
                || top
                    .stderr
                    .starts_with("fatal: this operation must be run in a work tree"))
        {
            return Ok(None);
        }
        return Err(());
    }
    let checkout_raw = top.stdout.trim_end_matches('\n');
    let common = run_hardened_git(
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        place,
        GIT_READ_TIMEOUT,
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
    let out = run_hardened_git(
        &["worktree", "list", "--porcelain", "-z"],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await?;
    if out.ok {
        return Ok(parse_worktree_list_z(&out.stdout));
    }
    if out.exit_code == Some(129) {
        let legacy =
            run_hardened_git(&["worktree", "list", "--porcelain"], cwd, GIT_READ_TIMEOUT).await?;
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
    let out = run_hardened_git(
        &["check-ref-format", "--branch", branch],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await?;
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
    let out = run_hardened_git(
        &["show-ref", "--verify", "--quiet", &ref_name],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await?;
    if out.ok {
        return Ok(true);
    }
    if out.exit_code == Some(1) {
        return Ok(false);
    }
    Err(())
}

pub(super) async fn git_behind_count(cwd: &str) -> Option<u64> {
    let out = run_hardened_git(
        &["rev-list", "--count", "HEAD..@{upstream}"],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await
    .ok()?;
    if !out.ok {
        return None;
    }
    out.stdout.trim().parse::<u64>().ok()
}

pub(super) async fn git_symbolic_branch(cwd: &str) -> Option<String> {
    let out = run_hardened_git(
        &["symbolic-ref", "-q", "--short", "HEAD"],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await
    .ok()?;
    if !out.ok {
        return None;
    }
    let trimmed = out.stdout.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub(super) async fn git_short_head(cwd: &str) -> Option<String> {
    let out = run_hardened_git(&["rev-parse", "--short=7", "HEAD"], cwd, GIT_READ_TIMEOUT)
        .await
        .ok()?;
    if !out.ok {
        return None;
    }
    let trimmed = out.stdout.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub(super) fn untrusted_filter_overrides(listing: &str) -> Option<Vec<String>> {
    let mut drivers = HashSet::new();
    let fields: Vec<&str> = listing.split('\0').collect();
    for &[scope, raw_key] in fields.as_chunks::<2>().0 {
        let key = raw_key.split('\n').next().unwrap_or("");
        if matches!(scope, "system" | "global" | "command") {
            continue;
        }
        let lower = key.to_ascii_lowercase();
        if !lower.starts_with("filter.") {
            continue;
        }
        let Some(dot) = key.rfind('.') else {
            continue;
        };
        if dot <= "filter".len() {
            continue;
        }
        let driver = &key["filter.".len()..dot];
        if driver.contains('=') {
            return None;
        }
        drivers.insert(driver.to_owned());
    }
    let mut out = Vec::with_capacity(drivers.len() * 8);
    let mut sorted: Vec<String> = drivers.into_iter().collect();
    sorted.sort();
    for driver in sorted {
        out.push("-c".to_owned());
        out.push(format!("filter.{driver}.smudge="));
        out.push("-c".to_owned());
        out.push(format!("filter.{driver}.clean="));
        out.push("-c".to_owned());
        out.push(format!("filter.{driver}.process="));
        out.push("-c".to_owned());
        out.push(format!("filter.{driver}.required=false"));
    }
    Some(out)
}

/// Git options that keep the filters a repository brings along from running.
pub(super) async fn repository_filter_overrides(cwd: &str) -> Option<Vec<String>> {
    let listing = run_hardened_git(
        &["config", "--show-scope", "--list", "-z"],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await
    .ok()
    .filter(|out| out.ok)?;
    untrusted_filter_overrides(&listing.stdout)
}

pub(super) async fn checkout_worktree(
    base: &str,
    target: &str,
    branch: &str,
    create_branch: bool,
) -> bool {
    let Some(mut args) = repository_filter_overrides(base).await else {
        return false;
    };
    args.push("-c".to_owned());
    args.push("submodule.recurse=false".to_owned());
    args.push("-c".to_owned());
    args.push("gc.auto=0".to_owned());
    args.push("worktree".to_owned());
    args.push("add".to_owned());
    args.push("--quiet".to_owned());
    if create_branch {
        args.push("-b".to_owned());
        args.push(branch.to_owned());
    } else {
        args.push("--no-guess-remote".to_owned());
    }
    args.push("--".to_owned());
    args.push(target.to_owned());
    args.push(if create_branch {
        "HEAD".to_owned()
    } else {
        branch.to_owned()
    });

    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    run_hardened_git(&refs, base, GIT_ADD_TIMEOUT)
        .await
        .is_ok_and(|out| out.ok)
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
