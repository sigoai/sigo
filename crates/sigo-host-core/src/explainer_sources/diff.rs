use std::path::Path;

use sigo_protocol::files::v1::FilesDiffHunk;
use tokio::sync::watch;

use crate::diff_support::{FILES_DIFF_MAX_BYTES, FILES_DIFF_MAX_HUNKS, parse_unified_diff};

use super::git::{Git, TREE_BYTES};
use super::{
    SourceChangeKind, SourceError, SourceOrigin, compare_commits, is_oid, verify_checkout,
};

const EMPTY_TREE_SHA1: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const EMPTY_TREE_SHA256: &str = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

#[derive(Debug)]
pub struct SourceDiff {
    pub hunks: Vec<FilesDiffHunk>,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
}

/// Open one listed file using the pinned source comparison commits.
pub async fn read_source_diff(
    checkout: &Path,
    baseline: &SourceOrigin,
    target: &str,
    path: &str,
    cancel: &mut watch::Receiver<bool>,
) -> Result<SourceDiff, SourceError> {
    if !is_oid(target) || !baseline.source_files.iter().any(|listed| listed == path) {
        return Err(SourceError::InvalidSourceFiles);
    }
    let mut git = Git::new(checkout, cancel);
    verify_checkout(&mut git, baseline).await?;
    if git.commit(target).await? != target {
        return Err(SourceError::Unavailable);
    }
    let changes = compare_commits(&mut git, baseline, target).await?;
    let file = changes
        .iter()
        .find(|file| file.path == path)
        .ok_or(SourceError::Unavailable)?;
    let destination = file.new_path.as_deref().unwrap_or(path);
    let old = bounded_blob(&mut git, &baseline.commit, path).await?;
    let new = if file.kind == SourceChangeKind::Deleted {
        None
    } else {
        Some(bounded_blob(&mut git, target, destination).await?)
    };
    let mut args = vec![
        "diff",
        "--no-relative",
        "--no-color",
        "--no-renames",
        "--ignore-submodules=none",
        "--submodule=short",
        "--unified=3",
    ];
    if let Some(new) = &new {
        args.extend([old.as_str(), new.as_str(), "--"]);
    } else {
        // Diff against the empty tree instead of `target` so replacing a deleted
        // file with a directory at the same path cannot match files inside it.
        let empty_tree = if baseline.commit.len() == 64 {
            EMPTY_TREE_SHA256
        } else {
            EMPTY_TREE_SHA1
        };
        args.extend([baseline.commit.as_str(), empty_tree, "--", path]);
    }
    let output = git
        .read(&args, 768 * 1024)
        .await?
        .ok_or(SourceError::Unavailable)?;
    let text = std::str::from_utf8(&output).map_err(|_| SourceError::Unavailable)?;
    let parsed = parse_unified_diff(text);
    if parsed.hunks.len() > FILES_DIFF_MAX_HUNKS {
        return Err(SourceError::TooLarge);
    }
    Ok(SourceDiff {
        hunks: parsed.hunks,
        added: parsed.added,
        removed: parsed.removed,
        binary: parsed.binary,
    })
}

async fn bounded_blob(git: &mut Git<'_>, commit: &str, path: &str) -> Result<String, SourceError> {
    let tree = git
        .read(
            &["ls-tree", "--full-tree", "-z", commit, "--", path],
            TREE_BYTES,
        )
        .await?
        .ok_or(SourceError::Unavailable)?;
    let tree = tree.strip_suffix(&[0]).ok_or(SourceError::Unavailable)?;
    let mut parts = tree.splitn(2, |byte| *byte == b'\t');
    let (Some(header), Some(name)) = (parts.next(), parts.next()) else {
        return Err(SourceError::Unavailable);
    };
    let mut fields = header.split(|byte| *byte == b' ');
    let (Some(_), Some(b"blob"), Some(oid), None) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        return Err(SourceError::Unavailable);
    };
    let oid = std::str::from_utf8(oid).map_err(|_| SourceError::Unavailable)?;
    if name != path.as_bytes() || !is_oid(oid) {
        return Err(SourceError::Unavailable);
    }
    let size = git
        .read(&["cat-file", "-s", oid], 64)
        .await?
        .and_then(|bytes| {
            std::str::from_utf8(&bytes)
                .ok()?
                .trim_end()
                .parse::<u64>()
                .ok()
        })
        .ok_or(SourceError::Unavailable)?;
    if size > FILES_DIFF_MAX_BYTES {
        return Err(SourceError::TooLarge);
    }
    Ok(oid.to_owned())
}
