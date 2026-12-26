use super::{
    AgentState, ApiResultRecord, ApiTerminalRef, CatalogEntry, CliDaemonClient, CliError,
    ComputerCatalog, Deserialize, Duration, ErrorCode, ExitCode, InboxEntry, LOCAL_CONNECT_TIMEOUT,
    MAX_AGENT_WAIT_MS, OutputWriter, PeerEnvironmentOutcome, ProtoAgentRequest, ReplyAgentRequest,
    ReplyInputKind, StopAgentRequest, TerminalRef, UNARY_CALL_TIMEOUT, Value, WaitAgentEventKind,
    WaitAgentRequest, agent_failure, agent_write_failure, cli_state_dir, confirm_mutating,
    contract_usage_error, entry_from_proto, is_valid_computer_selector, is_valid_quick_reply_key,
    is_valid_quick_reply_text, json, list_remote_agents, map_api_connect_error,
    open_remote_agent_wait, pending_remote_approval_error, reply_remote_agent,
    report_remote_failure, resolve_remote_api_target, stop_remote_agent,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ApiWaitAgentTarget {
    reference: ApiTerminalRef,
    created_at: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ApiAgentRequestInput {
    reference: ApiTerminalRef,
    created_at: u64,
    turn: u64,
    blocked_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum ApiReplyInput {
    Text { text: String },
    Key { key: String },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ApiStopAgentTarget {
    reference: ApiTerminalRef,
    created_at: Option<u64>,
    turn: u64,
    state: Option<String>,
    since: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum ApiAgentOperation {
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
pub(super) enum ApiAgentCommandInput {
    Owner {
        operation: ApiAgentOperation,
    },
    Remote {
        computer: String,
        operation: ApiAgentOperation,
    },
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
        sigo_inbox::InboxGroup::Attention => "attention",
        sigo_inbox::InboxGroup::Done => "done",
        sigo_inbox::InboxGroup::Active => "active",
        sigo_inbox::InboxGroup::Idle => "idle",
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

pub(super) fn validate_agent_command_input(input: Value) -> Result<ApiAgentCommandInput, CliError> {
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
        ApiAgentOperation::Wait { timeout_ms, .. } => {
            if *timeout_ms == 0 || *timeout_ms > MAX_AGENT_WAIT_MS {
                return Err(contract_usage_error());
            }
        }
        ApiAgentOperation::Reply { input, .. } => match input {
            ApiReplyInput::Text { text } if !is_valid_quick_reply_text(text) => {
                return Err(contract_usage_error());
            }
            ApiReplyInput::Key { key } if !is_valid_quick_reply_key(key) => {
                return Err(contract_usage_error());
            }
            _ => {}
        },
        ApiAgentOperation::Stop { agent } => {
            if let Some(ref s) = agent.state
                && parse_agent_state_str(s).is_none()
            {
                return Err(contract_usage_error());
            }
        }
    }
    Ok(parsed)
}

pub(super) async fn run_scoped_agent_command(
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
            stdin_is_tty && stderr_is_tty && !output.is_json(),
        )
    {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let res = async {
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
            ApiAgentOperation::List => list(&state_dir, remote_target, output).await,
            ApiAgentOperation::Wait { agent, timeout_ms } => {
                wait(&state_dir, remote_target, agent, timeout_ms, output).await
            }
            ApiAgentOperation::Reply { request, input } => {
                reply(&state_dir, remote_target, request, input, output).await
            }
            ApiAgentOperation::Stop { agent } => {
                stop(&state_dir, remote_target, agent, output).await
            }
        }
    }
    .await;

    match res {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

type RemoteTarget = Option<(ComputerCatalog, CatalogEntry)>;

fn emit(output: &mut OutputWriter<'_>, result: &Value) {
    output.record(&ApiResultRecord {
        record_type: "api_result",
        procedure: "agentCommand",
        result,
    });
}

async fn list(
    state_dir: &std::path::Path,
    remote_target: RemoteTarget,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let (computer_id, resp) = match remote_target {
        None => {
            let client = CliDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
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
            let r = list_remote_agents(state_dir, &acct, &entry, UNARY_CALL_TIMEOUT)
                .await
                .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)?;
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
            && entry.reference.environment_id.as_str() != cid.as_str()
        {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The reply belongs to another Computer.",
                "sigo status",
            ));
        }
        emit(
            output,
            &json!({ "kind": "agent", "entry": api_agent_entry_json(&entry) }),
        );
    }
    emit(output, &json!({ "kind": "listed" }));
    Ok(())
}

async fn wait(
    state_dir: &std::path::Path,
    remote_target: RemoteTarget,
    agent: ApiWaitAgentTarget,
    timeout_ms: u64,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let req = WaitAgentRequest {
        reference: Some(TerminalRef {
            environment_id: agent.reference.environment_id.to_string(),
            core_id: agent.reference.core_id.to_string(),
            terminal_id: agent.reference.address.to_string(),
        }),
        has_created_at: agent.created_at.is_some(),
        created_at: agent.created_at.unwrap_or(0),
        timeout_ms,
    };
    let call_timeout = Duration::from_millis(timeout_ms) + Duration::from_secs(25);
    match remote_target {
        None => {
            let client = CliDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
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
            while let Ok(Some(resp)) = stream.recv().await {
                match WaitAgentEventKind::try_from(resp.kind)
                    .unwrap_or(WaitAgentEventKind::Unspecified)
                {
                    WaitAgentEventKind::Agent => {
                        if let Some(entry) = resp.entry.and_then(entry_from_proto) {
                            emit(
                                output,
                                &json!({ "kind": "agent", "entry": api_agent_entry_json(&entry) }),
                            );
                        }
                    }
                    WaitAgentEventKind::Done => {
                        if let Some(entry) = resp.entry.and_then(entry_from_proto) {
                            emit(
                                output,
                                &json!({ "kind": "done", "entry": api_agent_entry_json(&entry) }),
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
                open_remote_agent_wait(state_dir, &acct, &entry, &req, call_timeout)
                    .await
                    .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)?;
            let mut finished = false;
            while let Ok(Some(resp)) = remote_wait.stream.recv().await {
                match PeerEnvironmentOutcome::try_from(resp.outcome) {
                    Ok(PeerEnvironmentOutcome::AgentEvent) => {
                        match WaitAgentEventKind::try_from(resp.event_kind)
                            .unwrap_or(WaitAgentEventKind::Unspecified)
                        {
                            WaitAgentEventKind::Agent => {
                                if let Some(e) = resp.entry.and_then(entry_from_proto) {
                                    if e.reference.environment_id.as_str() != computer_id.as_str() {
                                        remote_wait.client.close();
                                        return Err(CliError::new(
                                            ErrorCode::Failed,
                                            "The reply belongs to another Computer.",
                                            "sigo status",
                                        ));
                                    }
                                    emit(
                                        output,
                                        &json!({ "kind": "agent", "entry": api_agent_entry_json(&e) }),
                                    );
                                }
                            }
                            WaitAgentEventKind::Done => {
                                if let Some(e) = resp.entry.and_then(entry_from_proto) {
                                    if e.reference.environment_id.as_str() != computer_id.as_str() {
                                        remote_wait.client.close();
                                        return Err(CliError::new(
                                            ErrorCode::Failed,
                                            "The reply belongs to another Computer.",
                                            "sigo status",
                                        ));
                                    }
                                    emit(
                                        output,
                                        &json!({ "kind": "done", "entry": api_agent_entry_json(&e) }),
                                    );
                                }
                                finished = true;
                                break;
                            }
                            WaitAgentEventKind::Error => {
                                remote_wait.client.close();
                                return Err(agent_failure(&resp.agent_error_code));
                            }
                            WaitAgentEventKind::Unspecified => {}
                        }
                    }
                    Ok(PeerEnvironmentOutcome::Pending) => {
                        remote_wait.client.close();
                        return Err(pending_remote_approval_error(
                            &resp.verification_code,
                            &computer_id,
                        ));
                    }
                    _ => {
                        remote_wait.client.close();
                        return Err(
                            report_remote_failure(&resp.error_code, &computer_id).into_cli_error()
                        );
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

async fn reply(
    state_dir: &std::path::Path,
    remote_target: RemoteTarget,
    request: ApiAgentRequestInput,
    input: ApiReplyInput,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let (input_kind, input_value) = match input {
        ApiReplyInput::Text { text } => (ReplyInputKind::Text as i32, text),
        ApiReplyInput::Key { key } => (ReplyInputKind::Key as i32, key),
    };
    let req = ReplyAgentRequest {
        request: Some(ProtoAgentRequest {
            reference: Some(TerminalRef {
                environment_id: request.reference.environment_id.to_string(),
                core_id: request.reference.core_id.to_string(),
                terminal_id: request.reference.address.to_string(),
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
            let client = CliDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
                .await
                .map_err(map_api_connect_error)?;
            let r = client
                .reply_agent(&req, UNARY_CALL_TIMEOUT)
                .await
                .map_err(agent_write_failure);
            client.close();
            r?
        }
        Some((acct, entry)) => {
            reply_remote_agent(state_dir, &acct, &entry, &req, UNARY_CALL_TIMEOUT)
                .await
                .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)?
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
        &json!({ "kind": "reply", "result": { "status": "sent", "agent": agent_val } }),
    );
    Ok(())
}

async fn stop(
    state_dir: &std::path::Path,
    remote_target: RemoteTarget,
    agent: ApiStopAgentTarget,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let req = StopAgentRequest {
        reference: Some(TerminalRef {
            environment_id: agent.reference.environment_id.to_string(),
            core_id: agent.reference.core_id.to_string(),
            terminal_id: agent.reference.address.to_string(),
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
            let client = CliDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
                .await
                .map_err(map_api_connect_error)?;
            let r = client
                .stop_agent(&req, UNARY_CALL_TIMEOUT)
                .await
                .map_err(agent_write_failure);
            client.close();
            r?
        }
        Some((acct, entry)) => {
            stop_remote_agent(state_dir, &acct, &entry, &req, UNARY_CALL_TIMEOUT)
                .await
                .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)?
        }
    };
    if !resp.error_code.is_empty() {
        return Err(agent_failure(&resp.error_code));
    }
    if !resp.stopped {
        return Err(agent_failure("not_stopped"));
    }
    emit(output, &json!({ "kind": "stopped" }));
    Ok(())
}
