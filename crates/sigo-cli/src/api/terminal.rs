use super::{
    ApiResultRecord, ApiTerminalRef, BASE64_STD, CliDaemonClient, CliError, Deserialize, Duration,
    ExecProgramRequest, ExitCode, LOCAL_CONNECT_TIMEOUT, MAX_TERMINAL_INPUT_CHUNK_BYTES,
    OutputWriter, SendInputRequest, TerminalRef, UNARY_CALL_TIMEOUT, Value, cli_state_dir,
    contract_usage_error, exec_remote_terminal_program, is_valid_computer_selector, json,
    map_api_connect_error, resolve_remote_api_target, send_remote_terminal_input,
    terminal_write_error,
};
use base64::Engine as _;

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum ApiTerminalWriteOperation {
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
pub(super) enum ApiTerminalWriteInput {
    Owner {
        operation: ApiTerminalWriteOperation,
    },
    Remote {
        computer: String,
        operation: ApiTerminalWriteOperation,
    },
}

pub(super) fn validate_terminal_write_input(
    input: Value,
) -> Result<ApiTerminalWriteInput, CliError> {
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
        ApiTerminalWriteOperation::Send { text, .. } => {
            if text.is_empty() || text.len() > MAX_TERMINAL_INPUT_CHUNK_BYTES {
                return Err(contract_usage_error());
            }
        }
        ApiTerminalWriteOperation::Exec { argv, .. } => {
            if argv.is_empty() || argv.iter().any(String::is_empty) {
                return Err(contract_usage_error());
            }
        }
    }
    Ok(parsed)
}

pub(super) async fn run_scoped_terminal_write(
    input_json: Value,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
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

    let parsed = match validate_terminal_write_input(input_json) {
        Ok(p) => p,
        Err(err) => return output.failure(&err),
    };
    let state_dir = cli_state_dir();
    let result = async {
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
                        environment_id: reference.environment_id.to_string(),
                        core_id: reference.core_id.to_string(),
                        terminal_id: reference.address.to_string(),
                    }),
                    data: text.into_bytes(),
                };
                let resp = match remote_target {
                    None => {
                        let client = CliDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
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
                    .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)?,
                };
                if !resp.accepted {
                    return Err(terminal_write_error(&resp.error_code));
                }
                Ok(Outcome::Sent)
            }
            ApiTerminalWriteOperation::Exec { reference, argv } => {
                let req = ExecProgramRequest {
                    reference: Some(TerminalRef {
                        environment_id: reference.environment_id.to_string(),
                        core_id: reference.core_id.to_string(),
                        terminal_id: reference.address.to_string(),
                    }),
                    argv,
                    timeout_seconds: 10,
                };
                let resp = match remote_target {
                    None => {
                        let client = CliDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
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
                    .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)?,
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
    }
    .await;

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
