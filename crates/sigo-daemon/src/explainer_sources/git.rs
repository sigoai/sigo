use std::path::Path;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use tokio::sync::watch;
use url::Url;

use crate::files::local_source::{GitRunOutcome, run_local_git_full};
use crate::files::remote_machine::build_hardened_readonly_git_args;

use super::{SourceError, is_oid};

pub(super) const TREE_BYTES: usize = 4 * 1024 * 1024;

pub(super) struct Git<'a> {
    root: &'a Path,
    cancel: &'a mut watch::Receiver<bool>,
    deadline: Instant,
}

impl<'a> Git<'a> {
    pub(super) fn new(root: &'a Path, cancel: &'a mut watch::Receiver<bool>) -> Self {
        Self {
            root,
            cancel,
            deadline: Instant::now() + Duration::from_secs(8),
        }
    }

    /// Execute fixed built-ins against committed data with an aggregate deadline.
    pub(super) async fn read(
        &mut self,
        args: &[&str],
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, SourceError> {
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(SourceError::Unavailable);
        }
        let hardened =
            build_hardened_readonly_git_args(args).map_err(|_| SourceError::Unavailable)?;
        let mut args = vec![
            "--no-pager",
            "-c",
            "core.attributesFile=/dev/null",
            "-c",
            "core.bigFileThreshold=524288",
        ];
        args.extend(hardened.iter().map(String::as_str));
        match run_local_git_full(
            &args,
            self.root,
            None,
            max_bytes,
            remaining,
            self.cancel,
            true,
        )
        .await
        {
            GitRunOutcome::Success { stdout, stderr } if stderr.is_empty() => Ok(Some(stdout)),
            GitRunOutcome::Success { .. } | GitRunOutcome::MaxBufferExceeded => {
                Err(SourceError::TooLarge)
            }
            GitRunOutcome::Failed { .. } => Ok(None),
            GitRunOutcome::Cancelled => Err(SourceError::Cancelled),
            GitRunOutcome::Timeout | GitRunOutcome::SpawnFailed => Err(SourceError::Unavailable),
        }
    }

    pub(super) async fn commit(&mut self, revision: &str) -> Result<String, SourceError> {
        let revision = format!("{revision}^{{commit}}");
        let output = self
            .read(
                &["rev-parse", "--verify", "--end-of-options", &revision],
                128,
            )
            .await?
            .ok_or(SourceError::BaselineUnavailable)?;
        let commit = one_line(&output)?;
        if !is_oid(commit) {
            return Err(SourceError::BaselineUnavailable);
        }
        Ok(commit.to_owned())
    }

    pub(super) async fn root(&mut self) -> Result<String, SourceError> {
        let bytes = self
            .read(&["rev-parse", "--show-toplevel"], 4096)
            .await?
            .ok_or(SourceError::RepositoryUnavailable)?;
        let root = one_line(&bytes)?;
        if !Path::new(root).is_absolute() {
            return Err(SourceError::RepositoryUnavailable);
        }
        Ok(root.to_owned())
    }

    pub(super) async fn remote(&mut self) -> Result<Option<Remote>, SourceError> {
        let Some(output) = self
            .read(
                &[
                    "config",
                    "--local",
                    "--no-includes",
                    "--null",
                    "--get-regexp",
                    r"^remote\..*\.url$",
                ],
                64 * 1024,
            )
            .await?
        else {
            return Ok(None);
        };
        let output =
            std::str::from_utf8(&output).map_err(|_| SourceError::RepositoryUnavailable)?;
        let remotes = output.trim_end_matches('\0').split('\0').map(|record| {
            let (key, url) = record.split_once('\n')?;
            let name = key.strip_prefix("remote.")?.strip_suffix(".url")?;
            Some((name, url))
        });
        let remotes: Vec<_> = remotes
            .collect::<Option<_>>()
            .ok_or(SourceError::RepositoryUnavailable)?;
        let mut origin = remotes.iter().filter(|(name, _)| *name == "origin");
        let selected = match (origin.next(), origin.next()) {
            (Some(entry), None) => Some(entry),
            (None, None) => remotes.first().filter(|_| remotes.len() == 1),
            _ => None,
        };
        let (name, url) = selected.ok_or(SourceError::DefaultBranchUnavailable)?;
        Ok(Some(Remote {
            name: (*name).to_owned(),
            identity: remote_identity(url),
        }))
    }

    pub(super) async fn default_branch(
        &mut self,
        remote: Option<&Remote>,
    ) -> Result<(String, String), SourceError> {
        let (prefix, reference) = if let Some(remote) = remote {
            let prefix = format!("refs/remotes/{}/", remote.name);
            let remote_head = format!("{prefix}HEAD");
            let output = self
                .read(
                    &["symbolic-ref", "--quiet", "--no-recurse", &remote_head],
                    1024,
                )
                .await?
                .ok_or(SourceError::DefaultBranchUnavailable)?;
            (prefix, one_line(&output)?.to_owned())
        } else {
            let output = self
                .read(
                    &[
                        "config",
                        "--local",
                        "--no-includes",
                        "--get",
                        "sigo.defaultBranch",
                    ],
                    1024,
                )
                .await?
                .ok_or(SourceError::DefaultBranchUnavailable)?;
            let prefix = "refs/heads/".to_owned();
            let reference = format!("{prefix}{}", one_line(&output)?);
            (prefix, reference)
        };
        let branch = reference
            .strip_prefix(&prefix)
            .filter(|branch| !branch.is_empty() && *branch != "HEAD")
            .ok_or(SourceError::DefaultBranchUnavailable)?;
        if self
            .read(&["check-ref-format", &reference], 128)
            .await?
            .is_none()
        {
            return Err(SourceError::DefaultBranchUnavailable);
        }
        if self
            .read(
                &["symbolic-ref", "--quiet", "--no-recurse", &reference],
                1024,
            )
            .await?
            .is_some()
        {
            return Err(SourceError::DefaultBranchUnavailable);
        }
        let pinned = self.commit(&reference).await.map_err(|err| match err {
            SourceError::BaselineUnavailable => SourceError::DefaultBranchUnavailable,
            other => other,
        })?;
        Ok((branch.to_owned(), pinned))
    }
}

pub(super) struct Remote {
    name: String,
    pub(super) identity: Option<String>,
}

fn one_line(output: &[u8]) -> Result<&str, SourceError> {
    std::str::from_utf8(output)
        .ok()
        .and_then(|line| line.strip_suffix('\n'))
        .filter(|line| !line.is_empty() && !line.chars().any(char::is_control))
        .ok_or(SourceError::Unavailable)
}

fn remote_identity(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let remote = if raw.contains("://") {
        Url::parse(raw).ok()?
    } else {
        let (authority, path) = raw.split_once(':')?;
        let (_, host) = authority.rsplit_once('@')?;
        if !host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
        {
            return None;
        }
        Url::parse(&format!("ssh://{host}/{}", path.trim_start_matches('/'))).ok()?
    };
    if !matches!(remote.scheme(), "https" | "http" | "ssh" | "git") {
        return None;
    }
    let host = remote.host_str()?;
    let path = remote.path().trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let name = path.strip_prefix('/')?;
    if name.is_empty() || name.len() > 1024 {
        return None;
    }
    // Hash only the canonical network location. URL userinfo, query and fragment are
    // excluded, and the path remains case-sensitive.
    let explicit_port = remote
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    Some(format!(
        "{:x}",
        Sha256::digest(format!("{host}{explicit_port}{path}").as_bytes())
    ))
}
