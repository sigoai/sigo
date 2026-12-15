//! Descriptor-driven `sigo api <procedure> [--yes]` calling any daemon Protobuf RPC
//! dynamically using the compiled `FileDescriptorSet` from `proto/` (ADR-0063, ADR-0072).

use std::collections::HashMap;
use std::io::{self, IsTerminal, Read, Write};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Map, Value};
use sigo_channel::error::RpcError;
use sigo_channel::rpc::StatusCode;
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_protocol::descriptor::{DescriptorRegistry, ResolveMethodError};

use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::terminal::{build_current_thread_runtime, map_daemon_connect_error};

const MAX_INPUT_BYTES: usize = 64 * 1024;
const API_HELP: &str = "sigo api --help";
const LOCAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const UNARY_CALL_TIMEOUT: Duration = Duration::from_secs(20);
const STREAM_CALL_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiResultRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    procedure: &'a str,
    result: &'a Value,
}

fn read_stdin_json(mut reader: impl Read, is_tty: bool) -> Result<Value, CliError> {
    if is_tty {
        return Ok(Value::Object(Map::new()));
    }

    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let n = reader.read(&mut chunk).map_err(|_| {
            CliError::new(
                ErrorCode::Usage,
                "Provide one UTF-8 JSON value on stdin.",
                API_HELP,
            )
        })?;
        if n == 0 {
            break;
        }
        if buf.len().saturating_add(n) > MAX_INPUT_BYTES {
            return Err(CliError::new(
                ErrorCode::Usage,
                "API input exceeds 64 KiB.",
                API_HELP,
            ));
        }
        buf.extend_from_slice(&chunk[..n]);
    }

    if buf.is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    let text = String::from_utf8(buf).map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "Provide one UTF-8 JSON value on stdin.",
            API_HELP,
        )
    })?;
    if text.trim().is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    serde_json::from_str::<Value>(&text).map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "Provide one UTF-8 JSON value on stdin.",
            API_HELP,
        )
    })
}

fn confirm_mutating(
    yes: bool,
    procedure: &str,
    stdin_is_tty: bool,
    stderr_is_tty: bool,
    json: bool,
) -> Result<(), CliError> {
    if yes {
        return Ok(());
    }
    let next = format!("sigo api {procedure} --yes");
    if json || !stdin_is_tty || !stderr_is_tty {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Pass --yes to run a mutating procedure non-interactively.",
            next,
        ));
    }

    let mut stderr = io::stderr().lock();
    let _ = write!(stderr, "Run mutating procedure {procedure}? [y/N] ");
    let _ = stderr.flush();
    let mut line = String::new();
    let _ = io::stdin().read_line(&mut line);
    let answer = line.trim().to_ascii_lowercase();
    if answer == "y" || answer == "yes" {
        Ok(())
    } else {
        Err(CliError::new(ErrorCode::Failed, "Canceled.", next))
    }
}

