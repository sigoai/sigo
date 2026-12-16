//! Descriptor-driven `sigo api <procedure> [--yes]` calling any daemon Protobuf RPC
//! dynamically using the compiled `FileDescriptorSet` from `proto/` (ADR-0063, ADR-0072).

use std::collections::HashMap;
use std::io::{self, IsTerminal, Read, Write};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sigo_channel::error::RpcError;
use sigo_channel::rpc::StatusCode;
use sigo_daemon::agents::inbox::{AgentState, InboxEntry, entry_from_proto};
use sigo_daemon::agents::projection::{
    MAX_AGENT_WAIT_MS, is_valid_quick_reply_key, is_valid_quick_reply_text,
};
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_protocol::access::v1::{
    ApproveOwnerDeviceRequest, PendingApproval, RevokedDevice, TrustedDevice,
};
use sigo_protocol::descriptor::{DescriptorRegistry, ResolveMethodError};
use sigo_protocol::environment::v1::{
    RemoteAgentWaitEventKind, RemoteComputerOutcome, WaitRemoteAgentResponse,
};
use sigo_protocol::terminal::v1::{ExecProgramRequest, SendInputRequest, TerminalRef};
use sigo_protocol::terminals::v1::{
    AgentRequest as ProtoAgentRequest, AgentTerminalRef, ReplyAgentRequest, ReplyInputKind,
    StopAgentRequest, WaitAgentEventKind, WaitAgentRequest, WaitAgentResponse,
};
use sigo_records::records::MAX_TERMINAL_INPUT_CHUNK_BYTES;

