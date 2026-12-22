//! Hardened remote exec and core file-read helpers.

use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use herdr_client::error::CoreError;
use herdr_client::session::CoreRpcCallOptions;
use herdr_client::types::CoreErrorKind;
use serde_json::{Value, json};
use tokio::sync::watch;

use super::{
    ConnectedRemoteMachine, CoreFileReadFailure, DecodedExecResult, RemoteFileReadResult,
    WireExecResult, build_hardened_readonly_git_args, check_cancelled,
    is_machine_unavailable_core_error,
};
use crate::error::FilesError;

pub(crate) async fn exec_on_machine(
    machine: &ConnectedRemoteMachine,
    argv: &[String],
    cwd: Option<&str>,
    git_env: bool,
    stdin_bytes: Option<&[u8]>,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<DecodedExecResult, FilesError> {
    check_cancelled(cancel)?;
    let mut params = serde_json::Map::new();
    params.insert("argv".to_owned(), json!(argv));
    params.insert("on".to_owned(), json!(machine.machine_name));
    if let Some(dir) = cwd {
        params.insert("cwd".to_owned(), json!(dir));
    }
    if git_env {
        params.insert(
            "env".to_owned(),
            json!({
                "GIT_OPTIONAL_LOCKS": "0",
                "GIT_TERMINAL_PROMPT": "0",
                "GIT_PAGER": "cat",
            }),
        );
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
            return Err(FilesError::unavailable("Remote machine is disconnected."));
        }
        Err(err) => {
            return Err(FilesError::unavailable(format!(
                "Failed to execute remote command: {err}"
            )));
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
}

pub(crate) async fn exec_hardened_remote_git(
    machine: &ConnectedRemoteMachine,
    args: &[&str],
    cwd: &str,
    stdin_bytes: Option<&[u8]>,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<DecodedExecResult, FilesError> {
    let hardened = build_hardened_readonly_git_args(args)?;
    let mut argv = Vec::with_capacity(hardened.len().saturating_add(1));
    argv.push("git".to_owned());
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
            FilesError::unavailable("Remote machine is disconnected."),
        )),
        Err(CoreError::Rpc(rpc)) => match rpc.kind {
            CoreErrorKind::NotText => Err(CoreFileReadFailure::NotText),
            CoreErrorKind::NotFound => Err(CoreFileReadFailure::Error(FilesError::not_found(
                "File not found.",
            ))),
            CoreErrorKind::InvalidParams => Err(CoreFileReadFailure::Error(FilesError::not_file(
                "Path is not a regular file.",
            ))),
            _ => Err(CoreFileReadFailure::Error(FilesError::unavailable(
                "Could not read remote file.",
            ))),
        },
        Err(_) => Err(CoreFileReadFailure::Error(FilesError::unavailable(
            "Could not read remote file.",
        ))),
    }
}
