use super::{
    AGENT_REQUEST_TIMEOUT, AgentRow, CliDaemonClient, CliError, Duration, EnvironmentId, ErrorCode,
    ExitCode, LOCAL_CONNECT_TIMEOUT, MAX_AGENT_WAIT_MS, OutputWriter, PeerEnvironmentOutcome,
    Serialize, TerminalRef, WaitAgentEventKind, WaitAgentRequest, agent_failure, choose_agent,
    cli_state_dir, effective_agent_state_label, entry_from_proto, load_agents,
    map_daemon_connect_error, open_remote_agent_wait, pending_remote_approval_error,
    report_remote_failure, sanitize_display,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentStateRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    selector: &'a str,
    state: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentWaitRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    selector: &'a str,
    state: &'static str,
    until: &'static str,
}

/// Runs `sigo agent wait [agent] --until done [--timeout <secs>] [--computer <c>]`.
pub async fn run_wait(
    agent: Option<&str>,
    computer: Option<&str>,
    until: &str,
    timeout: &str,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo agent wait";
    if until != "done" {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Only --until done is supported.",
            format!("{command} --help"),
        ));
    }
    let seconds: u64 = if !timeout.is_empty() && timeout.bytes().all(|b| b.is_ascii_digit()) {
        timeout.parse().unwrap_or(0)
    } else {
        0
    };
    let timeout_ms = seconds.saturating_mul(1_000);
    if seconds < 1 || timeout_ms > MAX_AGENT_WAIT_MS {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Enter a timeout from 1 to 3600 seconds.",
            format!("{command} --help"),
        ));
    }

    let state_dir = cli_state_dir();
    let loaded = match load_agents(&state_dir, computer, agent, command).await {
        Ok(loaded) => loaded,
        Err(err) => return output.failure(&err),
    };
    let (selected, _) = match choose_agent(&loaded, agent, command) {
        Ok(pair) => pair,
        Err(err) => return output.failure(&err),
    };
    let row = selected.row.clone();
    let wait_req = WaitAgentRequest {
        reference: Some(TerminalRef {
            environment_id: selected.entry.reference.environment_id.to_string(),
            core_id: selected.entry.reference.core_id.to_string(),
            terminal_id: selected.entry.reference.address.to_string(),
        }),
        has_created_at: selected.entry.created_at.is_some(),
        created_at: selected.entry.created_at.unwrap_or(0),
        timeout_ms,
    };
    let call_timeout = AGENT_REQUEST_TIMEOUT + Duration::from_millis(timeout_ms);
    let comp = loaded
        .workbench
        .computers
        .iter()
        .find(|c| c.id == row.computer_id);

    if comp.is_some_and(|c| c.local) {
        let client = match CliDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT).await {
            Ok(c) => c,
            Err(err) => return output.failure(&map_daemon_connect_error(err)),
        };
        let mut stream = match client.wait_agent(&wait_req, call_timeout).await {
            Ok(stream) => stream,
            Err(err) => {
                client.close();
                return output.failure(&map_daemon_connect_error(err));
            }
        };

        let result = loop {
            let next = tokio::select! {
                msg = stream.recv() => msg,
                _ = tokio::signal::ctrl_c() => {
                    stream.cancel();
                    break canceled(output);
                }
            };
            let Ok(Some(resp)) = next else {
                break incomplete(output);
            };
            if let Some(exit) =
                handle_event(&row, resp.kind, resp.entry, &resp.error_code, None, output)
            {
                break exit;
            }
        };
        client.close();
        return result;
    }

    let (Some(acct), Some(entry)) = (
        loaded.workbench.account.as_ref(),
        comp.and_then(|c| c.entry.as_ref()),
    ) else {
        return output.failure(&CliError::new(
            ErrorCode::SignInRequired,
            "Sign in to reach another Computer.",
            "sigo login",
        ));
    };
    if !entry.computer.online {
        return output.failure(&CliError::new(
            ErrorCode::ComputerOffline,
            "The selected Computer is offline.",
            "sigo computer list",
        ));
    }

    let mut remote_wait =
        match open_remote_agent_wait(&state_dir, acct, entry, &wait_req, call_timeout).await {
            Ok(w) => w,
            Err(err) => return output.failure(&err.into_cli_error()),
        };

    let result = loop {
        let next = tokio::select! {
            msg = remote_wait.stream.recv() => msg,
            _ = tokio::signal::ctrl_c() => {
                remote_wait.stream.cancel();
                break canceled(output);
            }
        };
        let Ok(Some(resp)) = next else {
            break incomplete(output);
        };
        match PeerEnvironmentOutcome::try_from(resp.outcome) {
            Ok(PeerEnvironmentOutcome::AgentEvent) => {
                if let Some(exit) = handle_event(
                    &row,
                    resp.event_kind,
                    resp.entry,
                    &resp.agent_error_code,
                    Some(&row.computer_id),
                    output,
                ) {
                    break exit;
                }
            }
            Ok(PeerEnvironmentOutcome::Pending) => {
                break output.failure(&pending_remote_approval_error(
                    &resp.verification_code,
                    &row.computer_id,
                ));
            }
            _ => {
                break output.failure(
                    &report_remote_failure(&resp.error_code, &row.computer_id).into_cli_error(),
                );
            }
        }
    };
    remote_wait.client.close();
    result
}

fn canceled(output: &mut OutputWriter<'_>) -> ExitCode {
    output.failure(&CliError::new(
        ErrorCode::Failed,
        "Agent wait canceled.",
        "sigo agent view",
    ))
}

fn incomplete(output: &mut OutputWriter<'_>) -> ExitCode {
    output.failure(&CliError::new(
        ErrorCode::Failed,
        "The Agent stream ended before the result arrived.",
        "sigo status",
    ))
}

fn handle_event(
    row: &AgentRow,
    kind: i32,
    entry: Option<sigo_protocol::terminals::v1::AgentEntry>,
    error_code: &str,
    remote: Option<&EnvironmentId>,
    output: &mut OutputWriter<'_>,
) -> Option<ExitCode> {
    let kind = WaitAgentEventKind::try_from(kind).unwrap_or(WaitAgentEventKind::Unspecified);
    let entry = match kind {
        WaitAgentEventKind::Error => return Some(output.failure(&agent_failure(error_code))),
        WaitAgentEventKind::Unspecified => return None,
        WaitAgentEventKind::Agent | WaitAgentEventKind::Done => entry.and_then(entry_from_proto),
    };
    if let (Some(expected), Some(entry)) = (remote, &entry)
        && &entry.reference.environment_id != expected
    {
        return Some(output.failure(&CliError::new(
            ErrorCode::Failed,
            "Agent response belongs to another Computer.",
            "sigo status",
        )));
    }
    if kind == WaitAgentEventKind::Done {
        let title = entry.as_ref().map_or(&row.name, |e| &e.title);
        output.result(
            &AgentWaitRecord {
                record_type: "agent_wait",
                selector: &row.selector,
                state: "Done",
                until: "done",
            },
            &format!("{} · Done", sanitize_display(title)),
        );
        return Some(ExitCode::Success);
    }
    if let Some(entry) = entry {
        let state = effective_agent_state_label(entry.state, entry.group);
        if output.is_json() {
            output.record(&AgentStateRecord {
                record_type: "agent_state",
                selector: &row.selector,
                state,
            });
        } else {
            output.progress(&format!("{} · {state}", sanitize_display(&entry.title)));
        }
    }
    None
}
