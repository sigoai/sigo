//! Local `sigo terminal attach [selector] [--json]` implementation (ADR-0028, ADR-0062, ADR-0072).
//!
//! Guarantees:
//! - RAII `termios` raw mode guard restores the original TTY settings on EVERY exit path.
//! - Starts in Observing mode: `SIGWINCH` updates local geometry without resizing the PTY until
//!   the user types and implicitly takes control.
//! - Immediate first reconnect attempt (0 ms) after disconnect so planned daemon restarts resume
//!   within `< 100 ms` with 0 gaps and 0 duplicates.
//! - Input queue bounded to 16 KiB and 10 s; NEVER silently replays unacknowledged input.

use sigo_types::id::EnvironmentId;
use std::collections::VecDeque;
use std::io::IsTerminal;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::daemon_rpc::CliDaemonClient;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use serde::{Deserialize, Serialize};
use sigo_daemon_client::LocalClientError;
#[cfg(unix)]
use sigo_platform::tty::{RawMode, RawTerminalGuard, read_timeout, terminal_size};
use sigo_protocol::terminals::v1::EnvironmentCatalog;
use sigo_records::ATTACH_NOTICE_SENTINEL;
use sigo_records::records::{
    ClientInstanceId, ControlOwner, DownstreamRecord, InputReceiptResult, InputRejection,
    MAX_TERMINAL_INPUT_CHUNK_BYTES, MountMode, RecordDecoder, TERMINAL_RECORDS_VERSION, TakeResult,
    TerminalGrid, TerminalReference, TerminalResumeCursor, UpstreamRecord, encode_upstream,
};
use sigo_records::reference::{
    ReferenceResolution, ResourceKind, parse_reference, resolve_reference,
};
use sigo_service_client::{CloudEnvironmentState, CloudWakeOutcome};
use sigo_service_client::{ServiceClient, ServiceError};
use tokio::sync::mpsc;

use crate::codes::{ErrorCode, ExitCode};
use crate::computer::{
    CatalogEntry, ComputerCatalog, load_computer_catalog, require_generation, select_computer,
};
use crate::failure::{
    DETAIL_REQUEST_ID, FailureContext, local_client_failure, reported_failure, service_failure,
};
use crate::local_state::{cli_state_dir, read_environment_id_if_exists};
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{
    RemoteConnectError, ensure_local_daemon_running, get_remote_workbench_catalog,
    open_remote_terminal_attach,
};
use crate::terminal::{fetch_local_catalog, read_reference_context, resolve_pane_or_fail};
use crate::workbench::project_workbench_catalog;

#[cfg(unix)]
mod connection;
#[cfg(unix)]
mod input;
#[cfg(unix)]
mod state;
#[cfg(unix)]
mod target;
#[cfg(all(test, unix))]
use connection::records_revision_failure;
#[cfg(unix)]
use connection::{AttemptOutcome, run_single_connection};
#[cfg(unix)]
use input::StdinReaderHandle;
#[cfg(unix)]
use state::{AttachState, MountHistory};
#[cfg(unix)]
use target::{AttachTarget, PreparedAttach, prepare_attach_target};

const MOUNT_ID: u32 = 1;
const MAX_QUEUED_INPUT_BYTES: usize = 16 * 1024;
const INPUT_QUEUE_LIFETIME: Duration = Duration::from_secs(10);
const RECONNECT_WINDOW: Duration = Duration::from_secs(30);
const RECONNECT_DELAYS_MS: &[u64] = &[0, 100, 250, 500, 1_000, 2_000];
const RESIZE_DEBOUNCE: Duration = Duration::from_millis(25);
/// How often the stdin reader checks whether it must stop.
#[cfg(unix)]
const STDIN_POLL_INTERVAL: Duration = Duration::from_millis(25);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const CLOUD_READINESS_WAIT: Duration = Duration::from_secs(30);
const CLOUD_PROBE_WAIT: Duration = Duration::from_secs(2);
const CLOUD_RETRY_INTERVAL: Duration = Duration::from_millis(1_250);
const REMOTE_CATALOG_TIMEOUT: Duration = Duration::from_secs(16);

/// The size of the terminal that this command runs in, or `None` when it reports none.
#[cfg(unix)]
fn measure_grid() -> Option<TerminalGrid> {
    let size = terminal_size(std::io::stdout())
        .or_else(|| terminal_size(std::io::stderr()))
        .or_else(|| terminal_size(std::io::stdin()))?;
    Some(TerminalGrid {
        cols: size.columns,
        rows: size.rows,
    })
}

