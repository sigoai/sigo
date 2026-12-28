//! Coding plan sign-in terminal lifecycle via `herdr-client` (ADR-0057, decision 0122).
//!
//! Launches the agent's own login command in a managed `herdr-core` terminal, holds an active
//! `RuntimeActivityTracker` lease while the sign-in terminal is alive so idle-check never stops
//! `sigo-runtime` mid-login, and triggers fresh CLI discovery automatically when it exits.
use herdr_client::error::CoreError;
use sigo_types::id::{CoreId, EnvironmentId};

use std::collections::BTreeMap;
use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;

use super::catalog::get_coding_plan_setup;
use crate::config::ActivityPort;
use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::labels::HERDR_SEEN_LABEL;
use herdr_client::session::{CoreSession, CoreSessionOptions};
use herdr_client::types::{EventsSubscribeParams, TerminalRunParams, TerminalState};
use sigo_coding_plans::target_login_argv;
use tokio_util::task::TaskTracker;

pub(crate) struct SignInTerminal {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub address: String,
    pub command: String,
}

/// Marks a terminal Sigo opened to sign in to a coding plan; its value is the coding plan ID.
pub(crate) const SIGN_IN_TERMINAL_LABEL: &str = "sigo.sign_in";
/// Sigo task name label displayed in terminal UI.
pub(crate) const TERMINAL_NAME_LABEL: &str = "sigo.name";

const CORE_RPC_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, thiserror::Error)]
pub(crate) enum SignInError {
    #[error("invalid coding plan: {0}")]
    InvalidCodingPlan(String),
    #[error("No reachable herdr-core on this computer.")]
    CoreUnavailable(#[source] Option<CoreError>),
    #[error("failed to start sign-in terminal: {0}")]
    LaunchFailed(#[source] CoreError),
}

fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

/// Builds the login shell command line running the coding agent's login command with fds 3/4/5
/// restored so the agent owns the terminal's PTY.
pub(crate) fn sign_in_command_line(sign_in_command: &str, executable_path: Option<&str>) -> String {
    let mut parts = sign_in_command.split_whitespace();
    let name = parts.next().unwrap_or("");
    let args: Vec<String> = parts.map(shell_quote).collect();
    let program = match executable_path.filter(|p| !p.is_empty()) {
        Some(path) => shell_quote(path),
        None => name.to_owned(),
    };
    let mut argv_parts = Vec::with_capacity(1 + args.len());
    argv_parts.push(program);
    argv_parts.extend(args);
    format!("{} <&3 >&4 2>&5 3<&- 4>&- 5>&-", argv_parts.join(" "))
}

/// Resolves candidate local `herdr-core` socket paths without spawning any process.
pub(crate) fn resolve_local_core_sockets() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(hc_socket) = std::env::var("HC_SOCKET")
        && !hc_socket.trim().is_empty()
    {
        candidates.push(PathBuf::from(hc_socket.trim()));
    }
    if let Ok(raw_list) = std::env::var("SIGO_CORE_SOCKETS")
        && let Ok(list) = serde_json::from_str::<Vec<String>>(&raw_list)
    {
        for entry in list {
            let p = PathBuf::from(entry);
            if !p.as_os_str().is_empty() && !candidates.contains(&p) {
                candidates.push(p);
            }
        }
    }
    if !candidates.is_empty() {
        return candidates;
    }

    let mut dirs = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR")
        && !xdg.is_empty()
    {
        dirs.push(PathBuf::from(xdg).join("herdr"));
    }
    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        dirs.push(PathBuf::from(&home).join(".herdr"));
        dirs.push(PathBuf::from(&home).join(".local/state/herdr"));
        #[cfg(target_os = "macos")]
        dirs.push(PathBuf::from(&home).join("Library/Application Support/herdr"));
    }
    for dir in dirs {
        let default_sock = dir.join("hc.sock");
        if default_sock.exists() && !candidates.contains(&default_sock) {
            candidates.push(default_sock);
        }
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) == Some("sock")
                    && !candidates.contains(&path)
                {
                    candidates.push(path);
                }
            }
        }
    }
    candidates
}