/// Maps a structured Protobuf `sigo.rpc.v1.Trailer` error to a stable ADR-0063 `CliError` and exit code.
pub fn map_trailer_error(
    status: i32,
    domain_code: &str,
    message: &str,
    details: &HashMap<String, String>,
) -> CliError {
    let status_enum = StatusCode::try_from(status).unwrap_or(StatusCode::Unspecified);
    let request_id = details
        .get("request_id")
        .or_else(|| details.get("requestId"))
        .filter(|v| !v.is_empty())
        .cloned();

    let (code, default_message, default_next) = match domain_code {
        "approval_required" => (
            ErrorCode::ApprovalRequired,
            "This operation requires approval.",
            "Approve the pending request and retry.",
        ),
        "sign_in_required" | "unauthenticated" => (
            ErrorCode::SignInRequired,
            "Sign in to call this procedure.",
            "sigo login",
        ),
        "account_mismatch" => (
            ErrorCode::AccountMismatch,
            "This computer is linked to a different account.",
            "sigo status",
        ),
        "computer_offline" | "core_unavailable" | "runtime_unavailable" => (
            ErrorCode::ComputerOffline,
            "The selected Computer or service is unavailable.",
            "sigo status",
        ),
        "remote_write_disabled" => (
            ErrorCode::RemoteWriteDisabled,
            "Remote writes are disabled on this Computer.",
            "Enable remote writes and retry.",
        ),
        "document_conflict" => (
            ErrorCode::DocumentConflict,
            "The resource changed concurrently.",
            "Refresh and retry.",
        ),
        "wait_timeout" => (
            ErrorCode::WaitTimeout,
            "Timed out waiting for the procedure.",
            "Retry the command.",
        ),
        "cloud_wake_failed" => (
            ErrorCode::CloudWakeFailed,
            "Could not wake the cloud Computer.",
            "sigo status",
        ),
        "usage" | "invalid_argument" | "invalid_input" => (
            ErrorCode::Usage,
            "JSON input does not match the procedure contract.",
            API_HELP,
        ),
        "update_client" => (
            ErrorCode::Failed,
            "The local Computer service requires a newer Sigo CLI.",
            "sigo update",
        ),
        "update_daemon" => (
            ErrorCode::Failed,
            "The CLI and Computer service could not negotiate the procedure.",
            "Update Sigo and restart the Computer service.",
        ),
        "permission_denied" => (
            ErrorCode::Failed,
            "Permission denied by the local Computer service.",
            "sigo doctor",
        ),
        _ => match status_enum {
            StatusCode::InvalidArgument => (
                ErrorCode::Usage,
                "JSON input does not match the procedure contract.",
                API_HELP,
            ),
            StatusCode::Unauthenticated => (
                ErrorCode::SignInRequired,
                "Sign in to call this procedure.",
                "sigo login",
            ),
            StatusCode::Unavailable => (
                ErrorCode::ComputerOffline,
                "The Computer service or backing core is unavailable.",
                "sigo status",
            ),
            StatusCode::DeadlineExceeded => (
                ErrorCode::WaitTimeout,
                "Timed out waiting for the procedure.",
                "Retry the command.",
            ),
            StatusCode::Conflict | StatusCode::AlreadyExists => (
                ErrorCode::DocumentConflict,
                "The resource changed concurrently.",
                "Refresh and retry.",
            ),
            StatusCode::Unimplemented => (
                ErrorCode::Failed,
                "The CLI and Computer service could not negotiate the procedure.",
                "Update Sigo and restart the Computer service.",
            ),
            StatusCode::PermissionDenied => (
                ErrorCode::Failed,
                "Permission denied by the local Computer service.",
                "sigo doctor",
            ),
            _ => (
                ErrorCode::Failed,
                "The procedure call failed.",
                "Check the Computer service with sigo status.",
            ),
        },
    };

    let final_message = if message.trim().is_empty() {
        default_message.to_owned()
    } else {
        message.to_owned()
    };
    let final_next = details
        .get("next")
        .filter(|v| !v.is_empty())
        .cloned()
        .unwrap_or_else(|| default_next.to_owned());

    let mut err = CliError::new(code, final_message, final_next);
    err.request_id = request_id;
    err
}

fn map_api_rpc_error(err: RpcError) -> CliError {
    match err {
        RpcError::Status {
            status,
            domain_code,
            message,
            details,
        } => map_trailer_error(status, &domain_code, &message, &details),
        RpcError::DeadlineExceeded => CliError::new(
            ErrorCode::WaitTimeout,
            "Timed out waiting for the procedure.",
            "Check the Computer service with sigo status.",
        ),
        _ => CliError::new(
            ErrorCode::Failed,
            "Could not confirm a valid procedure reply.",
            "Check the Computer service with sigo status.",
        ),
    }
}

fn map_api_connect_error(err: LocalClientError) -> CliError {
    match err {
        LocalClientError::Permissions(sigo_daemon::paths::SocketPermissionError::Missing)
        | LocalClientError::Connect(_) => CliError::new(
            ErrorCode::ComputerOffline,
            "The Computer service is not running.",
            "sigo daemon run",
        ),
        other => map_daemon_connect_error(other),
    }
}

