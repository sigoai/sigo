//! Committed source files used to publish one Explainer version.

mod diff;
mod git;
mod unified_diff;

pub use unified_diff::{DiffHunk, DiffLine, DiffLineKind};

pub use diff::{SourceDiff, read_source_diff};

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use self::git::{Git, TREE_BYTES};

pub const MAX_SOURCE_FILES: usize = 128;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceOrigin {
    pub root: String,
    pub commit: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    pub source_files: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum SourceError {
    #[error("Source paths must be unique literal repository-relative files.")]
    InvalidSourceFiles,
    #[error("The source commit is unavailable.")]
    BaselineUnavailable,
    #[error("This Computer does not have the source repository.")]
    RepositoryUnavailable,
    #[error("The default branch is unavailable on this Computer.")]
    DefaultBranchUnavailable,
    #[error("The source comparison exceeds the size limit.")]
    TooLarge,
    #[error("The source comparison was cancelled.")]
    Cancelled,
    #[error("The source comparison is unavailable.")]
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SourceChangeKind {
    Modified,
    Renamed,
    Deleted,
    TypeChanged,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceChange {
    pub path: String,
    pub new_path: Option<String>,
    pub kind: SourceChangeKind,
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceComparison {
    pub target_commit: String,
    pub branch: String,
    pub changes: Vec<SourceChange>,
    pub total: usize,
}

fn is_oid(commit: &str) -> bool {
    matches!(commit.len(), 40 | 64)
        && commit
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

fn valid_path(path: &str) -> bool {
    !(path.is_empty()
        || path.len() > 1024
        || path.contains('\\')
        || path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            && path.as_bytes().get(1) == Some(&b':'))
        && path.bytes().all(|byte| byte >= 32 && byte != 127)
        && path
            .split('/')
            .all(|part| !matches!(part, "" | "." | "..") && !part.eq_ignore_ascii_case(".git"))
}

pub fn validate_origin(origin: &SourceOrigin) -> Result<(), SourceError> {
    if origin.root.is_empty()
        || origin.root.len() > 4096
        || !Path::new(&origin.root).is_absolute()
        || origin.root.chars().any(char::is_control)
        || origin
            .identity
            .as_ref()
            .is_some_and(|hash| hash.len() != 64 || !is_oid(hash))
    {
        return Err(SourceError::RepositoryUnavailable);
    }
    if !is_oid(&origin.commit) {
        return Err(SourceError::BaselineUnavailable);
    }
    validate_paths(&origin.source_files)
}

fn validate_paths(paths: &[String]) -> Result<(), SourceError> {
    let mut unique = HashSet::new();
    if paths.is_empty()
        || paths.len() > MAX_SOURCE_FILES
        || !paths
            .iter()
            .all(|path| valid_path(path) && unique.insert(path))
    {
        return Err(SourceError::InvalidSourceFiles);
    }
    Ok(())
}

/// Resolve the canonical repository root, commit, and remote identity without requiring listed files.
pub async fn read_repository_origin(
    cwd: &Path,
    commit: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<SourceOrigin, SourceError> {
    if commit.is_some_and(|commit| !is_oid(commit)) {
        return Err(SourceError::BaselineUnavailable);
    }
    let root = Git::new(cwd, cancel).root().await?;
    let mut git = Git::new(Path::new(&root), cancel);
    let resolved = git.commit(commit.unwrap_or("HEAD")).await?;
    if commit.is_some_and(|commit| commit != resolved) {
        return Err(SourceError::BaselineUnavailable);
    }
    let identity = match git.remote().await {
        Ok(remote) => remote.and_then(|remote| remote.identity),
        Err(SourceError::DefaultBranchUnavailable) => None,
        Err(err) => return Err(err),
    };
    Ok(SourceOrigin {
        root,
        commit: resolved,
        identity,
        source_files: Vec::new(),
    })
}

/// Resolve and validate the files named by the publisher at one exact commit.
pub async fn read_source_origin(
    cwd: &Path,
    commit: Option<&str>,
    paths: &[String],
    cancel: &mut watch::Receiver<bool>,
) -> Result<SourceOrigin, SourceError> {
    validate_paths(paths)?;
    let mut origin = read_repository_origin(cwd, commit, cancel).await?;
    let mut git = Git::new(Path::new(&origin.root), cancel);
    check_committed_paths(&mut git, &origin.commit, paths).await?;
    origin.source_files = paths.to_vec();
    Ok(origin)
}

/// Verify that a local checkout matches the expected remote repository identity and contains the commit.
pub async fn verify_repository_checkout(
    checkout: &Path,
    repository_identity: &str,
    commit: &str,
    cancel: &mut watch::Receiver<bool>,
) -> Result<PathBuf, SourceError> {
    if repository_identity.len() != 64 || !is_oid(repository_identity) {
        return Err(SourceError::RepositoryUnavailable);
    }
    if !is_oid(commit) {
        return Err(SourceError::BaselineUnavailable);
    }
    let mut git = Git::new(checkout, cancel);
    let root = git.root().await?;
    let remote = match git.remote().await {
        Ok(remote) => remote,
        Err(SourceError::DefaultBranchUnavailable) => None,
        Err(err) => return Err(err),
    };
    if remote.and_then(|remote| remote.identity).as_deref() != Some(repository_identity) {
        return Err(SourceError::RepositoryUnavailable);
    }
    if git.commit(commit).await? != commit {
        return Err(SourceError::BaselineUnavailable);
    }
    let canonical_path = PathBuf::from(root);
    tokio::fs::canonicalize(canonical_path)
        .await
        .map_err(|_| SourceError::RepositoryUnavailable)
}

async fn check_committed_paths(
    git: &mut Git<'_>,
    commit: &str,
    paths: &[String],
) -> Result<(), SourceError> {
    let mut args = vec!["ls-tree", "--full-tree", "-z", commit, "--"];
    args.extend(paths.iter().map(String::as_str));
    let output = git
        .read(&args, TREE_BYTES)
        .await?
        .ok_or(SourceError::BaselineUnavailable)?;
    let current: HashSet<&[u8]> = output
        .split(|byte| *byte == 0)
        .filter_map(|entry| {
            let mut parts = entry.splitn(2, |byte| *byte == b'\t');
            let (metadata, path) = (parts.next()?, parts.next()?);
            (metadata.starts_with(b"100644 ")
                || metadata.starts_with(b"100755 ")
                || metadata.starts_with(b"120000 "))
            .then_some(path)
        })
        .collect();
    if paths.iter().any(|path| !current.contains(path.as_bytes())) {
        return Err(SourceError::InvalidSourceFiles);
    }
    Ok(())
}

/// Compare a checkout selected by the Computer. A matching remote corroborates
/// repository identity across Computers. The caller authorizes origin-local roots.
pub async fn compare_sources(
    checkout: &Path,
    baseline: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Result<SourceComparison, SourceError> {
    let mut git = Git::new(checkout, cancel);
    let remote = verify_checkout(&mut git, baseline).await?;
    let (branch, target_commit) = git.default_branch(remote.as_ref()).await?;
    let changes = compare_commits(&mut git, baseline, &target_commit).await?;
    Ok(SourceComparison {
        target_commit,
        branch,
        changes,
        total: baseline.source_files.len(),
    })
}

async fn verify_checkout(
    git: &mut Git<'_>,
    baseline: &SourceOrigin,
) -> Result<Option<git::Remote>, SourceError> {
    validate_paths(&baseline.source_files)?;
    if !is_oid(&baseline.commit) {
        return Err(SourceError::BaselineUnavailable);
    }
    let root = git.root().await?;
    let remote = if let Some(identity) = &baseline.identity {
        let remote = match git.remote().await {
            Ok(remote) => remote,
            Err(SourceError::DefaultBranchUnavailable) => {
                return Err(SourceError::RepositoryUnavailable);
            }
            Err(err) => return Err(err),
        };
        if remote.as_ref().and_then(|remote| remote.identity.as_ref()) != Some(identity) {
            return Err(SourceError::RepositoryUnavailable);
        }
        remote
    } else {
        if root != baseline.root {
            return Err(SourceError::RepositoryUnavailable);
        }
        git.remote().await?
    };
    if git.commit(&baseline.commit).await? != baseline.commit {
        return Err(SourceError::BaselineUnavailable);
    }
    check_committed_paths(git, &baseline.commit, &baseline.source_files).await?;
    Ok(remote)
}

async fn compare_commits(
    git: &mut Git<'_>,
    baseline: &SourceOrigin,
    target_commit: &str,
) -> Result<Vec<SourceChange>, SourceError> {
    let output = git
        .read(
            &[
                "diff",
                "--raw",
                "--numstat",
                "-z",
                "--no-relative",
                "--no-color",
                "--ignore-submodules=none",
                "--submodule=short",
                "--find-renames=50%",
                "-l1000",
                &baseline.commit,
                target_commit,
                "--",
            ],
            TREE_BYTES,
        )
        .await?
        .ok_or(SourceError::Unavailable)?;
    changes_in(&output, &baseline.source_files)
}

fn changes_in(output: &[u8], paths: &[String]) -> Result<Vec<SourceChange>, SourceError> {
    let listed: HashSet<&[u8]> = paths.iter().map(String::as_bytes).collect();
    let mut changes = HashMap::new();
    let mut entries = output
        .strip_suffix(&[0])
        .unwrap_or(output)
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());
    while let Some(record) = entries.next() {
        if !record.starts_with(b":") {
            read_numstat(record, &mut entries, &mut changes)?;
            continue;
        }
        let status = record
            .rsplit(|byte| *byte == b' ')
            .next()
            .ok_or(SourceError::Unavailable)?;
        let old_path = entries.next().ok_or(SourceError::Unavailable)?;
        let renamed = status.starts_with(b"R");
        let new_path = renamed
            .then(|| entries.next().ok_or(SourceError::Unavailable))
            .transpose()?;
        if !listed.contains(old_path) {
            continue;
        }
        let path = std::str::from_utf8(old_path)
            .map_err(|_| SourceError::Unavailable)?
            .to_owned();
        let new_path = new_path
            .map(|value| {
                let path = std::str::from_utf8(value).map_err(|_| SourceError::Unavailable)?;
                if !valid_path(path) {
                    return Err(SourceError::Unavailable);
                }
                Ok(path.to_owned())
            })
            .transpose()?;
        let kind = match status.first() {
            Some(b'M') => SourceChangeKind::Modified,
            Some(b'D') => SourceChangeKind::Deleted,
            Some(b'R') => SourceChangeKind::Renamed,
            Some(b'T') => SourceChangeKind::TypeChanged,
            _ => return Err(SourceError::Unavailable),
        };
        changes.insert(
            old_path,
            SourceChange {
                path,
                new_path,
                kind,
                added: None,
                removed: None,
            },
        );
    }
    Ok(paths
        .iter()
        .filter_map(|path| changes.remove(path.as_bytes()))
        .collect())
}

fn read_numstat<'a>(
    record: &'a [u8],
    entries: &mut impl Iterator<Item = &'a [u8]>,
    changes: &mut HashMap<&'a [u8], SourceChange>,
) -> Result<(), SourceError> {
    let mut fields = record.splitn(3, |byte| *byte == b'\t');
    let added = fields.next().ok_or(SourceError::Unavailable)?;
    let removed = fields.next().ok_or(SourceError::Unavailable)?;
    let mut path = fields.next().ok_or(SourceError::Unavailable)?;
    if path.is_empty() {
        path = entries.next().ok_or(SourceError::Unavailable)?;
        entries.next().ok_or(SourceError::Unavailable)?;
    }
    if let Some(change) = changes.get_mut(path)
        && added != b"-"
        && removed != b"-"
    {
        change.added = Some(parse_line_count(added)?);
        change.removed = Some(parse_line_count(removed)?);
    }
    Ok(())
}

fn parse_line_count(bytes: &[u8]) -> Result<u64, SourceError> {
    std::str::from_utf8(bytes)
        .ok()
        .and_then(|value| value.parse().ok())
        .ok_or(SourceError::Unavailable)
}

/// Identify the Git directory of a verified repository root.
pub async fn checkout_marker(
    root: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<String, SourceError> {
    let mut git = Git::new(root, cancel);
    if Path::new(&git.root().await?) != root {
        return Err(SourceError::RepositoryUnavailable);
    }
    let output = git
        .read(
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            4096,
        )
        .await?
        .ok_or(SourceError::RepositoryUnavailable)?;
    let location = std::str::from_utf8(&output)
        .ok()
        .and_then(|line| line.strip_suffix('\n'))
        .filter(|line| Path::new(line).is_absolute() && !line.chars().any(char::is_control))
        .ok_or(SourceError::RepositoryUnavailable)?;
    let metadata_path = PathBuf::from(location);
    let metadata = tokio::fs::metadata(metadata_path)
        .await
        .map_err(|_| SourceError::RepositoryUnavailable)?;
    if !metadata.is_dir() {
        return Err(SourceError::RepositoryUnavailable);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(format!("{}:{}", metadata.dev(), metadata.ino()))
    }
    #[cfg(not(unix))]
    {
        let created = metadata
            .created()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .ok_or(SourceError::RepositoryUnavailable)?;
        Ok(format!("{location}:{}", created.as_nanos()))
    }
}