use crate::agent::agent_failure;
use crate::codes::{ErrorCode, ExitCode};
use crate::computer::{CatalogEntry, ComputerCatalog, load_computer_catalog, select_computer};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{
    exec_remote_terminal_program, list_remote_agents, open_remote_agent_wait,
    pending_remote_approval_error, remote_agent_entry_to_proto, reply_remote_agent,
    report_remote_failure, send_remote_terminal_input, stop_remote_agent,
};
use crate::terminal::{
    build_current_thread_runtime, map_daemon_connect_error, terminal_write_error,
};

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
            "The operation requires approval in Inbox.",
            "Open Inbox to review the Request.",
        ),
        "caller_identity_unavailable" => (
            ErrorCode::Failed,
            "The Computer service could not verify the calling process.",
            "Check the local core and try again from an ordinary shell.",
        ),
        "approval_unavailable" => (
            ErrorCode::Failed,
            "The Computer service could not create an approval Request.",
            "Resolve pending Requests in Inbox and try again.",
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApiTerminalRef {
    environment_id: String,
    core_id: String,
    address: String,
}

impl ApiTerminalRef {
    fn is_valid(&self) -> bool {
        !self.environment_id.is_empty() && !self.core_id.is_empty() && !self.address.is_empty()
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum ApiTerminalWriteOperation {
    Send {
        reference: ApiTerminalRef,
        text: String,
    },
    Exec {
        reference: ApiTerminalRef,
        argv: Vec<String>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "scope", rename_all = "camelCase", deny_unknown_fields)]
enum ApiTerminalWriteInput {
    Owner {
        operation: ApiTerminalWriteOperation,
    },
    Remote {
        computer: String,
        operation: ApiTerminalWriteOperation,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApiWaitAgentTarget {
    reference: ApiTerminalRef,
    created_at: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApiAgentRequestInput {
    reference: ApiTerminalRef,
    created_at: u64,
    turn: u64,
    blocked_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum ApiReplyInput {
    Text { text: String },
    Key { key: String },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApiStopAgentTarget {
    reference: ApiTerminalRef,
    created_at: Option<u64>,
    turn: u64,
    state: Option<String>,
    since: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum ApiAgentOperation {
    List,
    #[serde(rename_all = "camelCase")]
    Wait {
        agent: ApiWaitAgentTarget,
        timeout_ms: u64,
    },
    Reply {
        request: ApiAgentRequestInput,
        input: ApiReplyInput,
    },
    Stop {
        agent: ApiStopAgentTarget,
    },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "scope", rename_all = "camelCase", deny_unknown_fields)]
enum ApiAgentCommandInput {
    Owner {
        operation: ApiAgentOperation,
    },
    Remote {
        computer: String,
        operation: ApiAgentOperation,
    },
}

fn contract_usage_error() -> CliError {
    CliError::new(
        ErrorCode::Usage,
        "JSON input does not match the procedure contract.",
        API_HELP,
    )
}

fn is_valid_computer_selector(selector: &str) -> bool {
    !selector.is_empty() && selector.len() <= 512
}

fn parse_agent_state_str(raw: &str) -> Option<AgentState> {
    match raw {
        "idle" => Some(AgentState::Idle),
        "working" => Some(AgentState::Working),
        "done" => Some(AgentState::Done),
        "blocked" => Some(AgentState::Blocked),
        "error" => Some(AgentState::Error),
        _ => None,
    }
}

fn api_agent_entry_json(entry: &InboxEntry) -> Value {
    let state = entry.state.map(|s| match s {
        AgentState::Idle => "idle",
        AgentState::Working => "working",
        AgentState::Done => "done",
        AgentState::Blocked => "blocked",
        AgentState::Error => "error",
    });
    let group = match entry.group {
        sigo_daemon::agents::inbox::InboxGroup::Attention => "attention",
        sigo_daemon::agents::inbox::InboxGroup::Done => "done",
        sigo_daemon::agents::inbox::InboxGroup::Active => "active",
        sigo_daemon::agents::inbox::InboxGroup::Idle => "idle",
    };
    json!({
        "reference": {
            "environmentId": entry.reference.environment_id,
            "coreId": entry.reference.core_id,
            "address": entry.reference.address,
        },
        "createdAt": entry.created_at,
        "group": group,
        "state": state,
        "title": entry.title,
        "agent": entry.agent,
        "kind": entry.kind,
        "message": entry.message,
        "progress": entry.progress,
        "since": entry.since,
        "turn": entry.turn,
        "detached": entry.detached,
        "cwd": entry.cwd,
        "request": entry.request.as_ref().map(|r| json!({
            "reference": {
                "environmentId": r.reference.environment_id,
                "coreId": r.reference.core_id,
                "address": r.reference.address,
            },
            "createdAt": r.created_at,
            "turn": r.turn,
            "blockedAt": r.blocked_at,
        })),
    })
}

async fn resolve_remote_api_target(
    state_dir: &std::path::Path,
    selector: &str,
) -> Result<(ComputerCatalog, CatalogEntry), CliError> {
    let catalog = load_computer_catalog(state_dir).await?;
    let selected = select_computer(&catalog, Some(selector), "sigo api").map_err(|err| {
        if err.code == ErrorCode::Usage {
            CliError::new(
                ErrorCode::Usage,
                "The Computer selector must match one Computer.",
                "sigo computer list",
            )
        } else {
            err
        }
    })?;
    if selected.computer.local {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Select another Computer for this procedure.",
            "sigo computer list",
        ));
    }
    let entry = selected.clone();
    Ok((catalog, entry))
}

fn validate_terminal_write_input(input: Value) -> Result<ApiTerminalWriteInput, CliError> {
    let parsed: ApiTerminalWriteInput =
        serde_json::from_value(input).map_err(|_| contract_usage_error())?;
    let (computer, op) = match &parsed {
        ApiTerminalWriteInput::Owner { operation } => (None, operation),
        ApiTerminalWriteInput::Remote {
            computer,
            operation,
        } => (Some(computer.as_str()), operation),
    };
    if let Some(c) = computer
        && !is_valid_computer_selector(c)
    {
        return Err(contract_usage_error());
    }
    match op {
        ApiTerminalWriteOperation::Send { reference, text } => {
            if !reference.is_valid()
                || text.is_empty()
                || text.len() > MAX_TERMINAL_INPUT_CHUNK_BYTES
            {
                return Err(contract_usage_error());
            }
        }
        ApiTerminalWriteOperation::Exec { reference, argv } => {
            if !reference.is_valid() || argv.is_empty() || argv.iter().any(String::is_empty) {
                return Err(contract_usage_error());
            }
        }
    }
    Ok(parsed)
}

fn run_scoped_terminal_write(input_json: Value, output: &mut OutputWriter<'_>) -> ExitCode {
    let parsed = match validate_terminal_write_input(input_json) {
        Ok(p) => p,
        Err(err) => return output.failure(&err),
    };
    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    enum Outcome {
        Sent,
        Executed {
            stdout: Vec<u8>,
            stderr: Vec<u8>,
            exit_code: Option<i32>,
            timed_out: bool,
            truncated: bool,
        },
    }

    let result = rt.block_on(async {
        let (remote_target, operation) = match parsed {
            ApiTerminalWriteInput::Owner { operation } => (None, operation),
            ApiTerminalWriteInput::Remote {
                computer,
                operation,
            } => (
                Some(resolve_remote_api_target(&state_dir, &computer).await?),
                operation,
            ),
        };
        match operation {
            ApiTerminalWriteOperation::Send { reference, text } => {
                let req = SendInputRequest {
                    reference: Some(TerminalRef {
                        environment_id: reference.environment_id,
                        core_id: reference.core_id,
                        address: reference.address,
                    }),
                    data: text.into_bytes(),
                };
                let resp = match remote_target {
                    None => {
                        let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                            .await
                            .map_err(map_api_connect_error)?;
                        let r = client
                            .send_terminal_input(&req, UNARY_CALL_TIMEOUT)
                            .await
                            .map_err(map_api_connect_error);
                        client.close();
                        r?
                    }
                    Some((acct, entry)) => send_remote_terminal_input(
                        &state_dir,
                        &acct,
                        &entry,
                        &req,
                        UNARY_CALL_TIMEOUT,
                    )
                    .await
                    .map_err(|err| err.into_cli_error())?,
                };
                if !resp.accepted {
                    return Err(terminal_write_error(&resp.error_code));
                }
                Ok(Outcome::Sent)
            }
            ApiTerminalWriteOperation::Exec { reference, argv } => {
                let req = ExecProgramRequest {
                    reference: Some(TerminalRef {
                        environment_id: reference.environment_id,
                        core_id: reference.core_id,
                        address: reference.address,
                    }),
                    argv,
                    timeout_seconds: 10,
                };
                let resp = match remote_target {
                    None => {
                        let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                            .await
                            .map_err(map_api_connect_error)?;
                        let r = client
                            .exec_terminal_program(&req, Duration::from_secs(30))
                            .await
                            .map_err(map_api_connect_error);
                        client.close();
                        r?
                    }
                    Some((acct, entry)) => exec_remote_terminal_program(
                        &state_dir,
                        &acct,
                        &entry,
                        &req,
                        Duration::from_secs(30),
                    )
                    .await
                    .map_err(|err| err.into_cli_error())?,
                };
                if !resp.error_code.is_empty() {
                    return Err(terminal_write_error(&resp.error_code));
                }
                Ok(Outcome::Executed {
                    stdout: resp.stdout,
                    stderr: resp.stderr,
                    exit_code: resp.has_exit_code.then_some(resp.exit_code),
                    timed_out: resp.timed_out,
                    truncated: resp.truncated,
                })
            }
        }
    });

    match result {
        Ok(Outcome::Sent) => {
            let val = json!({ "kind": "sent" });
            output.record(&ApiResultRecord {
                record_type: "api_result",
                procedure: "terminalWrite",
                result: &val,
            });
            ExitCode::Success
        }
        Ok(Outcome::Executed {
            stdout,
            stderr,
            exit_code,
            timed_out,
            truncated,
        }) => {
            let val = json!({
                "kind": "executed",
                "stdout": BASE64_STD.encode(&stdout),
                "stderr": BASE64_STD.encode(&stderr),
                "exitCode": exit_code,
                "timedOut": timed_out,
                "truncated": truncated,
            });
            output.record(&ApiResultRecord {
                record_type: "api_result",
                procedure: "terminalWrite",
                result: &val,
            });
            if timed_out {
                ExitCode::Custom(124)
            } else {
                ExitCode::Custom(exit_code.unwrap_or(1))
            }
        }
        Err(err) => output.failure(&err),
    }
}

fn validate_agent_command_input(input: Value) -> Result<ApiAgentCommandInput, CliError> {
    let parsed: ApiAgentCommandInput =
        serde_json::from_value(input).map_err(|_| contract_usage_error())?;
    let (computer, op) = match &parsed {
        ApiAgentCommandInput::Owner { operation } => (None, operation),
        ApiAgentCommandInput::Remote {
            computer,
            operation,
        } => (Some(computer.as_str()), operation),
    };
    if let Some(c) = computer
        && !is_valid_computer_selector(c)
    {
        return Err(contract_usage_error());
    }
    match op {
        ApiAgentOperation::List => {}
        ApiAgentOperation::Wait { agent, timeout_ms } => {
            if !agent.reference.is_valid() || *timeout_ms == 0 || *timeout_ms > MAX_AGENT_WAIT_MS {
                return Err(contract_usage_error());
            }
        }
        ApiAgentOperation::Reply { request, input } => {
            if !request.reference.is_valid() {
                return Err(contract_usage_error());
            }
            match input {
                ApiReplyInput::Text { text } if !is_valid_quick_reply_text(text) => {
                    return Err(contract_usage_error());
                }
                ApiReplyInput::Key { key } if !is_valid_quick_reply_key(key) => {
                    return Err(contract_usage_error());
                }
                _ => {}
            }
        }
        ApiAgentOperation::Stop { agent } => {
            if !agent.reference.is_valid() {
                return Err(contract_usage_error());
            }
            if let Some(ref s) = agent.state
                && parse_agent_state_str(s).is_none()
            {
                return Err(contract_usage_error());
            }
        }
    }
    Ok(parsed)
}

fn run_scoped_agent_command(
    input_json: Value,
    yes: bool,
    stdin_is_tty: bool,
    stderr_is_tty: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let parsed = match validate_agent_command_input(input_json) {
        Ok(p) => p,
        Err(err) => return output.failure(&err),
    };
    let is_stop = matches!(
        &parsed,
        ApiAgentCommandInput::Owner {
            operation: ApiAgentOperation::Stop { .. }
        } | ApiAgentCommandInput::Remote {
            operation: ApiAgentOperation::Stop { .. },
            ..
        }
    );
    if is_stop
        && let Err(err) = confirm_mutating(
            yes,
            "agentCommand",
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

    let emit = |output: &mut OutputWriter<'_>, result: Value| {
        output.record(&ApiResultRecord {
            record_type: "api_result",
            procedure: "agentCommand",
            result: &result,
        });
    };

    let res = rt.block_on(async {
        let (remote_target, operation) = match parsed {
            ApiAgentCommandInput::Owner { operation } => (None, operation),
            ApiAgentCommandInput::Remote {
                computer,
                operation,
            } => (
                Some(resolve_remote_api_target(&state_dir, &computer).await?),
                operation,
            ),
        };

        match operation {
            ApiAgentOperation::List => {
                let (computer_id, resp) = match remote_target {
                    None => {
                        let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                            .await
                            .map_err(map_api_connect_error)?;
                        let r = client
                            .list_agents(UNARY_CALL_TIMEOUT)
                            .await
                            .map_err(map_api_connect_error);
                        client.close();
                        (None, r?)
                    }
                    Some((acct, entry)) => {
                        let id = entry.computer.id.clone();
                        let r = list_remote_agents(&state_dir, &acct, &entry, UNARY_CALL_TIMEOUT)
                            .await
                            .map_err(|err| err.into_cli_error())?;
                        (Some(id), r)
                    }
                };
                if !resp.error_code.is_empty() {
                    return Err(agent_failure(&resp.error_code));
                }
                for proto_entry in resp.entries {
                    let Some(entry) = entry_from_proto(proto_entry) else {
                        continue;
                    };
                    if let Some(ref cid) = computer_id
                        && entry.reference.environment_id != *cid
                    {
                        return Err(CliError::new(
                            ErrorCode::Failed,
                            "The reply belongs to another Computer.",
                            "sigo status",
                        ));
                    }
                    emit(
                        output,
                        json!({ "kind": "agent", "entry": api_agent_entry_json(&entry) }),
                    );
                }
                emit(output, json!({ "kind": "listed" }));
                Ok(())
            }
            ApiAgentOperation::Wait { agent, timeout_ms } => {
                let req = WaitAgentRequest {
                    reference: Some(AgentTerminalRef {
                        environment_id: agent.reference.environment_id,
                        core_id: agent.reference.core_id,
                        address: agent.reference.address,
                    }),
                    has_created_at: agent.created_at.is_some(),
                    created_at: agent.created_at.unwrap_or(0),
                    timeout_ms,
                };
                let call_timeout = Duration::from_millis(timeout_ms) + Duration::from_secs(25);
                match remote_target {
                    None => {
                        let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                            .await
                            .map_err(map_api_connect_error)?;
                        let mut stream = match client.wait_agent(&req, call_timeout).await {
                            Ok(s) => s,
                            Err(err) => {
                                client.close();
                                return Err(map_api_connect_error(err));
                            }
                        };
                        let mut finished = false;
                        while let Ok(Some(resp)) = stream.recv_response::<WaitAgentResponse>().await
                        {
                            match WaitAgentEventKind::try_from(resp.kind)
                                .unwrap_or(WaitAgentEventKind::Unspecified)
                            {
                                WaitAgentEventKind::Agent => {
                                    if let Some(entry) = resp.entry.and_then(entry_from_proto) {
                                        emit(
                                            output,
                                            json!({ "kind": "agent", "entry": api_agent_entry_json(&entry) }),
                                        );
                                    }
                                }
                                WaitAgentEventKind::Done => {
                                    if let Some(entry) = resp.entry.and_then(entry_from_proto) {
                                        emit(
                                            output,
                                            json!({ "kind": "done", "entry": api_agent_entry_json(&entry) }),
                                        );
                                    }
                                    finished = true;
                                    break;
                                }
                                WaitAgentEventKind::Error => {
                                    client.close();
                                    return Err(agent_failure(&resp.error_code));
                                }
                                WaitAgentEventKind::Unspecified => {}
                            }
                        }
                        client.close();
                        if !finished {
                            return Err(CliError::new(
                                ErrorCode::Failed,
                                "The Agent stream ended before its result.",
                                "sigo status",
                            ));
                        }
                        Ok(())
                    }
                    Some((acct, entry)) => {
                        let computer_id = entry.computer.id.clone();
                        let mut remote_wait =
                            open_remote_agent_wait(&state_dir, &acct, &entry, &req, call_timeout)
                                .await
                                .map_err(|err| err.into_cli_error())?;
                        let mut finished = false;
                        while let Ok(Some(resp)) = remote_wait
                            .stream
                            .recv_response::<WaitRemoteAgentResponse>()
                            .await
                        {
                            match RemoteComputerOutcome::try_from(resp.outcome) {
                                Ok(RemoteComputerOutcome::AgentEvent) => {
                                    match RemoteAgentWaitEventKind::try_from(resp.event_kind)
                                        .unwrap_or(RemoteAgentWaitEventKind::Unspecified)
                                    {
                                        RemoteAgentWaitEventKind::Agent => {
                                            if let Some(e) = resp
                                                .entry
                                                .map(remote_agent_entry_to_proto)
                                                .and_then(entry_from_proto)
                                            {
                                                if e.reference.environment_id != computer_id {
                                                    remote_wait.client.close();
                                                    return Err(CliError::new(
                                                        ErrorCode::Failed,
                                                        "The reply belongs to another Computer.",
                                                        "sigo status",
                                                    ));
                                                }
                                                emit(
                                                    output,
                                                    json!({ "kind": "agent", "entry": api_agent_entry_json(&e) }),
                                                );
                                            }
                                        }
                                        RemoteAgentWaitEventKind::Done => {
                                            if let Some(e) = resp
                                                .entry
                                                .map(remote_agent_entry_to_proto)
                                                .and_then(entry_from_proto)
                                            {
                                                if e.reference.environment_id != computer_id {
                                                    remote_wait.client.close();
                                                    return Err(CliError::new(
                                                        ErrorCode::Failed,
                                                        "The reply belongs to another Computer.",
                                                        "sigo status",
                                                    ));
                                                }
                                                emit(
                                                    output,
                                                    json!({ "kind": "done", "entry": api_agent_entry_json(&e) }),
                                                );
                                            }
                                            finished = true;
                                            break;
                                        }
                                        RemoteAgentWaitEventKind::Error => {
                                            remote_wait.client.close();
                                            return Err(agent_failure(&resp.agent_error_code));
                                        }
                                        RemoteAgentWaitEventKind::Unspecified => {}
                                    }
                                }
                                Ok(RemoteComputerOutcome::Pending) => {
                                    remote_wait.client.close();
                                    return Err(pending_remote_approval_error(
                                        &resp.verification_code,
                                        &computer_id,
                                    ));
                                }
                                _ => {
                                    remote_wait.client.close();
                                    return Err(report_remote_failure(
                                        &resp.error_code,
                                        &computer_id,
                                    )
                                    .into_cli_error());
                                }
                            }
                        }
                        remote_wait.client.close();
                        if !finished {
                            return Err(CliError::new(
                                ErrorCode::Failed,
                                "The Agent stream ended before its result.",
                                "sigo status",
                            ));
                        }
                        Ok(())
                    }
                }
            }
            ApiAgentOperation::Reply { request, input } => {
                let (input_kind, input_value) = match input {
                    ApiReplyInput::Text { text } => (ReplyInputKind::Text as i32, text),
                    ApiReplyInput::Key { key } => (ReplyInputKind::Key as i32, key),
                };
                let req = ReplyAgentRequest {
                    request: Some(ProtoAgentRequest {
                        reference: Some(AgentTerminalRef {
                            environment_id: request.reference.environment_id,
                            core_id: request.reference.core_id,
                            address: request.reference.address,
                        }),
                        created_at: request.created_at,
                        turn: request.turn,
                        blocked_at: request.blocked_at,
                    }),
                    input_kind,
                    input_value,
                };
                let resp = match remote_target {
                    None => {
                        let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                            .await
                            .map_err(map_api_connect_error)?;
                        let r = client
                            .reply_agent(&req, UNARY_CALL_TIMEOUT)
                            .await
                            .map_err(|err| match err {
                                LocalClientError::Domain {
                                    code, request_id, ..
                                } => CliError::operation_approval_error(&code, request_id)
                                    .unwrap_or_else(|| agent_failure("outcome_unknown")),
                                _ => agent_failure("outcome_unknown"),
                            });
                        client.close();
                        r?
                    }
                    Some((acct, entry)) => {
                        reply_remote_agent(&state_dir, &acct, &entry, &req, UNARY_CALL_TIMEOUT)
                            .await
                            .map_err(|err| err.into_cli_error())?
                    }
                };
                if !resp.error_code.is_empty() {
                    return Err(agent_failure(&resp.error_code));
                }
                if resp.status != "sent" {
                    return Err(CliError::new(
                        ErrorCode::Failed,
                        "The Request is no longer available to answer.",
                        "sigo inbox",
                    ));
                }
                let agent_val = resp
                    .agent
                    .and_then(entry_from_proto)
                    .map(|e| api_agent_entry_json(&e));
                emit(
                    output,
                    json!({ "kind": "reply", "result": { "status": "sent", "agent": agent_val } }),
                );
                Ok(())
            }
            ApiAgentOperation::Stop { agent } => {
                let req = StopAgentRequest {
                    reference: Some(AgentTerminalRef {
                        environment_id: agent.reference.environment_id,
                        core_id: agent.reference.core_id,
                        address: agent.reference.address,
                    }),
                    has_created_at: agent.created_at.is_some(),
                    created_at: agent.created_at.unwrap_or(0),
                    turn: agent.turn,
                    state: agent
                        .state
                        .as_deref()
                        .and_then(parse_agent_state_str)
                        .map_or(0, AgentState::to_proto),
                    has_since: agent.since.is_some(),
                    since: agent.since.unwrap_or(0),
                };
                let resp = match remote_target {
                    None => {
                        let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                            .await
                            .map_err(map_api_connect_error)?;
                        let r = client
                            .stop_agent(&req, UNARY_CALL_TIMEOUT)
                            .await
                            .map_err(|err| match err {
                                LocalClientError::Domain {
                                    code, request_id, ..
                                } => CliError::operation_approval_error(&code, request_id)
                                    .unwrap_or_else(|| agent_failure("outcome_unknown")),
                                _ => agent_failure("outcome_unknown"),
                            });
                        client.close();
                        r?
                    }
                    Some((acct, entry)) => {
                        stop_remote_agent(&state_dir, &acct, &entry, &req, UNARY_CALL_TIMEOUT)
                            .await
                            .map_err(|err| err.into_cli_error())?
                    }
                };
                if !resp.error_code.is_empty() {
                    return Err(agent_failure(&resp.error_code));
                }
                if !resp.stopped {
                    return Err(agent_failure("not_stopped"));
                }
                emit(output, json!({ "kind": "stopped" }));
                Ok(())
            }
        }
    });

    match res {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum ApiOwnerDeviceInput {
    List {},
    Policy {
        policy: String,
    },
    #[serde(rename_all = "camelCase")]
    Approve {
        device_id: String,
        expected_code: Option<String>,
        expected_expires_at: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    Deny {
        device_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Confirm {
        device_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Revoke {
        device_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Restore {
        device_id: String,
    },
}

fn owner_devices_state_json(
    policy: String,
    devices: Vec<TrustedDevice>,
    approvals: Vec<PendingApproval>,
    revoked: Vec<RevokedDevice>,
) -> Value {
    let devices: Vec<Value> = devices
        .into_iter()
        .map(|d| {
            json!({
                "id": d.id,
                "name": d.has_name.then_some(d.name),
                "kind": d.has_kind.then_some(d.kind),
                "addedVia": d.added_via,
                "addedAt": d.has_added_at.then_some(d.added_at_ms),
                "lastActiveAt": d.has_last_active_at.then_some(d.last_active_at_ms),
                "online": d.online,
                "confirmed": d.confirmed,
            })
        })
        .collect();
    let approvals: Vec<Value> = approvals
        .into_iter()
        .map(|a| {
            json!({
                "deviceId": a.device_id,
                "name": a.has_name.then_some(a.name),
                "kind": a.has_kind.then_some(a.kind),
                "code": a.code,
                "expiresAt": a.expires_at_ms,
            })
        })
        .collect();
    let revoked: Vec<Value> = revoked
        .into_iter()
        .map(|r| {
            json!({
                "id": r.id,
                "revokedAt": r.revoked_at_ms,
            })
        })
        .collect();
    json!({
        "policy": policy,
        "devices": devices,
        "approvals": approvals,
        "revoked": revoked,
    })
}

fn run_scoped_owner_device(
    input_json: Value,
    yes: bool,
    stdin_is_tty: bool,
    stderr_is_tty: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let parsed: ApiOwnerDeviceInput = match serde_json::from_value(input_json) {
        Ok(v) => v,
        Err(_) => return output.failure(&contract_usage_error()),
    };

    let mutating = match &parsed {
        ApiOwnerDeviceInput::List {} => false,
        ApiOwnerDeviceInput::Policy { policy } => {
            if policy != "approve" && policy != "trust" {
                return output.failure(&contract_usage_error());
            }
            policy == "trust"
        }
        ApiOwnerDeviceInput::Approve { device_id, .. }
        | ApiOwnerDeviceInput::Deny { device_id }
        | ApiOwnerDeviceInput::Confirm { device_id }
        | ApiOwnerDeviceInput::Revoke { device_id }
        | ApiOwnerDeviceInput::Restore { device_id } => {
            if device_id.is_empty() {
                return output.failure(&contract_usage_error());
            }
            true
        }
    };

    if mutating
        && let Err(err) = confirm_mutating(
            yes,
            "ownerDevice",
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

    let res = rt.block_on(async {
        let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
            .await
            .map_err(map_api_connect_error)?;
        let out: Result<Value, LocalClientError> = match parsed {
            ApiOwnerDeviceInput::List {} => client
                .list_owner_devices(UNARY_CALL_TIMEOUT)
                .await
                .map(|s| {
                    json!({
                        "kind": "state",
                        "state": owner_devices_state_json(s.policy, s.devices, s.approvals, s.revoked),
                    })
                }),
            ApiOwnerDeviceInput::Policy { policy } => {
                match client.set_owner_policy(&policy, UNARY_CALL_TIMEOUT).await {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Approve {
                device_id,
                expected_code,
                expected_expires_at,
            } => {
                let (has_expected_approval, code, exp) = match (expected_code, expected_expires_at)
                {
                    (Some(c), Some(e)) => (true, c, e),
                    _ => (false, String::new(), 0),
                };
                match client
                    .approve_owner_device(
                        &ApproveOwnerDeviceRequest {
                            device_id,
                            expected_code: code,
                            has_expected_approval,
                            expected_expires_at_ms: exp,
                        },
                        UNARY_CALL_TIMEOUT,
                    )
                    .await
                {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Deny { device_id } => {
                match client.deny_owner_device(&device_id, UNARY_CALL_TIMEOUT).await {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Confirm { device_id } => {
                match client
                    .confirm_owner_device(&device_id, UNARY_CALL_TIMEOUT)
                    .await
                {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Revoke { device_id } => {
                match client
                    .revoke_owner_device(&device_id, UNARY_CALL_TIMEOUT)
                    .await
                {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Restore { device_id } => {
                match client
                    .restore_owner_device(&device_id, UNARY_CALL_TIMEOUT)
                    .await
                {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
        };
        client.close();
        let val = out.map_err(map_api_connect_error)?;
        output.record(&ApiResultRecord {
            record_type: "api_result",
            procedure: "ownerDevice",
            result: &val,
        });
        Ok::<(), CliError>(())
    });

    match res {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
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

    // 1b. Handle scoped CLI procedures (`ownerDevice`, `terminalWrite`, `agentCommand`) supporting
    // both owner and remote Computer scopes (ADR-0063, SIGO-870, SIGO-871).
    if procedure == "ownerDevice" {
        return run_scoped_owner_device(input_json, yes, stdin_is_tty, stderr_is_tty, output);
    }
    if procedure == "terminalWrite" {
        return run_scoped_terminal_write(input_json, output);
    }
    if procedure == "agentCommand" {
        return run_scoped_agent_command(input_json, yes, stdin_is_tty, stderr_is_tty, output);
    }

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

    #[test]
    fn scoped_terminal_write_and_agent_command_reject_invalid_inputs_without_leaking() {
        let bad_tw = serde_json::json!({
            "scope": "remote",
            "computer": "env-1",
            "operation": {
                "action": "send",
                "reference": { "environmentId": "env-1", "coreId": "c1", "address": "t1" },
                "text": "ok",
                "extra": "secret-leak"
            }
        });
        let err = validate_terminal_write_input(bad_tw).unwrap_err();
        assert_eq!(err.code, ErrorCode::Usage);
        assert!(!err.message.contains("secret-leak"));

        let bad_agent = serde_json::json!({
            "scope": "remote",
            "computer": "env-1",
            "operation": {
                "action": "wait",
                "agent": { "reference": { "environmentId": "env-1", "coreId": "c1", "address": "t1" }, "createdAt": 1 },
                "timeoutMs": 0
            }
        });
        let err = validate_agent_command_input(bad_agent).unwrap_err();
        assert_eq!(err.code, ErrorCode::Usage);
    }
}