/// Runs `sigo terminal attach [reference] [--json]`.
pub async fn run_attach(reference: Option<&str>, output: &mut OutputWriter<'_>) -> ExitCode {
    if !std::io::stdin().is_terminal() {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Terminal attach requires a TTY on stdin.",
            "sigo terminal view",
        ));
    }
    if !output.is_json() && !std::io::stdout().is_terminal() {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Raw Terminal attach requires a TTY on stdout.",
            "sigo terminal attach --json",
        ));
    }

    #[cfg(unix)]
    let Some(grid) = measure_grid() else {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "This terminal does not report its size.",
            "stty rows <rows> cols <columns>",
        ));
    };

    let state_dir = cli_state_dir();
    #[cfg(unix)]
    {
        let (target, target_ref) = match prepare_attach_target(&state_dir, reference, output).await
        {
            Ok(PreparedAttach::Ready { target, reference }) => (target, reference),
            Ok(PreparedAttach::Cancelled) => return ExitCode::Success,
            Err(err) => return output.failure(&err),
        };

        let raw_guard = match RawTerminalGuard::enter(std::io::stdin(), RawMode::Full) {
            Ok(g) => g,
            Err(err) => {
                return output.failure(&CliError::new(
                    ErrorCode::Failed,
                    format!("Could not enter raw terminal mode: {err}"),
                    "sigo terminal view",
                ));
            }
        };

        let exit_code = run_attach_loop(&state_dir, target, target_ref, grid, output).await;
        // Explicitly drop raw mode guard before returning so `termios` is always restored cleanly.
        drop(raw_guard);
        exit_code
    }

    #[cfg(not(unix))]
    {
        let _ = (state_dir, reference);
        output.failure(&CliError::new(
            ErrorCode::Failed,
            "Interactive terminal attach is only supported on Unix systems.",
            "sigo terminal view",
        ))
    }
}

#[cfg(unix)]
async fn run_attach_loop(
    state_dir: &Path,
    mut target: AttachTarget,
    reference: TerminalReference,
    grid: TerminalGrid,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    use tokio::signal::unix::{SignalKind, signal};

    let mut sigint = signal(SignalKind::interrupt()).ok();
    let mut sigterm = signal(SignalKind::terminate()).ok();
    let mut sighup = signal(SignalKind::hangup()).ok();
    let mut sigquit = signal(SignalKind::quit()).ok();
    let mut sigwinch = signal(SignalKind::window_change()).ok();

    let mut stdin = StdinReaderHandle::spawn();
    let mut state = AttachState::new(grid, measure_grid);

    let mut attempts: usize = 0;
    let mut reconnect_deadline: Option<Instant> = None;

    loop {
        if state.mounts == MountHistory::ThisAttempt {
            state.mounts = MountHistory::Earlier;
        }
        let outcome = run_single_connection(
            state_dir,
            &mut target,
            &reference,
            &mut state,
            output,
            &mut stdin.rx,
            &mut sigint,
            &mut sigterm,
            &mut sighup,
            &mut sigquit,
            &mut sigwinch,
        )
        .await;

        match outcome {
            AttemptOutcome::CleanExit => break ExitCode::Success,
            AttemptOutcome::Fatal(err) => break output.failure(&err),
            AttemptOutcome::Disconnected => {
                if state.mounts == MountHistory::ThisAttempt
                    || (state.mounts == MountHistory::Earlier && reconnect_deadline.is_none())
                {
                    attempts = 0;
                    reconnect_deadline = Some(Instant::now() + RECONNECT_WINDOW);
                    AttachState::report(output, "reconnecting", None);
                }
                state.on_disconnect(output);

                let delay_ms = if let Some(&d) = RECONNECT_DELAYS_MS.get(attempts) {
                    attempts += 1;
                    d
                } else if reconnect_deadline.is_some_and(|dl| Instant::now() < dl) {
                    2_000
                } else {
                    break output.failure(&CliError::new(
                        ErrorCode::ComputerOffline,
                        "Could not connect to the selected Terminal.",
                        "sigo status",
                    ));
                };

                if delay_ms > 0 {
                    // Continue buffering stdin while sleeping between reconnect attempts!
                    let sleep = tokio::time::sleep(Duration::from_millis(delay_ms));
                    tokio::pin!(sleep);
                    let mut cancelled = false;
                    loop {
                        tokio::select! {
                            () = &mut sleep => break,
                            maybe_bytes = stdin.rx.recv() => {
                                if let Some(bytes) = maybe_bytes { state.enqueue_input(bytes, output) } else {
                                    cancelled = true;
                                    break;
                                }
                            }
                            () = recv_opt(&mut sigwinch) => {
                                // Observing/disconnected: never send resize; new grid will be read on take.
                            }
                            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                                cancelled = true;
                                break;
                            }
                        }
                    }
                    if cancelled {
                        break ExitCode::Success;
                    }
                }
            }
        }
    }
}

