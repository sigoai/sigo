//! The one hardened entry point for Git subprocesses (ADR-0009, ADR-0038).
//!
//! A repository's own config can name commands: a file system monitor, hooks, content filters, diff
//! drivers and transports. The runners here turn all of them off by themselves, so a caller cannot
//! forget to. Trusted config of the user, such as a global `git-lfs` filter, keeps working.
//!
//! Keep this runner independent of the Host and Runtime (ADR-0107).

use std::collections::BTreeSet;
use std::io;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::watch;

mod branch;
mod snapshot;

pub use branch::{TreeState, is_on_a_branch, put_on_a_branch};
pub use snapshot::{SnapshotError, SnapshotLimits, WorktreeSnapshot, snapshot_worktree};

const GIT_HARDENING: &[&str] = &[
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "diff.external=",
    "-c",
    "core.pager=cat",
    "-c",
    "safe.bareRepository=explicit",
];

/// Lists the config a command in the repository would use, with the scope of every entry.
pub const CONFIG_LISTING_ARGS: &[&str] = &["config", "--show-scope", "--list", "-z"];
/// The same without scopes, for Git before 2.26. Every entry then counts as the repository's own.
pub const UNSCOPED_CONFIG_LISTING_ARGS: &[&str] = &["config", "--list", "-z"];

/// Environment that keeps Git from fetching an object it misses, because the repository config names
/// the command that does it. Git before 2.45 knows only the second variable.
pub const NO_FETCH_ENV: &[(&str, &str)] = &[("GIT_NO_LAZY_FETCH", "1"), ("GIT_ALLOW_PROTOCOL", "")];

/// First line of a failure in a partial clone, where another Git would download the files.
const MISSING_FILES: &str = "This is a partial clone, and files of this commit are not on this computer. To download them, run `git checkout` for this branch in a terminal.";

const CONFIG_LISTING_MAX_BYTES: usize = 1024 * 1024;

/// Error returned when a Git argument vector is not on the hardened read-only allowlist.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct GitArgsError(String);

impl GitArgsError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

