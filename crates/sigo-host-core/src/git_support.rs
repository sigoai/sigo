//! Hardened read-only Git argument builder and subprocess runner shared by the daemon's Explainer
//! source comparison and the CLI.

use std::io;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::watch;

const GIT_HARDENING: &[&str] = &[
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "diff.external=",
    "-c",
    "core.pager=cat",
];

/// Error returned when a Git argument vector is not on the hardened read-only allowlist.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct GitArgsError(String);

impl GitArgsError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

pub fn build_hardened_readonly_git_args(args: &[&str]) -> Result<Vec<String>, GitArgsError> {
    let mut leading: Vec<&str> = Vec::new();
    let mut idx = 0usize;
    while args.get(idx) == Some(&"--no-optional-locks") {
        leading.push("--no-optional-locks");
        idx += 1;
    }
    let Some(&subcommand) = args.get(idx) else {
        return Err(GitArgsError::new("Missing git subcommand."));
    };
    let allowed = matches!(
        subcommand,
        "rev-parse"
            | "rev-list"
            | "status"
            | "diff"
            | "ls-files"
            | "ls-tree"
            | "cat-file"
            | "config"
            | "check-ignore"
            | "check-ref-format"
            | "symbolic-ref"
            | "show-ref"
            | "worktree"
    );
    if subcommand.starts_with('-') || !allowed {
        return Err(GitArgsError::new(format!(
            "Disallowed git subcommand: {subcommand}"
        )));
    }
    let rest = args.get(idx + 1..).unwrap_or_default();
    let mut out: Vec<String> = Vec::with_capacity(GIT_HARDENING.len() + args.len() + 3);
    for h in GIT_HARDENING {
        out.push((*h).to_owned());
    }
    for l in leading {
        out.push(l.to_owned());
    }
    out.push(subcommand.to_owned());

    if subcommand == "diff" {
        let mut has_no_ext_diff = false;
        let mut has_no_textconv = false;
        for &arg in rest {
            if arg == "--" {
                break;
            }
            if arg == "--ext-diff"
                || arg == "--textconv"
                || arg == "--output"
                || arg.starts_with("--output=")
            {
                return Err(GitArgsError::new("Disallowed git diff flag."));
            }
            if arg == "--no-ext-diff" {
                has_no_ext_diff = true;
            }
            if arg == "--no-textconv" {
                has_no_textconv = true;
            }
        }
        if !has_no_ext_diff {
            out.push("--no-ext-diff".to_owned());
        }
        if !has_no_textconv {
            out.push("--no-textconv".to_owned());
        }
    } else if subcommand == "cat-file" && !matches!(rest, ["-s", _]) {
        return Err(GitArgsError::new("Disallowed git cat-file action."));
    } else if subcommand == "config"
        && !matches!(
            rest,
            ["--local", "--no-includes", "--get", _]
                | ["--local", "--no-includes", "--null", "--get-regexp", _]
        )
    {
        return Err(GitArgsError::new("Disallowed git config action."));
    } else if subcommand == "worktree" && rest.first().copied() != Some("list") {
        return Err(GitArgsError::new("Disallowed git worktree action."));
    }

    for &arg in rest {
        out.push(arg.to_owned());
    }
    Ok(out)
}

/// Detailed outcome from running a hardened read-only Git subprocess.
#[derive(Debug)]
pub enum GitRunOutcome {
    Success { stdout: Vec<u8>, stderr: Vec<u8> },
    Failed { stderr: Vec<u8> },
    MaxBufferExceeded,
    Timeout,
    Cancelled,
    SpawnFailed,
}

const STDERR_CAP_BYTES: usize = 64 * 1024;

async fn read_capped<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    max_bytes: usize,
) -> Result<(Vec<u8>, bool), io::Error> {
    let mut out = Vec::new();
    let mut buf = vec![0u8; 8192];
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            return Ok((out, false));
        }
        if out.len().saturating_add(n) > max_bytes {
            return Ok((out, true));
        }
        let chunk = buf
            .get(..n)
            .ok_or_else(|| io::Error::other("reader reported more bytes than its buffer"))?;
        out.extend_from_slice(chunk);
    }
}

/// Runs a hardened read-only Git command with `kill_on_drop(true)`, bounded stdout/stderr,
/// explicit cancellation, and deadline enforcement.
pub async fn run_readonly_git_full(
    args: &[&str],
    cwd: &Path,
    stdin_bytes: Option<&[u8]>,
    max_stdout_bytes: usize,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> GitRunOutcome {
    run_local_git_full(
        args,
        cwd,
        stdin_bytes,
        max_stdout_bytes,
        timeout,
        cancel,
        false,
    )
    .await
}

pub(crate) async fn run_local_git_full(
    args: &[&str],
    cwd: &Path,
    stdin_bytes: Option<&[u8]>,
    max_stdout_bytes: usize,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
    committed_data_only: bool,
) -> GitRunOutcome {
    if *cancel.borrow() {
        return GitRunOutcome::Cancelled;
    }
    let mut cmd = Command::new("git");
    if committed_data_only {
        // Ignore inherited repository redirects and prevent lazy object fetches.
        cmd.env_clear();
        if let Some(path) = std::env::var_os("PATH") {
            cmd.env("PATH", path);
        }
        cmd.env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", "")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_LITERAL_PATHSPECS", "1")
            .env("LC_ALL", "C");
    }
    cmd.args(args)
        .current_dir(cwd)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .stdin(if stdin_bytes.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let Ok(mut child) = cmd.spawn() else {
        return GitRunOutcome::SpawnFailed;
    };

    let stdin_pipe = child.stdin.take();
    let stdin_bytes = stdin_bytes.map(<[u8]>::to_vec);
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let run_fut = async {
        let stdin_fut = async {
            if let (Some(bytes), Some(mut stdin)) = (stdin_bytes, stdin_pipe) {
                let _ = stdin.write_all(&bytes).await;
                let _ = stdin.shutdown().await;
            }
            Ok::<(), bool>(())
        };
        let stdout_fut = async {
            match stdout_pipe {
                Some(pipe) => match read_capped(pipe, max_stdout_bytes).await {
                    Ok((_, true)) => Err(true),
                    Ok((buf, false)) => Ok(buf),
                    Err(_) => Err(false),
                },
                None => Ok(Vec::new()),
            }
        };
        let stderr_fut = async {
            match stderr_pipe {
                Some(pipe) => Ok(read_capped(pipe, STDERR_CAP_BYTES)
                    .await
                    .map(|(b, _)| b)
                    .unwrap_or_default()),
                None => Ok(Vec::new()),
            }
        };
        let ((), stdout, stderr) = match tokio::try_join!(stdin_fut, stdout_fut, stderr_fut) {
            Ok(pair) => pair,
            Err(true) => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                return GitRunOutcome::MaxBufferExceeded;
            }
            Err(false) => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                return GitRunOutcome::SpawnFailed;
            }
        };
        match child.wait().await {
            Ok(status) if status.success() => GitRunOutcome::Success { stdout, stderr },
            Ok(_) => GitRunOutcome::Failed { stderr },
            Err(_) => GitRunOutcome::SpawnFailed,
        }
    };

    tokio::select! {
        res = tokio::time::timeout(timeout, run_fut) => match res {
            Ok(outcome) => outcome,
            Err(_) => GitRunOutcome::Timeout,
        },
        _ = cancel.wait_for(|&c| c) => GitRunOutcome::Cancelled,
    }
}