#[cfg(unix)]
async fn recv_opt(sig: &mut Option<tokio::signal::unix::Signal>) {
    if let Some(s) = sig.as_mut() {
        let _ = s.recv().await;
    } else {
        std::future::pending::<()>().await;
    }
}

#[cfg(unix)]
async fn recv_stop_signal(
    sigint: &mut Option<tokio::signal::unix::Signal>,
    sigterm: &mut Option<tokio::signal::unix::Signal>,
    sighup: &mut Option<tokio::signal::unix::Signal>,
    sigquit: &mut Option<tokio::signal::unix::Signal>,
) {
    tokio::select! {
        () = recv_opt(sigint) => {}
        () = recv_opt(sigterm) => {}
        () = recv_opt(sighup) => {}
        () = recv_opt(sigquit) => {}
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn on_disconnect_preserves_resume_control_across_failed_reconnects_and_drops_in_flight_input() {
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut writer = OutputWriter::new(true, false, true, &mut stdout, &mut stderr);
        let mut state = AttachState::new(
            TerminalGrid {
                cols: 120,
                rows: 40,
            },
            || None,
        );
        state.ready = true;
        state.epoch = Some(2);
        state.enqueue_input(b"secret".to_vec(), &mut writer);
        let sent = state.next_upstream_to_send(&mut writer);
        assert!(matches!(sent, Some(UpstreamRecord::Input { seq: 1, .. })));
        assert_eq!(state.in_flight_seq, Some(1));

        // First disconnect while controlling + unacknowledged input in flight.
        state.on_disconnect(&mut writer);
        assert!(state.resume_control);
        assert_eq!(state.in_flight_seq, None);
        assert_eq!(state.queued_bytes, 0);

        // Subsequent failed reconnect attempts must NOT clobber `resume_control`.
        state.on_disconnect(&mut writer);
        state.on_disconnect(&mut writer);
        assert!(state.resume_control);

        let text = String::from_utf8(stdout).expect("utf8 json output");
        assert!(text.contains("Terminal input was not confirmed. It will not be sent again."));
    }

    #[test]
    fn only_this_terminal_records_revision_is_accepted() {
        for computer_id in [None, Some(&EnvironmentId::from_static("studio"))] {
            assert!(records_revision_failure(TERMINAL_RECORDS_VERSION, computer_id).is_none());
            for version in [TERMINAL_RECORDS_VERSION - 1, TERMINAL_RECORDS_VERSION + 1] {
                let failure = records_revision_failure(version, computer_id)
                    .expect("another revision is refused");
                let next = failure.next.to_lowercase();
                assert!(next.contains("update"), "{next}");
            }
        }
    }

    #[test]
    fn a_stated_grid_is_what_the_next_resize_is_measured_against() {
        let mut state = AttachState::new(
            TerminalGrid {
                cols: 120,
                rows: 40,
            },
            || None,
        );
        state.epoch = Some(2);
        let grid = state.grid;
        state.sent_size = Some(TerminalGrid {
            cols: grid.cols + 1,
            rows: grid.rows,
        });
        assert!(matches!(
            state.build_resize_if_changed(),
            Some(UpstreamRecord::Resize { epoch: 2, cols, .. }) if cols == grid.cols
        ));
        state.sent_size = Some(grid);
        assert!(state.build_resize_if_changed().is_none());
    }

    #[test]
    fn a_grid_is_measured_again_and_never_replaced_by_a_default() {
        let measured = TerminalGrid { cols: 72, rows: 22 };
        let mut state = AttachState::new(
            TerminalGrid {
                cols: 120,
                rows: 40,
            },
            || Some(TerminalGrid { cols: 72, rows: 22 }),
        );
        assert_eq!(state.current_grid(), measured);
        assert!(matches!(
            state.build_take(false),
            UpstreamRecord::Take {
                cols: 72,
                rows: 22,
                ..
            }
        ));
        state.measure = || None;
        assert_eq!(state.current_grid(), measured, "the size measured last");
    }
}