/// Checks `args` against the read-only allowlist and puts the ADR-0009 options in front of them.
/// A command that [`reads_file_content`] also needs [`repository_command_overrides`].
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
        // Any other format can start Git inside a submodule, where that submodule's config applies.
        out.push("--submodule=short".to_owned());
        out.push("--ignore-submodules=dirty".to_owned());
    } else if subcommand == "status" {
        out.push("--ignore-submodules=dirty".to_owned());
    } else if subcommand == "cat-file" && !matches!(rest, ["-s", _]) {
        return Err(GitArgsError::new("Disallowed git cat-file action."));
    } else if subcommand == "config"
        && !matches!(
            rest,
            ["--local", "--no-includes", "--get", _]
                | ["--local", "--no-includes", "--null", "--get-regexp", _]
                | ["--show-scope", "--list", "-z"]
                | ["--list", "-z"]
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

/// Whether a read-only command compares file content, which runs the content filters.
pub fn reads_file_content(args: &[&str]) -> bool {
    let mut args = args.iter().filter(|arg| **arg != "--no-optional-locks");
    match args.next().copied() {
        Some("status" | "diff") => true,
        Some("ls-files") => args.take_while(|arg| **arg != "--").any(|arg| {
            arg.starts_with("--m")
                || (arg.starts_with('-') && !arg.starts_with("--") && arg.contains('m'))
        }),
        _ => false,
    }
}

/// Options that turn off every content filter and config-defined hook that `listing` attributes to
/// the repository itself. `listing` is the output of [`CONFIG_LISTING_ARGS`] when `scoped`, else of
/// [`UNSCOPED_CONFIG_LISTING_ARGS`]. A name that an option cannot express is an error, because the
/// command behind it would stay active.
pub fn repository_command_overrides(
    listing: &[u8],
    scoped: bool,
) -> Result<Vec<String>, GitArgsError> {
    let mut filters = BTreeSet::new();
    let mut hooks = BTreeSet::new();
    let mut fields = listing.split(|&byte| byte == 0);
    while let Some(first) = fields.next() {
        let entry = if scoped {
            let Some(entry) = fields.next() else {
                break;
            };
            if matches!(first, b"system" | b"global" | b"command") {
                continue;
            }
            entry
        } else {
            first
        };
        let key = entry.split(|&byte| byte == b'\n').next().unwrap_or(entry);
        let mut dots = key
            .iter()
            .enumerate()
            .filter_map(|(at, &byte)| (byte == b'.').then_some(at));
        let (Some(start), Some(end)) = (dots.next(), dots.next_back()) else {
            continue;
        };
        let section = key.get(..start).unwrap_or_default();
        let names = if section.eq_ignore_ascii_case(b"filter") {
            &mut filters
        } else if section.eq_ignore_ascii_case(b"hook") {
            &mut hooks
        } else {
            continue;
        };
        let name = key
            .get(start + 1..end)
            .and_then(|name| std::str::from_utf8(name).ok())
            .filter(|name| !name.contains('='))
            .ok_or_else(|| {
                GitArgsError::new("The repository config has a command that cannot be turned off.")
            })?;
        names.insert(name.to_owned());
    }
    let mut out = Vec::with_capacity(filters.len() * 8 + hooks.len() * 2);
    for name in filters {
        for setting in ["smudge=", "clean=", "process=", "required=false"] {
            out.push("-c".to_owned());
            out.push(format!("filter.{name}.{setting}"));
        }
    }
    for name in hooks {
        out.push("-c".to_owned());
        out.push(format!("hook.{name}.enabled=false"));
    }
    Ok(out)
}

/// Detailed outcome from running a hardened read-only Git subprocess.
#[derive(Debug)]
pub enum GitRunOutcome {
    Success {
        stdout: Vec<u8>,
        stderr: Vec<u8>,
    },
    /// `code` is absent when Sigo refused the command or a signal ended it.
    Failed {
        code: Option<i32>,
        stderr: Vec<u8>,
    },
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

/// Which config a read-only Git command uses besides the repository's own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitReadScope {
    /// The user's global config applies.
    UserConfig,
    /// No other config applies, so the output does not depend on the user's settings.
    RepositoryConfig,
    /// As `RepositoryConfig`, and the command compares commits only, never files on disk.
    CommittedData,
    /// As `CommittedData`, and `cwd` is the folder of the repository itself, such as `.git`. Git is
    /// told so: with `safe.bareRepository=explicit` it does not use a bare repository that it finds
    /// by itself, and before 2.44 not even a `.git` folder.
    RepositoryFolder,
}

impl GitReadScope {
    const fn is_committed_data(self) -> bool {
        matches!(self, Self::CommittedData | Self::RepositoryFolder)
    }
}

/// Runs a hardened read-only Git command with the user's global config, bounded stdout and stderr,
/// explicit cancellation, and deadline enforcement.
pub async fn run_readonly_git_full(
    args: &[&str],
    cwd: &Path,
    stdin_bytes: Option<&[u8]>,
    max_stdout_bytes: usize,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> GitRunOutcome {
    run_scoped_readonly_git(
        GitReadScope::UserConfig,
        args,
        cwd,
        stdin_bytes,
        max_stdout_bytes,
        timeout,
        cancel,
    )
    .await
}

/// As [`run_readonly_git_full`], with the config that `scope` names.
pub async fn run_scoped_readonly_git(
    scope: GitReadScope,
    args: &[&str],
    cwd: &Path,
    stdin_bytes: Option<&[u8]>,
    max_stdout_bytes: usize,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> GitRunOutcome {
    let started = Instant::now();
    let hardened = match build_hardened_readonly_git_args(args) {
        Ok(hardened) => hardened,
        Err(err) => return refused(&err),
    };
    let mut argv = Vec::new();
    if scope.is_committed_data() {
        argv.extend(
            [
                "--no-pager",
                "-c",
                "core.attributesFile=/dev/null",
                "-c",
                "core.bigFileThreshold=524288",
            ]
            .map(str::to_owned),
        );
    } else if reads_file_content(args) {
        match local_command_overrides(scope, cwd, timeout, cancel).await {
            Ok(overrides) => argv.extend(overrides),
            Err(outcome) => return outcome,
        }
    }
    argv.extend(hardened);
    run_git(
        readonly_command(scope, cwd, &argv),
        stdin_bytes,
        max_stdout_bytes,
        timeout.saturating_sub(started.elapsed()),
        cancel,
    )
    .await
}

/// Runs `git worktree add` or `git worktree remove`. Besides [`snapshot_worktree`],
/// [`restore_worktree`] and [`put_on_a_branch`] these are the only commands that write (ADR-0008).
/// `args` starts with the action. `git_dir` names the repository when `cwd` can be a bare one, which
/// Git does not use on its own. No hook, filter or submodule of the repository runs. The user's
/// system and global filters do, so `git-lfs` files are checked out with their content. Files that a
/// partial clone does not have are not fetched: the failure then says how to get them.
pub async fn run_worktree_git(
    args: &[&str],
    cwd: &Path,
    git_dir: Option<&str>,
    timeout: Duration,
) -> GitRunOutcome {
    if !matches!(args.first(), Some(&("add" | "remove"))) {
        return refused(&GitArgsError::new("Disallowed git worktree action."));
    }
    let (_keep_open, mut cancel) = watch::channel(false);
    let started = Instant::now();
    // Before it removes a worktree, Git reads the changes there with the config of that worktree.
    let checkout = match args {
        ["remove", .., path] if Path::new(path).is_dir() => Path::new(path),
        _ => cwd,
    };
    let mut argv =
        match local_command_overrides(GitReadScope::UserConfig, checkout, timeout, &mut cancel)
            .await
        {
            Ok(overrides) => overrides,
            Err(outcome) => return outcome,
        };
    argv.extend(git_dir.map(|dir| format!("--git-dir={dir}")));
    argv.extend(GIT_HARDENING.iter().map(|&arg| arg.to_owned()));
    argv.extend(
        [
            "-c",
            "protocol.ext.allow=never",
            "-c",
            "submodule.recurse=false",
            "-c",
            "gc.auto=0",
            "worktree",
        ]
        .map(str::to_owned),
    );
    argv.extend(args.iter().map(|&arg| arg.to_owned()));
    let outcome = run_git(
        base_command(cwd, &argv),
        None,
        STDERR_CAP_BYTES,
        timeout.saturating_sub(started.elapsed()),
        &mut cancel,
    )
    .await;
    match outcome {
        GitRunOutcome::Failed { code, stderr } if missed_an_object(&stderr) => {
            let mut said = format!("{MISSING_FILES}\n").into_bytes();
            said.extend(stderr);
            GitRunOutcome::Failed { code, stderr: said }
        }
        other => other,
    }
}

/// Makes a worktree at `path` that holds what [`snapshot_worktree`] recorded as `commit`, on a
/// detached `HEAD` at `head`, the commit that was checked out then. What was not committed is staged.
///
/// It writes in the new worktree only. When it fails, the caller removes what is there of it.
pub async fn restore_worktree(
    repository: &Path,
    path: &str,
    commit: &str,
    head: &str,
    timeout: Duration,
) -> GitRunOutcome {
    let started = Instant::now();
    let args = ["add", "--detach", path, commit];
    match run_worktree_git(&args, repository, None, timeout).await {
        GitRunOutcome::Success { .. } => {}
        failed => return failed,
    }
    // The index and the files stay as the snapshot has them.
    let mut argv: Vec<String> = GIT_HARDENING.iter().map(|&arg| arg.to_owned()).collect();
    argv.extend(["update-ref", "--no-deref", "HEAD", head].map(str::to_owned));
    let (_keep_open, mut cancel) = watch::channel(false);
    run_git(
        base_command(Path::new(path), &argv),
        None,
        STDERR_CAP_BYTES,
        timeout.saturating_sub(started.elapsed()),
        &mut cancel,
    )
    .await
}

/// Whether [`NO_FETCH_ENV`] stopped a fetch, as Git words it with `LC_ALL=C`.
fn missed_an_object(stderr: &[u8]) -> bool {
    let said = String::from_utf8_lossy(stderr);
    said.contains("lazy fetching disabled")
        || said
            .lines()
            .any(|line| line.starts_with("fatal: transport '") && line.ends_with("' not allowed"))
}

fn refused(err: &GitArgsError) -> GitRunOutcome {
    GitRunOutcome::Failed {
        code: None,
        stderr: err.to_string().into_bytes(),
    }
}

/// Reads the config of the repository at `cwd` and returns its [`repository_command_overrides`].
async fn local_command_overrides(
    scope: GitReadScope,
    cwd: &Path,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<String>, GitRunOutcome> {
    let started = Instant::now();
    let mut failure = GitRunOutcome::SpawnFailed;
    for (args, scoped) in [
        (CONFIG_LISTING_ARGS, true),
        (UNSCOPED_CONFIG_LISTING_ARGS, false),
    ] {
        let hardened = build_hardened_readonly_git_args(args).map_err(|err| refused(&err))?;
        let outcome = run_git(
            readonly_command(scope, cwd, &hardened),
            None,
            CONFIG_LISTING_MAX_BYTES,
            timeout.saturating_sub(started.elapsed()),
            cancel,
        )
        .await;
        match outcome {
            GitRunOutcome::Success { stdout, .. } => {
                return repository_command_overrides(&stdout, scoped).map_err(|err| refused(&err));
            }
            GitRunOutcome::MaxBufferExceeded => {
                return Err(refused(&GitArgsError::new(
                    "The repository config is too large.",
                )));
            }
            GitRunOutcome::Failed { .. } => failure = outcome,
            GitRunOutcome::Timeout | GitRunOutcome::Cancelled | GitRunOutcome::SpawnFailed => {
                return Err(outcome);
            }
        }
    }
    Err(failure)
}

/// Git in `cwd` without the `GIT_*` variables this process inherited, which could name another
/// repository or a command.
fn base_command(cwd: &Path, argv: &[String]) -> Command {
    let mut cmd = Command::new("git");
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(key);
        }
    }
    cmd.args(argv)
        .current_dir(cwd)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .envs(NO_FETCH_ENV.iter().copied());
    cmd
}

fn readonly_command(scope: GitReadScope, cwd: &Path, argv: &[String]) -> Command {
    let mut cmd = base_command(cwd, argv);
    if scope.is_committed_data() {
        cmd.env_clear();
        if let Some(path) = std::env::var_os("PATH") {
            cmd.env("PATH", path);
        }
        cmd.env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_LITERAL_PATHSPECS", "1")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .envs(NO_FETCH_ENV.iter().copied());
    }
    if scope == GitReadScope::RepositoryFolder {
        cmd.env("GIT_DIR", cwd);
    }
    if scope != GitReadScope::UserConfig {
        cmd.env("GIT_CONFIG_GLOBAL", "/dev/null");
    }
    cmd.env("GIT_CONFIG_NOSYSTEM", "1");
    cmd
}

async fn run_git(
    mut cmd: Command,
    stdin_bytes: Option<&[u8]>,
    max_stdout_bytes: usize,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> GitRunOutcome {
    if *cancel.borrow() {
        return GitRunOutcome::Cancelled;
    }
    cmd.stdin(if stdin_bytes.is_some() {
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
            Ok(status) => GitRunOutcome::Failed {
                code: status.code(),
                stderr,
            },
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

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    const ADR_0009_FLAGS: [&str; 5] = [
        "core.fsmonitor=false",
        "core.hooksPath=/dev/null",
        "diff.external=",
        "core.pager=cat",
        "safe.bareRepository=explicit",
    ];

    #[test]
    fn every_readonly_command_carries_the_hardening_options_before_its_subcommand() {
        for args in [
            &["rev-parse", "--show-toplevel"][..],
            &["--no-optional-locks", "status", "--porcelain=v2", "-z"],
            &["--no-optional-locks", "diff", "--numstat", "-z", "HEAD"],
            &["ls-files", "-z", "--others"],
            &["check-ignore", "-z", "--stdin"],
            &["symbolic-ref", "--quiet", "--short", "HEAD"],
            CONFIG_LISTING_ARGS,
        ] {
            let built = build_hardened_readonly_git_args(args).unwrap();
            for (at, flag) in ADR_0009_FLAGS.iter().enumerate() {
                assert_eq!(built[at * 2], "-c", "{args:?}");
                assert_eq!(built[at * 2 + 1], *flag, "{args:?}");
            }
        }
        for args in [&["status"][..], &["diff", "HEAD"]] {
            let built = build_hardened_readonly_git_args(args).unwrap();
            assert!(built.contains(&"--ignore-submodules=dirty".to_owned()));
        }
    }

    #[test]
    fn only_commands_that_compare_file_content_need_the_config_listing() {
        for args in [
            &["--no-optional-locks", "status"][..],
            &["diff", "HEAD"],
            &["ls-files", "-zm"],
            &["ls-files", "--modified"],
        ] {
            assert!(reads_file_content(args), "{args:?}");
        }
        for args in [
            &["ls-files", "-z", "--others", "--", "-m"][..],
            &["rev-parse", "HEAD"],
            CONFIG_LISTING_ARGS,
        ] {
            assert!(!reads_file_content(args), "{args:?}");
        }
    }

    #[test]
    fn overrides_cover_repository_filters_and_hooks_but_not_the_users_own() {
        let listing = b"global\0filter.lfs.clean\ngit-lfs clean\0\
            system\0filter.sys.clean\ncat\0\
            local\0FILTER.a.b.Clean\ntouch x\0\
            worktree\0hook.build.command\ntouch y\0\
            local\0core.bare\nfalse\0";
        assert_eq!(
            repository_command_overrides(listing, true).unwrap(),
            [
                "-c",
                "filter.a.b.smudge=",
                "-c",
                "filter.a.b.clean=",
                "-c",
                "filter.a.b.process=",
                "-c",
                "filter.a.b.required=false",
                "-c",
                "hook.build.enabled=false",
            ]
        );
        let unscoped = b"filter.lfs.clean\ngit-lfs clean\0core.bare\nfalse\0";
        assert_eq!(
            repository_command_overrides(unscoped, false).unwrap().len(),
            8
        );
    }

    #[test]
    fn a_filter_name_that_no_option_can_express_is_refused() {
        for listing in [
            &b"local\0filter.a=b.clean\ntouch x\0"[..],
            b"local\0filter.\xff.clean\ntouch x\0",
        ] {
            assert!(repository_command_overrides(listing, true).is_err());
        }
    }

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=Sigo Test", "-c", "user.email=test@sigo.sh"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn committed_repo(name: &str) -> std::path::PathBuf {
        let base = std::env::temp_dir().join(format!("sigo-git-{name}-{}", uuid::Uuid::new_v4()));
        let repo = base.join("repo");
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]);
        fs::write(repo.join("app.txt"), "one\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);
        base
    }

    async fn read(args: &[&str], cwd: &Path) -> GitRunOutcome {
        let (_keep_open, mut cancel) = watch::channel(false);
        run_readonly_git_full(
            args,
            cwd,
            None,
            64 * 1024,
            Duration::from_secs(20),
            &mut cancel,
        )
        .await
    }

    fn object_file(repo: &Path, object: &str) -> std::path::PathBuf {
        let out = std::process::Command::new("git")
            .args(["rev-parse", object])
            .current_dir(repo)
            .output()
            .unwrap();
        let id = String::from_utf8(out.stdout).unwrap();
        let (dir, file) = id.trim().split_at(2);
        repo.join(".git/objects").join(dir).join(file)
    }

    /// Makes the repository a partial clone whose transport is the harmless command `transport`.
    fn make_partial_clone(repo: &Path, url: &str, transport: (&str, &str)) {
        for (key, value) in [
            ("core.repositoryFormatVersion", "1"),
            ("extensions.partialClone", "origin"),
            ("remote.origin.promisor", "true"),
            ("remote.origin.url", url),
            transport,
        ] {
            git(repo, &["config", key, value]);
        }
    }

    /// A partial clone names its transport in the repository config, so a read never fetches.
    #[tokio::test]
    async fn a_missing_object_is_not_fetched() {
        let base = committed_repo("promisor");
        let repo = base.join("repo");
        let marker = base.join("ran-uploadpack");
        fs::remove_file(object_file(&repo, "HEAD:app.txt")).unwrap();
        let upload = format!("touch '{}'; false", marker.display());
        make_partial_clone(
            &repo,
            base.to_str().unwrap(),
            ("remote.origin.uploadpack", &upload),
        );
        fs::write(repo.join("app.txt"), "three\n").unwrap();
        let outcome = read(&["diff", "HEAD"], &repo).await;
        assert!(
            matches!(outcome, GitRunOutcome::Failed { .. }),
            "{outcome:?}"
        );
        assert!(!marker.exists(), "the transport command ran");
        fs::remove_dir_all(&base).unwrap();
    }

    /// The same for a checkout, which needs the files. It fails and says how to get them.
    #[tokio::test]
    async fn a_worktree_with_a_missing_object_is_not_fetched_and_names_the_next_step() {
        let base = committed_repo("promisor-worktree");
        let repo = base.join("repo");
        let marker = base.join("ran-ssh");
        fs::remove_file(object_file(&repo, "HEAD:app.txt")).unwrap();
        let ssh = format!("touch '{}'; false", marker.display());
        make_partial_clone(&repo, "ssh://host.invalid/repo", ("core.sshCommand", &ssh));
        let target = base.join("added");
        let outcome = run_worktree_git(
            &["add", "--detach", target.to_str().unwrap(), "HEAD"],
            &repo,
            None,
            Duration::from_secs(20),
        )
        .await;
        assert!(!marker.exists(), "the transport command ran");
        let GitRunOutcome::Failed { stderr, .. } = outcome else {
            panic!("expected a failure, got {outcome:?}");
        };
        let said = String::from_utf8(stderr).unwrap();
        assert!(
            said.lines().next().unwrap().contains("git checkout"),
            "{said}"
        );
        fs::remove_dir_all(&base).unwrap();
    }

    /// A directory that only looks like a repository, such as one committed into a clone, is not
    /// used as one.
    #[tokio::test]
    async fn an_embedded_bare_repository_is_not_used() {
        let base = committed_repo("bare");
        let bare = base.join("bare");
        git(&base, &["init", "-q", "--bare", "bare"]);
        let outcome = read(&["rev-parse", "--git-dir"], &bare).await;
        assert!(
            matches!(outcome, GitRunOutcome::Failed { .. }),
            "{outcome:?}"
        );
        fs::remove_dir_all(&base).unwrap();
    }

    #[tokio::test]
    async fn the_worktree_runner_refuses_other_actions() {
        let outcome =
            run_worktree_git(&["prune"], Path::new("/"), None, Duration::from_secs(5)).await;
        assert!(
            matches!(outcome, GitRunOutcome::Failed { .. }),
            "{outcome:?}"
        );
    }
}
