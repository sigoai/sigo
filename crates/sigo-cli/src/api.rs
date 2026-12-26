//! Descriptor-driven `sigo api <procedure> [--yes]` calling any daemon Protobuf RPC
//! dynamically using the compiled `FileDescriptorSet` from `proto/` (ADR-0063, ADR-0072).

use sigo_types::id::{CoreId, DeviceId, EnvironmentId, TerminalId};
use std::io::{self, IsTerminal, Read, Write};
use std::time::Duration;

use crate::daemon_rpc::CliDaemonClient;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sigo_daemon_client::LocalClientError;
use sigo_inbox::{AgentState, InboxEntry, entry_from_proto};
use sigo_inbox::{MAX_AGENT_WAIT_MS, is_valid_quick_reply_key, is_valid_quick_reply_text};
use sigo_protocol::access::v1::{
    ApproveOwnerDeviceRequest, PendingApproval, RevokedDevice, TrustedDevice,
};
use sigo_protocol::descriptor::{DescriptorRegistry, ResolveMethodError};
use sigo_protocol::environment::v1::PeerEnvironmentOutcome;
use sigo_protocol::terminals::v1::{
    AgentRequest as ProtoAgentRequest, ExecProgramRequest, ReplyAgentRequest, ReplyInputKind,
    SendInputRequest, StopAgentRequest, TerminalRef, WaitAgentEventKind, WaitAgentRequest,
};
use sigo_records::records::MAX_TERMINAL_INPUT_CHUNK_BYTES;
use sigo_rpc::RpcError;

use crate::agent::{agent_failure, agent_write_failure};
use crate::codes::{ErrorCode, ExitCode};
use crate::computer::{CatalogEntry, ComputerCatalog, load_computer_catalog, select_computer};
use crate::failure::{FailureContext, local_client_failure, rpc_failure};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{
    exec_remote_terminal_program, list_remote_agents, open_remote_agent_wait,
    pending_remote_approval_error, reply_remote_agent, report_remote_failure,
    send_remote_terminal_input, stop_remote_agent,
};
use crate::terminal::terminal_write_error;

mod agent;
mod devices;
mod terminal;
use agent::run_scoped_agent_command;
#[cfg(test)]
use agent::validate_agent_command_input;
use devices::run_scoped_owner_device;
use terminal::run_scoped_terminal_write;
#[cfg(test)]
use terminal::validate_terminal_write_input;

const MAX_INPUT_BYTES: usize = 64 * 1024;
pub(crate) const API_HELP: &str = "sigo api --help";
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
        // `read` never reports more bytes than the buffer holds.
        buf.extend_from_slice(chunk.get(..n).unwrap_or_default());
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

/// `can_prompt` is true only for human output on an interactive stdin and stderr.
fn confirm_mutating(yes: bool, procedure: &str, can_prompt: bool) -> Result<(), CliError> {
    if yes {
        return Ok(());
    }
    let next = format!("sigo api {procedure} --yes");
    if !can_prompt {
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

fn map_api_rpc_error(err: RpcError) -> CliError {
    CliError::from_domain(rpc_failure(err), FailureContext::ApiCall)
}

fn map_api_connect_error(err: LocalClientError) -> CliError {
    CliError::from_domain(local_client_failure(err), FailureContext::ApiConnection)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApiTerminalRef {
    environment_id: EnvironmentId,
    core_id: CoreId,
    address: TerminalId,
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

/// Runs `sigo api <procedure> [--yes]`.
pub async fn run_api(procedure: &str, yes: bool, output: &mut OutputWriter<'_>) -> ExitCode {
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
        return run_scoped_owner_device(input_json, yes, stdin_is_tty, stderr_is_tty, output).await;
    }
    if procedure == "terminalWrite" {
        return run_scoped_terminal_write(input_json, output).await;
    }
    if procedure == "agentCommand" {
        return run_scoped_agent_command(input_json, yes, stdin_is_tty, stderr_is_tty, output)
            .await;
    }

    // 2. Look up procedure dynamically in the embedded FileDescriptorSet.
    let registry = DescriptorRegistry::load();
    let method = match registry.resolve_method(procedure) {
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
    let Ok(req_bytes) = registry.encode_json_to_proto(&method.input_type, &input_json) else {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "JSON input does not match the procedure contract.",
            API_HELP,
        ));
    };

    // 4. Enforce `--yes` (or interactive confirmation) for mutating procedures before connecting.
    if method.is_mutating
        && let Err(err) = confirm_mutating(
            yes,
            procedure,
            stdin_is_tty && stderr_is_tty && !output.is_json(),
        )
    {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let call_result = async {
        let client = CliDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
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
                let Ok(decoded) = registry.decode_proto_to_json(&method.output_type, &frame_bytes)
                else {
                    stream.cancel();
                    client.close();
                    return Err(CliError::new(
                        ErrorCode::Failed,
                        "Could not confirm a valid procedure reply.",
                        "Check the Computer service with sigo status.",
                    ));
                };
                output.record(&ApiResultRecord {
                    record_type: "api_result",
                    procedure,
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
                procedure,
                result: &decoded,
            });
            Ok(())
        }
    }
    .await;

    match call_result {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