/// Runs `sigo api <procedure> [--yes]`.
pub fn run_api(procedure: String, yes: bool, output: &mut OutputWriter<'_>) -> ExitCode {
    let stdin_is_tty = io::stdin().is_terminal();
    let stderr_is_tty = io::stderr().is_terminal();

    // 1. Validate stdin size & JSON syntax before looking up or connecting (never leak values).
    let input_json = match read_stdin_json(io::stdin().lock(), stdin_is_tty) {
        Ok(val) => val,
        Err(err) => return output.failure(&err),
    };

    // 2. Look up procedure dynamically in the embedded FileDescriptorSet.
    let registry = DescriptorRegistry::load();
    let method = match registry.resolve_method(&procedure) {
        Ok(method) => method,
        Err(ResolveMethodError::Unknown) => {
            return output.failure(&CliError::new(
                ErrorCode::Usage,
                "Unknown native procedure.",
                API_HELP,
            ));
        }
        Err(ResolveMethodError::Ambiguous(candidates)) => {
            return output.failure(&CliError::new(
                ErrorCode::Usage,
                format!(
                    "Ambiguous native procedure. Use a full method path: {}.",
                    candidates.join(", ")
                ),
                API_HELP,
            ));
        }
    };

    if method.client_streaming {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Client-streaming procedures are not supported by sigo api.",
            API_HELP,
        ));
    }

    // 3. Strictly encode JSON input against the method's request descriptor before connecting.
    let req_bytes = match registry.encode_json_to_proto(&method.input_type, &input_json) {
        Ok(bytes) => bytes,
        Err(_) => {
            return output.failure(&CliError::new(
                ErrorCode::Usage,
                "JSON input does not match the procedure contract.",
                API_HELP,
            ));
        }
    };

    // 4. Enforce `--yes` (or interactive confirmation) for mutating procedures before connecting.
    if method.is_mutating
        && let Err(err) = confirm_mutating(
            yes,
            &procedure,
            stdin_is_tty,
            stderr_is_tty,
            output.is_json(),
        )
    {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let call_result = rt.block_on(async {
        let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
            .await
            .map_err(map_api_connect_error)?;

        if method.server_streaming {
            let mut stream = match client
                .call_server_stream_bytes(&method.full_path, req_bytes, STREAM_CALL_TIMEOUT)
                .await
            {
                Ok(s) => s,
                Err(err) => {
                    client.close();
                    return Err(map_api_rpc_error(err));
                }
            };
            while let Some(frame_bytes) = match stream.recv_response_bytes().await {
                Ok(frame) => frame,
                Err(err) => {
                    client.close();
                    return Err(map_api_rpc_error(err));
                }
            } {
                let decoded = match registry.decode_proto_to_json(&method.output_type, &frame_bytes)
                {
                    Ok(val) => val,
                    Err(_) => {
                        stream.cancel();
                        client.close();
                        return Err(CliError::new(
                            ErrorCode::Failed,
                            "Could not confirm a valid procedure reply.",
                            "Check the Computer service with sigo status.",
                        ));
                    }
                };
                output.record(&ApiResultRecord {
                    record_type: "api_result",
                    procedure: &procedure,
                    result: &decoded,
                });
            }
            client.close();
            Ok(())
        } else {
            let resp_bytes = match client
                .call_unary_bytes(&method.full_path, req_bytes, UNARY_CALL_TIMEOUT)
                .await
            {
                Ok(bytes) => bytes,
                Err(err) => {
                    client.close();
                    return Err(map_api_rpc_error(err));
                }
            };
            client.close();

            let decoded = registry
                .decode_proto_to_json(&method.output_type, &resp_bytes)
                .map_err(|_| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Could not confirm a valid procedure reply.",
                        "Check the Computer service with sigo status.",
                    )
                })?;

            output.record(&ApiResultRecord {
                record_type: "api_result",
                procedure: &procedure,
                result: &decoded,
            });
            Ok(())
        }
    });

    match call_result {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_structured_trailers_to_stable_adr0063_exit_codes() {
        let mut details = HashMap::new();
        details.insert("request_id".to_owned(), "req-123".to_owned());

        let approval = map_trailer_error(
            StatusCode::PermissionDenied as i32,
            "approval_required",
            "Approval needed",
            &details,
        );
        assert_eq!(approval.code, ErrorCode::ApprovalRequired);
        assert_eq!(approval.code.exit_code(), ExitCode::ApprovalRequired);
        assert_eq!(approval.request_id.as_deref(), Some("req-123"));

        let offline = map_trailer_error(
            StatusCode::Unavailable as i32,
            "core_unavailable",
            "",
            &HashMap::new(),
        );
        assert_eq!(offline.code, ErrorCode::ComputerOffline);
        assert_eq!(offline.code.exit_code(), ExitCode::ComputerOffline);

        let usage = map_trailer_error(
            StatusCode::InvalidArgument as i32,
            "",
            "Bad arg",
            &HashMap::new(),
        );
        assert_eq!(usage.code, ErrorCode::Usage);
        assert_eq!(usage.code.exit_code(), ExitCode::Usage);

        let timeout =
            map_trailer_error(StatusCode::DeadlineExceeded as i32, "", "", &HashMap::new());
        assert_eq!(timeout.code, ErrorCode::WaitTimeout);
        assert_eq!(timeout.code.exit_code(), ExitCode::WaitTimeout);

        let conflict = map_trailer_error(StatusCode::Conflict as i32, "", "", &HashMap::new());
        assert_eq!(conflict.code, ErrorCode::DocumentConflict);
        assert_eq!(conflict.code.exit_code(), ExitCode::DocumentConflict);

        let sign_in =
            map_trailer_error(StatusCode::Unauthenticated as i32, "", "", &HashMap::new());
        assert_eq!(sign_in.code, ErrorCode::SignInRequired);
        assert_eq!(sign_in.code.exit_code(), ExitCode::SignInRequired);
    }

    #[test]
    fn stdin_validation_enforces_size_limit_and_does_not_leak_values() {
        let huge = vec![b' '; MAX_INPUT_BYTES + 1];
        let err = read_stdin_json(huge.as_slice(), false).unwrap_err();
        assert_eq!(err.code, ErrorCode::Usage);

        let bad_json = b"{\"secret\":\"private-input\"";
        let err = read_stdin_json(bad_json.as_slice(), false).unwrap_err();
        assert_eq!(err.code, ErrorCode::Usage);
        assert!(!err.message.contains("private-input"));

        let empty = read_stdin_json(&b""[..], false).unwrap();
        assert_eq!(empty, Value::Object(Map::new()));
    }
}
