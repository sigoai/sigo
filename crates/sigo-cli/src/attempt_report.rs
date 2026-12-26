//! `sigo attempt report`: how an agent tells Sigo that its work on a Task is done or given up
//! (ADR-0104).
//!
//! An agent reads every line printed here and does what it says, so each error names the next step.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use clap::Args;
use serde::Serialize;
use sigo_host_core::{LocalClientError, LocalDaemonClient, SocketPermissionError};
use sigo_protocol::bots::v1::{AttemptReportOutcome, BotsServiceClient, ReportAttemptRequest};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_types::error::{DomainError, ErrorKind};

use crate::account::build_runtime;
use crate::codes::{ErrorCode, ExitCode};
use crate::failure::rpc_failure;
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// The daemon may have to start the Runtime first.
const REPORT_DEADLINE_MS: u64 = 30_000;
const RUN_AGAIN: &str =
    "Run the same command again. If it keeps failing, say in your reply that the report failed.";
const HELP: &str = "sigo attempt report --help";

pub(crate) const LONG_HELP: &str = "\
Tell Sigo that you finished the Task it gave you, or that you cannot finish it.

Only the coding agent that got the Task runs this. The whole command, with its token, is in the \
message Sigo gave you. Copy it and replace only the summary. The token works once, for that piece \
of work only.

Run it after you checked your work, and run it until it says that Sigo has your report. A report is \
not the end of the Task: Sigo checks the work next, and may send it back with a new command.";

#[derive(Debug, Args)]
#[command(group = clap::ArgGroup::new("outcome").required(true).args(["done", "gave_up"]))]
pub(crate) struct ReportArgs {
    /// The work is finished and you checked it.
    #[arg(long)]
    done: bool,
    /// You cannot finish the work. Say why in the summary.
    #[arg(long)]
    gave_up: bool,
    /// What you changed and how you checked it, or why you gave up.
    #[arg(long, value_name = "TEXT", allow_hyphen_values = true)]
    summary: String,
    /// The one-use token from the message Sigo gave you.
    #[arg(long)]
    token: String,
    /// Where the Sigo that gave you the Task keeps its state. Copy it from the message.
    #[arg(long, value_name = "DIRECTORY")]
    state_dir: Option<PathBuf>,
}

#[derive(Serialize)]
struct Reported {
    #[serde(rename = "type")]
    record_type: &'static str,
    outcome: &'static str,
}

pub(crate) fn run(args: ReportArgs, output: &mut OutputWriter<'_>) -> ExitCode {
    let (outcome, word) = if args.done {
        (AttemptReportOutcome::Done, "done")
    } else {
        (AttemptReportOutcome::GaveUp, "gave_up")
    };
    let state_dir = args.state_dir.unwrap_or_else(cli_state_dir);
    let request = ReportAttemptRequest {
        token: args.token,
        outcome: outcome.into(),
        summary: args.summary,
    };
    match build_runtime().and_then(|runtime| runtime.block_on(send(&state_dir, &request))) {
        Ok(()) => {
            output.result(
                &Reported {
                    record_type: "attempt_report",
                    outcome: word,
                },
                "Sigo has your report. There is nothing more to do.",
            );
            ExitCode::Success
        }
        Err(error) => output.failure(&error),
    }
}

async fn send(state_dir: &Path, request: &ReportAttemptRequest) -> Result<(), CliError> {
    let daemon = LocalDaemonClient::connect(state_dir, CONNECT_TIMEOUT)
        .await
        .map_err(|error| not_connected(&error))?;
    let options = RpcCallOptions {
        deadline_ms: REPORT_DEADLINE_MS,
        ..Default::default()
    };
    let reported = BotsServiceClient::new(daemon.rpc().clone())
        .report_attempt(request, options)
        .await;
    daemon.close();
    reported.map(|_| ()).map_err(refused)
}

fn not_connected(error: &LocalClientError) -> CliError {
    let blocked = match error {
        LocalClientError::Connect(error)
        | LocalClientError::Permissions(SocketPermissionError::Unreadable(error)) => {
            error.kind() == io::ErrorKind::PermissionDenied
        }
        _ => false,
    };
    if blocked {
        return CliError::new(
            ErrorCode::Failed,
            "Not reported. A sandbox blocked the connection to Sigo.",
            "Ask for permission to run the same command again outside the sandbox.",
        );
    }
    CliError::new(
        ErrorCode::ComputerOffline,
        "Not reported. Sigo is not running on this computer.",
        "Wait a minute, then run the same command again. If it still fails, say in your reply that \
         the report failed.",
    )
}

fn refused(error: RpcError) -> CliError {
    let mut error: DomainError = rpc_failure(error);
    if let Some(next) = error.details.remove("next") {
        return CliError::new(ErrorCode::Failed, error.message, next);
    }
    if error.kind == ErrorKind::InvalidArgument {
        return CliError::new(
            ErrorCode::Usage,
            format!("Not reported. {}", error.message),
            "Correct the command and run it again.",
        );
    }
    CliError::new(
        ErrorCode::Failed,
        "Sigo did not confirm the report.",
        RUN_AGAIN,
    )
}

/// A command line that clap cannot read. `None` when it is not `sigo attempt report`.
pub(crate) fn unreadable(args: &[String], error: &clap::Error) -> Option<CliError> {
    if !matches!(args, [_, attempt, report, ..] if attempt == "attempt" && report == "report") {
        return None;
    }
    let rendered = error.render().to_string();
    let reason: Vec<&str> = rendered
        .lines()
        .take_while(|line| !line.starts_with("Usage:") && !line.trim_start().starts_with("tip:"))
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    Some(CliError::new(
        ErrorCode::Usage,
        format!(
            "Not reported. {}",
            reason.join(" ").trim_start_matches("error: ")
        ),
        format!(
            "Copy the whole command from the message Sigo gave you and put the summary in single \
             quotes. See {HELP}."
        ),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blocked_connection_names_the_sandbox_and_a_missing_one_does_not() {
        let blocked = not_connected(&LocalClientError::Connect(io::Error::from_raw_os_error(1)));
        assert!(blocked.next.contains("outside the sandbox"), "{blocked:?}");
        for error in [
            LocalClientError::Connect(io::ErrorKind::ConnectionRefused.into()),
            LocalClientError::Permissions(SocketPermissionError::Missing),
        ] {
            let missing = not_connected(&error);
            assert!(!missing.message.contains("sandbox"), "{missing:?}");
            assert!(missing.next.contains("run the same command again"));
        }
    }

    #[test]
    fn an_unconfirmed_report_is_repeated() {
        let unknown = refused(RpcError::DeadlineExceeded);
        assert!(unknown.next.starts_with("Run the same command again."));
    }
}
