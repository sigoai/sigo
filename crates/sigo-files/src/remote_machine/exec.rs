//! Hardened remote exec and core file-read helpers.

use sigo_types::BoxFuture;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use herdr_client::error::CoreError;
use herdr_client::session::CoreRpcCallOptions;
use herdr_client::types::CoreErrorKind;
use serde_json::{Value, json};
use sigo_git::{
    CONFIG_LISTING_ARGS, NO_FETCH_ENV, UNSCOPED_CONFIG_LISTING_ARGS,
    build_hardened_readonly_git_args, reads_file_content, repository_command_overrides,
};
use tokio::sync::watch;

use super::{
    ConnectedRemoteMachine, CoreFileReadFailure, DecodedExecResult, RemoteFileReadResult,
    WireExecResult, check_cancelled, is_machine_unavailable_core_error,
};
use crate::error::FilesError;

pub(crate) fn exec_on_machine<'a>(
    machine: &'a ConnectedRemoteMachine,
    argv: &'a [String],
    cwd: Option<&'a str>,
    git_env: bool,
    stdin_bytes: Option<&'a [u8]>,
    timeout_secs: u32,
    cancel: &'a mut watch::Receiver<bool>,
) -> BoxFuture<'a, Result<DecodedExecResult, FilesError>> {
    Box::pin(async move {
        check_cancelled(cancel)?;
        let mut params = serde_json::Map::new();
        params.insert("argv".to_owned(), json!(argv));
        params.insert("on".to_owned(), json!(machine.machine_name));
        if let Some(dir) = cwd {
            params.insert("cwd".to_owned(), json!(dir));
        }
        if git_env {
            let env: serde_json::Map<String, Value> = [
                ("GIT_OPTIONAL_LOCKS", "0"),
                ("GIT_TERMINAL_PROMPT", "0"),
                ("GIT_PAGER", "cat"),
            ]
            .iter()
            .chain(NO_FETCH_ENV)
            .map(|&(name, value)| (name.to_owned(), json!(value)))
            .collect();
            params.insert("env".to_owned(), Value::Object(env));
        }
        if let Some(input) = stdin_bytes {
            params.insert("input".to_owned(), json!(BASE64_STD.encode(input)));
        }
        let timeout_secs = timeout_secs.max(1);
        params.insert("timeout".to_owned(), json!(timeout_secs));

        let payload = Value::Object(params);
        let rpc_fut = machine.session.call_typed::<Value, WireExecResult>(
            "machine.exec",
            &payload,
            CoreRpcCallOptions {
                write: true,
                timeout: Some(Duration::from_secs(u64::from(timeout_secs) + 2)),
            },
        );

        let res = tokio::select! {
            biased;
            _ = cancel.wait_for(|&c| c) => return Err(FilesError::cancelled()),
            r = rpc_fut => r,
        };

        let wire = match res {
            Ok(w) => w,
            Err(err) if is_machine_unavailable_core_error(&err) => {
                return Err(
                    FilesError::unavailable("Remote machine is disconnected.").with_source(err)
                );
            }
            Err(err) => {
                return Err(FilesError::unavailable(format!(
                    "Failed to execute remote command: {err}"
                ))
                .with_source(err));
            }
        };

        check_cancelled(cancel)?;
        Ok(DecodedExecResult {
            code: wire.code,
            stdout: BASE64_STD.decode(&wire.stdout).unwrap_or_default(),
            stderr: BASE64_STD.decode(&wire.stderr).unwrap_or_default(),
            timed_out: wire.timed_out,
            truncated: wire.truncated,
        })
    })
}

/// Runs a hardened read-only Git command on a Remote machine. Commands and filters that the
/// repository config names do not run (ADR-0009).
pub(crate) fn exec_hardened_remote_git<'a>(
    machine: &'a ConnectedRemoteMachine,
    args: &'a [&'a str],
    cwd: &'a str,
    stdin_bytes: Option<&'a [u8]>,
    timeout_secs: u32,
    cancel: &'a mut watch::Receiver<bool>,
) -> BoxFuture<'a, Result<DecodedExecResult, FilesError>> {
    Box::pin(async move {
        if !reads_file_content(args) {
            return exec_remote_git(machine, &[], args, cwd, stdin_bytes, timeout_secs, cancel)
                .await;
        }
        let started = Instant::now();
        let overrides = remote_command_overrides(machine, cwd, timeout_secs, cancel).await?;
        let spent = u32::try_from(started.elapsed().as_secs()).unwrap_or(u32::MAX);
        let remaining = timeout_secs.saturating_sub(spent);
        exec_remote_git(
            machine,
            &overrides,
            args,
            cwd,
            stdin_bytes,
            remaining,
            cancel,
        )
        .await
    })
}

