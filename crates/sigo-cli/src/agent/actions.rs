use super::{
    AGENT_REQUEST_TIMEOUT, AgentState, CliDaemonClient, CliError, ErrorCode, ExitCode, IsTerminal,
    LOCAL_CONNECT_TIMEOUT, OutputWriter, ProtoAgentRequest, ReplyAgentRequest, ReplyInputKind,
    Serialize, StopAgentRequest, TerminalRef, Write, agent_failure, agent_write_failure,
    choose_agent, cli_state_dir, io, is_valid_quick_reply_key, is_valid_quick_reply_text,
    load_agents, map_daemon_connect_error, reply_remote_agent, sanitize_display, stop_remote_agent,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentActionRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    selector: &'a str,
}

/// Runs `sigo agent reply [agent] [text] [--text <text>] [--key <key>] [--computer <c>]`.
pub async fn run_reply(
    agent: Option<&str>,
    text_arg: Option<String>,
    computer: Option<&str>,
    text_flag: Option<String>,
    key_flag: Option<String>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo agent reply";
    let supplied_count = [text_arg.is_some(), text_flag.is_some(), key_flag.is_some()]
        .into_iter()
        .filter(|&b| b)
        .count();

    let (input_kind, input_value) = if supplied_count != 1 {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Provide one line of reply text or one supported key.",
            format!("{command} --help"),
        ));
    } else if let Some(key) = key_flag {
        if !is_valid_quick_reply_key(&key) {
            return output.failure(&CliError::new(
                ErrorCode::Usage,
                "Provide one line of reply text or one supported key.",
                format!("{command} --help"),
            ));
        }
        (ReplyInputKind::Key, key)
    } else {
        let text = text_flag.or(text_arg).unwrap_or_default();
        if !is_valid_quick_reply_text(&text) {
            return output.failure(&CliError::new(
                ErrorCode::Usage,
                "Provide one line of reply text or one supported key.",
                format!("{command} --help"),
            ));
        }
        (ReplyInputKind::Text, text)
    };

    let state_dir = cli_state_dir();
    let res = async {
        let loaded = load_agents(&state_dir, computer, agent, command).await?;
        let (selected, _) = choose_agent(&loaded, agent, command)?;
        let Some(request) = selected.entry.request.clone() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected agent has no current Request to answer.",
                "sigo inbox",
            ));
        };
        let reply_req = ReplyAgentRequest {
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
            input_kind: input_kind as i32,
            input_value,
        };
        let comp = loaded
            .workbench
            .computers
            .iter()
            .find(|c| c.id == selected.row.computer_id);
        let resp = if comp.is_some_and(|c| c.local) {
            let client = CliDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                .await
                .map_err(map_daemon_connect_error)?;
            let r = client
                .reply_agent(&reply_req, AGENT_REQUEST_TIMEOUT)
                .await
                .map_err(agent_write_failure);
            client.close();
            r?
        } else {
            let (Some(acct), Some(entry)) = (
                loaded.workbench.account.as_ref(),
                comp.and_then(|c| c.entry.as_ref()),
            ) else {
                return Err(CliError::new(
                    ErrorCode::SignInRequired,
                    "Sign in to reach another Computer.",
                    "sigo login",
                ));
            };
            if !entry.computer.online {
                return Err(CliError::new(
                    ErrorCode::ComputerOffline,
                    "The selected Computer is offline.",
                    "sigo computer list",
                ));
            }
            reply_remote_agent(&state_dir, acct, entry, &reply_req, AGENT_REQUEST_TIMEOUT)
                .await
                .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)?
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
        Ok(selected.row.clone())
    }
    .await;

    match res {
        Ok(row) => {
            output.result(
                &AgentActionRecord {
                    record_type: "agent_reply",
                    selector: &row.selector,
                },
                &format!("Replied to {}.", sanitize_display(&row.name)),
            );
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}

fn confirm_change(yes: bool, message: &str, command: &str) -> Result<(), CliError> {
    if yes {
        return Ok(());
    }
    let next = format!("{command} --yes");
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "This operation requires confirmation.",
            next,
        ));
    }
    let mut stderr = io::stderr().lock();
    let _ = write!(stderr, "{message} [y/N] ");
    let _ = stderr.flush();
    drop(stderr);
    let mut line = String::new();
    if io::stdin().read_line(&mut line).is_err() {
        return Err(CliError::new(
            ErrorCode::Failed,
            "No changes made.",
            command,
        ));
    }
    let trimmed = line.trim().to_ascii_lowercase();
    if trimmed == "y" || trimmed == "yes" {
        Ok(())
    } else {
        Err(CliError::new(
            ErrorCode::Failed,
            "No changes made.",
            command,
        ))
    }
}

/// Runs `sigo agent stop [agent] [--yes] [--computer <c>]`.
pub async fn run_stop(
    agent: Option<&str>,
    computer: Option<&str>,
    yes: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo agent stop";
    let state_dir = cli_state_dir();
    let res = async {
        let loaded = load_agents(&state_dir, computer, agent, command).await?;
        let (selected, _) = choose_agent(&loaded, agent, command)?;
        confirm_change(
            yes,
            &format!(
                "Stop the turn for {}?",
                sanitize_display(&selected.row.name)
            ),
            command,
        )?;
        let stop_req = StopAgentRequest {
            reference: Some(TerminalRef {
                environment_id: selected.entry.reference.environment_id.to_string(),
                core_id: selected.entry.reference.core_id.to_string(),
                terminal_id: selected.entry.reference.address.to_string(),
            }),
            has_created_at: selected.entry.created_at.is_some(),
            created_at: selected.entry.created_at.unwrap_or(0),
            turn: selected.entry.turn,
            state: selected.entry.state.map_or(0, AgentState::to_proto),
            has_since: selected.entry.since.is_some(),
            since: selected.entry.since.unwrap_or(0),
        };
        let comp = loaded
            .workbench
            .computers
            .iter()
            .find(|c| c.id == selected.row.computer_id);
        let resp = if comp.is_some_and(|c| c.local) {
            let client = CliDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                .await
                .map_err(map_daemon_connect_error)?;
            let r = client
                .stop_agent(&stop_req, AGENT_REQUEST_TIMEOUT)
                .await
                .map_err(agent_write_failure);
            client.close();
            r?
        } else {
            let (Some(acct), Some(entry)) = (
                loaded.workbench.account.as_ref(),
                comp.and_then(|c| c.entry.as_ref()),
            ) else {
                return Err(CliError::new(
                    ErrorCode::SignInRequired,
                    "Sign in to reach another Computer.",
                    "sigo login",
                ));
            };
            if !entry.computer.online {
                return Err(CliError::new(
                    ErrorCode::ComputerOffline,
                    "The selected Computer is offline.",
                    "sigo computer list",
                ));
            }
            stop_remote_agent(&state_dir, acct, entry, &stop_req, AGENT_REQUEST_TIMEOUT)
                .await
                .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)?
        };
        if !resp.error_code.is_empty() {
            return Err(agent_failure(&resp.error_code));
        }
        if !resp.stopped {
            return Err(agent_failure("not_stopped"));
        }
        Ok(selected.row.clone())
    }
    .await;

    match res {
        Ok(row) => {
            output.result(
                &AgentActionRecord {
                    record_type: "agent_stop",
                    selector: &row.selector,
                },
                &format!("Stopped {}.", sanitize_display(&row.name)),
            );
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}
