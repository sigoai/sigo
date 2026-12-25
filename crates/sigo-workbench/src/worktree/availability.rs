use super::{
    AgentPresetAvailability, Command, CoreSession, Duration, GetAgentAvailabilityResponse,
    HOST_RUNTIME_DISCOVERY_COMMAND, HashMap, PROBE_MARKER, PROBE_TIMEOUT, Stdio, login_shell,
};

// ---------------------------------------------------------------------------
// Agent availability (ADR-0057)
// ---------------------------------------------------------------------------

pub(super) async fn probe_local_agent_availability() -> Option<GetAgentAvailabilityResponse> {
    let shell = login_shell();
    let stdout = run_login_shell_fd4(&shell, HOST_RUNTIME_DISCOVERY_COMMAND, PROBE_TIMEOUT).await?;
    Some(parse_agent_availability_output(&stdout))
}

pub(super) async fn probe_remote_agent_availability(
    session: &CoreSession,
    machine_name: &str,
) -> Option<GetAgentAvailabilityResponse> {
    let argv = target_login_argv(HOST_RUNTIME_DISCOVERY_COMMAND);
    let timeout_secs = u32::try_from(PROBE_TIMEOUT.as_secs().max(1)).unwrap_or(u32::MAX);
    let res = session
        .machine_exec(
            &argv,
            None,
            Some(machine_name),
            Some(timeout_secs),
            Some(PROBE_TIMEOUT + Duration::from_secs(1)),
        )
        .await
        .ok()?;
    if res.timed_out || res.code != Some(0) {
        return None;
    }
    let decoded = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &res.stdout)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .unwrap_or(res.stdout);
    Some(parse_agent_availability_output(&decoded))
}

pub(super) async fn run_login_shell_fd4(
    shell: &str,
    command: &str,
    timeout: Duration,
) -> Option<String> {
    let output = tokio::time::timeout(
        timeout,
        Command::new("/bin/sh")
            .args([
                "-c",
                r#"exec 4>&1; exec "$0" -l -c "$1" </dev/null >/dev/null 2>&1"#,
                shell,
                command,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(super) fn parse_agent_availability_output(output: &str) -> GetAgentAvailabilityResponse {
    let mut found: HashMap<&str, bool> = HashMap::new();
    for line in output.lines() {
        let trimmed = line.strip_suffix('\r').unwrap_or(line);
        let Some(rest) = trimmed.strip_prefix(PROBE_MARKER) else {
            continue;
        };
        let mut parts = rest.split('\t');
        let id = parts.next().unwrap_or("");
        let path = parts.next().unwrap_or("");
        let status = parts.next().unwrap_or("");
        if id.is_empty() || !path.starts_with('/') {
            continue;
        }
        if matches!(status, "ready" | "sign_in_required") {
            found.insert(id, true);
        }
    }

    let status_of = |id: &str| {
        if found.get(id).copied().unwrap_or(false) {
            AgentPresetAvailability::Available as i32
        } else {
            AgentPresetAvailability::Missing as i32
        }
    };

    GetAgentAvailabilityResponse {
        claude: status_of("claude-code"),
        codex: status_of("codex"),
        opencode: status_of("opencode"),
        antigravity: status_of("antigravity"),
    }
}

fn target_login_argv(command: &str) -> Vec<String> {
    vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        r#"exec 4>&1; exec "${SHELL:-/bin/sh}" -l -c "$1" </dev/null >/dev/null 2>&1"#.to_owned(),
        "sigo-agent".to_owned(),
        command.to_owned(),
    ]
}