async fn connect_first_local_core() -> Result<CoreSession, SignInError> {
    let sockets = resolve_local_core_sockets();
    let opts = CoreSessionOptions {
        connect_timeout: Duration::from_secs(3),
        handshake_timeout: Duration::from_secs(3),
        default_rpc_timeout: CORE_RPC_TIMEOUT,
        idle_heartbeat: None,
        ..CoreSessionOptions::default()
    };
    let mut last_error = None;
    for socket in sockets {
        match CoreSession::connect(&socket, opts.clone()).await {
            Ok(session) => return Ok(session),
            Err(err) => last_error = Some(err),
        }
    }
    Err(SignInError::CoreUnavailable(last_error))
}

/// Starts a coding-plan sign-in terminal on the local `herdr-core` and spawns a background watcher
/// that holds a `RuntimeActivityTracker` active lease until the terminal exits, then invokes
/// `on_exit` to refresh CLI discovery and update readiness.
pub(crate) async fn start_coding_plan_sign_in<F, Fut>(
    environment_id: EnvironmentId,
    coding_plan: &str,
    executable_path: Option<&str>,
    activity: std::sync::Arc<dyn ActivityPort>,
    tasks: TaskTracker,
    on_exit: F,
) -> Result<SignInTerminal, SignInError>
where
    F: FnOnce() -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let Some(setup) = get_coding_plan_setup(coding_plan) else {
        return Err(SignInError::InvalidCodingPlan(coding_plan.to_owned()));
    };

    let session = connect_first_local_core().await?;
    let core_id = session.identity().id.clone();

    // Subscribe BEFORE launching the terminal so a fast-exiting login command cannot race past us.
    let mut sub = session
        .subscribe_events(EventsSubscribeParams::default(), Some(CORE_RPC_TIMEOUT))
        .await
        .map_err(SignInError::LaunchFailed)?;

    let mut labels = BTreeMap::new();
    labels.insert(SIGN_IN_TERMINAL_LABEL.to_owned(), coding_plan.to_owned());
    labels.insert(
        TERMINAL_NAME_LABEL.to_owned(),
        format!("Sign in to {}", setup.display_name),
    );
    labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());

    let cwd = std::env::var("HOME").ok().filter(|h| !h.is_empty());
    let command_line = sign_in_command_line(setup.sign_in_command, executable_path);

    let run = session
        .terminal_run(TerminalRunParams {
            argv: Some(target_login_argv(&command_line)),
            cwd,
            labels: Some(labels),
            keep: Some(false),
            ..Default::default()
        })
        .await
        .map_err(SignInError::LaunchFailed)?;

    let address = run.address.clone();
    let initial_live = run.state == TerminalState::Live;

    // Hold an active runtime lease while the sign-in terminal is alive so idle-check never stops
    // `sigo-runtime` mid-login.
    let lease = activity.acquire_lease();
    let watch_address = address.clone();
    tasks.spawn(async move {
        let _lease = lease;
        if initial_live {
            loop {
                match sub.next_event().await {
                    Some(Ok(CoreEventNotification::Event {
                        event_type,
                        terminal,
                        ..
                    })) if terminal == watch_address
                        && matches!(
                            event_type,
                            CoreEventType::Finished { .. }
                                | CoreEventType::Removed
                                | CoreEventType::Lost
                        ) =>
                    {
                        break;
                    }
                    Some(Ok(CoreEventNotification::Missed { terminals, .. })) => {
                        let still_live = terminals
                            .iter()
                            .any(|t| t.address == watch_address && t.state == TerminalState::Live);
                        if !still_live {
                            break;
                        }
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) | None => break,
                }
            }
        }
        drop(sub);
        drop(session);
        on_exit().await;
    });

    Ok(SignInTerminal {
        environment_id,
        core_id,
        address,
        command: setup.sign_in_command.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_in_command_line_quotes_executable_and_args() {
        assert_eq!(
            sign_in_command_line("codex login", Some("/tmp/fake bin/codex")),
            "'/tmp/fake bin/codex' 'login' <&3 >&4 2>&5 3<&- 4>&- 5>&-"
        );
        assert_eq!(
            sign_in_command_line("claude auth login", None),
            "claude 'auth' 'login' <&3 >&4 2>&5 3<&- 4>&- 5>&-"
        );
    }
}
