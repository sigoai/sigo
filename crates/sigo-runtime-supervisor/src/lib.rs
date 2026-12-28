//! Host side of the private Runtime channel.

mod config;
mod host;
#[cfg(unix)]
mod launch;
#[cfg(unix)]
pub use launch::{LaunchError, launch};
mod rpc;
mod snapshot_key_rotation;
mod supervisor;

pub use snapshot_key_rotation::rotate_snapshot_keys;
pub use supervisor::{RUNTIME_MODULE_NAME, RuntimeSupervisor};

pub use config::{RuntimeSupervisorConfig, drain_timeout, sigterm_grace};
pub use rpc::{
    Call, Command, IdleStatus, OperationCompletion, PreviewError, PreviewResult, RuntimeClient,
    RuntimeExitClass, RuntimeStateBotPushSource, RuntimeUnavailable, RuntimeWakeSource, State,
    StateStream, StateUpdate, TerminalLoan, WakeResult, WebhookResult, WorkspaceWorkPort,
    classify_runtime_exit, forward_streams, has_configured_work, has_webhook_endpoints,
    send_trailer_and_close, serve_runtime_requests,
};

/// Emits human-readable Runtime lifecycle notices to stdout when running foreground
/// `sigo daemon run` without `--json`.
pub fn emit_runtime_lifecycle_notice(line: &str) {
    let mut is_daemon_run = false;
    let mut is_json = false;
    for arg in std::env::args_os() {
        if arg == "run" || arg == "start" {
            is_daemon_run = true;
        } else if arg == "--json" {
            is_json = true;
        }
    }
    if is_daemon_run && !is_json {
        #[cfg(unix)]
        {
            use std::io::Write as _;
            use std::os::fd::AsFd;
            if let Ok(stdout) = std::io::stdout().as_fd().try_clone_to_owned() {
                let _ = std::fs::File::from(stdout).write_all(format!("{line}\n").as_bytes());
            }
        }
    }
}