async fn remote_command_overrides(
    machine: &ConnectedRemoteMachine,
    cwd: &str,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<String>, FilesError> {
    for (args, scoped) in [
        (CONFIG_LISTING_ARGS, true),
        (UNSCOPED_CONFIG_LISTING_ARGS, false),
    ] {
        let listing = exec_remote_git(machine, &[], args, cwd, None, timeout_secs, cancel).await?;
        if listing.code == Some(0) {
            return repository_command_overrides(&listing.stdout, scoped)
                .map_err(|err| FilesError::unavailable(err.to_string()).with_source(err));
        }
    }
    Err(FilesError::unavailable(
        "Could not read the remote Git configuration.",
    ))
}

async fn exec_remote_git(
    machine: &ConnectedRemoteMachine,
    overrides: &[String],
    args: &[&str],
    cwd: &str,
    stdin_bytes: Option<&[u8]>,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<DecodedExecResult, FilesError> {
    let hardened = build_hardened_readonly_git_args(args)
        .map_err(|err| FilesError::internal_error(err.to_string()).with_source(err))?;
    let mut argv = vec!["git".to_owned()];
    argv.extend_from_slice(overrides);
    argv.extend(hardened);

    let result = exec_on_machine(
        machine,
        &argv,
        Some(cwd),
        true,
        stdin_bytes,
        timeout_secs,
        cancel,
    )
    .await?;
    if result.timed_out {
        return Err(FilesError::timeout("Remote git command timed out."));
    }
    if result.truncated {
        return Err(FilesError::unavailable(
            "Remote git output exceeded maximum buffer.",
        ));
    }
    Ok(result)
}

pub(crate) async fn read_core_file_on_machine(
    machine: &ConnectedRemoteMachine,
    abs_path: &str,
    offset: Option<u64>,
    limit: Option<u64>,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<RemoteFileReadResult, CoreFileReadFailure> {
    if *cancel.borrow() {
        return Err(CoreFileReadFailure::Error(FilesError::cancelled()));
    }
    let mut params = serde_json::Map::new();
    params.insert("path".to_owned(), json!(abs_path));
    params.insert("on".to_owned(), json!(machine.machine_name));
    if let Some(o) = offset {
        params.insert("offset".to_owned(), json!(o));
    }
    if let Some(l) = limit {
        params.insert("limit".to_owned(), json!(l));
    }

    let payload = Value::Object(params);
    let rpc_fut = machine.session.call_typed::<Value, RemoteFileReadResult>(
        "file.read",
        &payload,
        CoreRpcCallOptions {
            write: false,
            timeout: Some(timeout),
        },
    );

    let res = tokio::select! {
        biased;
        _ = cancel.wait_for(|&c| c) => {
            return Err(CoreFileReadFailure::Error(FilesError::cancelled()));
        }
        r = rpc_fut => r,
    };

    match res {
        Ok(read) => Ok(read),
        Err(err) if is_machine_unavailable_core_error(&err) => Err(CoreFileReadFailure::Error(
            FilesError::unavailable("Remote machine is disconnected.").with_source(err),
        )),
        Err(err) => {
            let failure = match &err {
                CoreError::Rpc(rpc) => match rpc.kind {
                    CoreErrorKind::NotText => return Err(CoreFileReadFailure::NotText),
                    CoreErrorKind::NotFound => FilesError::not_found("File not found."),
                    CoreErrorKind::InvalidParams => {
                        FilesError::not_file("Path is not a regular file.")
                    }
                    _ => FilesError::unavailable("Could not read remote file."),
                },
                _ => FilesError::unavailable("Could not read remote file."),
            };
            Err(CoreFileReadFailure::Error(failure.with_source(err)))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use crate::model::{ChangesSnapshot, ChangesUnavailableReason};
    use herdr_client::session::{CoreSession, CoreSessionOptions};
    use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
    use tokio::net::UnixListener;

    use super::super::compute_remote_working_tree_changes;
    use super::*;

    /// Answers `machine.exec` by running the command here. With `old_git` it knows no config
    /// scopes, as Git before 2.26.
    async fn serve_machine(listener: UnixListener, old_git: bool) {
        let (stream, _) = listener.accept().await.unwrap();
        let (reader, mut writer) = stream.into_split();
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let request: Value = serde_json::from_str(&line).unwrap();
            let result = if request["method"] == "machine.exec" {
                let params = &request["params"];
                let argv: Vec<&str> = params["argv"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|arg| arg.as_str().unwrap())
                    .collect();
                if old_git && argv.contains(&"--show-scope") {
                    json!({ "code": 129, "stdout": "", "stderr": "" })
                } else {
                    let out = std::process::Command::new(argv[0])
                        .args(&argv[1..])
                        .current_dir(params["cwd"].as_str().unwrap())
                        .envs(params["env"].as_object().into_iter().flatten().map(
                            |(name, value)| (name.clone(), value.as_str().unwrap().to_owned()),
                        ))
                        .output()
                        .unwrap();
                    json!({
                        "code": out.status.code(),
                        "stdout": BASE64_STD.encode(&out.stdout),
                        "stderr": BASE64_STD.encode(&out.stderr),
                    })
                }
            } else {
                json!({ "generation": 1, "core": { "id": "core-1" }, "framed": false })
            };
            let mut reply =
                json!({ "jsonrpc": "2.0", "id": request["id"], "result": result }).to_string();
            reply.push('\n');
            writer.write_all(reply.as_bytes()).await.unwrap();
        }
    }

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=Sigo Test", "-c", "user.email=test@sigo.sh"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {out:?}");
    }

    /// The changes of `base/repo` as a Remote machine reports them.
    async fn read_changes(
        base: &Path,
        old_git: bool,
    ) -> Result<ChangesSnapshot, ChangesUnavailableReason> {
        let socket = base.join("core.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let read = async {
            let options = CoreSessionOptions {
                framed: false,
                ..CoreSessionOptions::default()
            };
            let machine = ConnectedRemoteMachine {
                session: CoreSession::connect(&socket, options).await.unwrap(),
                machine_name: "box".to_owned(),
            };
            let (_keep_open, mut cancel) = watch::channel(false);
            compute_remote_working_tree_changes(
                &machine,
                &"h1".parse().unwrap(),
                base.join("repo").to_str().unwrap(),
                20,
                &mut cancel,
            )
            .await
        };
        tokio::select! {
            changes = read => changes,
            () = serve_machine(listener, old_git) => panic!("the core went away"),
        }
    }

    /// A partial clone names its transport in the repository config, so a read on a Remote machine
    /// never fetches either (SIGO-1230).
    #[tokio::test]
    async fn a_missing_object_is_not_fetched_on_a_remote_machine() {
        let base = std::env::temp_dir().join(format!("sigo-rp-{}", uuid::Uuid::new_v4().simple()));
        let repo = base.join("repo");
        let marker = base.join("ran-uploadpack");
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]);
        fs::write(repo.join("app.txt"), "one\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);
        let blob = std::process::Command::new("git")
            .args(["rev-parse", "HEAD:app.txt"])
            .current_dir(&repo)
            .output()
            .unwrap();
        let blob = String::from_utf8(blob.stdout).unwrap();
        let (dir, file) = blob.trim().split_at(2);
        fs::remove_file(repo.join(".git/objects").join(dir).join(file)).unwrap();
        let upload = format!("touch '{}'; false", marker.display());
        for (key, value) in [
            ("core.repositoryFormatVersion", "1"),
            ("extensions.partialClone", "origin"),
            ("remote.origin.promisor", "true"),
            ("remote.origin.url", base.to_str().unwrap()),
            ("remote.origin.uploadpack", &upload),
        ] {
            git(&repo, &["config", key, value]);
        }
        fs::write(repo.join("app.txt"), "three\n").unwrap();
        let changes = read_changes(&base, false).await;
        assert!(!marker.exists(), "the transport command ran");
        assert_eq!(changes.unwrap_err(), ChangesUnavailableReason::Failed);
        fs::remove_dir_all(&base).unwrap();
    }

    /// Reading the changes of a repository on a Remote machine never runs a command its config
    /// names, whichever Git the machine has (SIGO-1260).
    #[tokio::test]
    async fn remote_changes_do_not_run_repository_commands() {
        for old_git in [false, true] {
            let base =
                std::env::temp_dir().join(format!("sigo-rg-{}", uuid::Uuid::new_v4().simple()));
            let repo = base.join("repo");
            fs::create_dir_all(&repo).unwrap();
            git(&repo, &["init", "-q"]);
            fs::write(repo.join("app.txt"), "one\n").unwrap();
            fs::write(repo.join(".gitattributes"), "*.txt filter=trap\n").unwrap();
            git(&repo, &["add", "."]);
            git(&repo, &["commit", "-q", "-m", "init"]);
            let marker = |name: &str| base.join(format!("ran-{name}"));
            for (key, name, then) in [
                ("filter.trap.clean", "clean", "cat"),
                ("core.fsmonitor", "fsmonitor", "false"),
            ] {
                let command = format!("touch '{}'; {then}", marker(name).display());
                git(&repo, &["config", key, &command]);
            }
            fs::write(repo.join("app.txt"), "two\n").unwrap();

            let changes = read_changes(&base, old_git).await.unwrap();
            let mut ran = ["clean", "fsmonitor"].to_vec();
            ran.retain(|name| marker(name).exists());
            assert!(
                ran.is_empty(),
                "commands ran with old_git {old_git}: {ran:?}"
            );
            let paths: Vec<&str> = changes.entries.iter().map(|e| e.path.as_str()).collect();
            assert_eq!(paths, ["app.txt"]);
            fs::remove_dir_all(&base).unwrap();
        }
    }
}
