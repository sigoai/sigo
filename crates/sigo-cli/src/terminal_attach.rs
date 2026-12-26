//! Local `sigo terminal attach [selector] [--json]` implementation (ADR-0028, ADR-0062, ADR-0072).
//!
//! Guarantees:
//! - RAII `termios` raw mode guard restores the original TTY settings on EVERY exit path.
//! - Starts in Observing mode: `SIGWINCH` updates local geometry without resizing the PTY until
//!   the user types and implicitly takes control.
//! - Immediate first reconnect attempt (0 ms) after disconnect so planned daemon restarts resume
//!   within `< 100 ms` with 0 gaps and 0 duplicates.
//! - Input queue bounded to 16 KiB and 10 s; NEVER silently replays unacknowledged input.

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::io::IsTerminal;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use serde::{Deserialize, Serialize};
use sigo_host_core::{ATTACH_NOTICE_SENTINEL, LocalClientError, LocalDaemonClient};
#[cfg(unix)]
use sigo_platform::tty::{RawMode, RawTerminalGuard, read_timeout, terminal_size};
use sigo_protocol::terminals::v1::EnvironmentCatalog;
use sigo_records::records::{
    ClientInstanceId, ControlOwner, DownstreamRecord, InputReceiptResult, InputRejection,
    MAX_TERMINAL_INPUT_CHUNK_BYTES, MountMode, RecordDecoder, TERMINAL_RECORDS_VERSION, TakeResult,
    TerminalGrid, TerminalReference, TerminalResumeCursor, UpstreamRecord, encode_upstream,
};
use sigo_records::reference::{
    ReferenceResolution, ResourceKind, parse_reference, resolve_reference,
};
use sigo_service_client::cloud::{CloudEnvironmentState, CloudWakeOutcome};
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
use crate::terminal::{
    build_current_thread_runtime, fetch_local_catalog, read_reference_context, resolve_pane_or_fail,
};
use crate::workbench::project_workbench_catalog;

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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachDataRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    encoding: &'static str,
    data: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachStatusRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'a str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachDaemonNotice {
    kind: String,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    code: Option<String>,
}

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

struct RemoteAttachTarget {
    catalog: ComputerCatalog,
    entry: CatalogEntry,
}

enum AttachTarget {
    Local,
    Remote(Box<RemoteAttachTarget>),
}

enum PreparedAttach {
    Ready {
        target: AttachTarget,
        reference: TerminalReference,
    },
    Cancelled,
}

fn cloud_timeout_error() -> CliError {
    CliError::new(
        ErrorCode::CloudWakeFailed,
        "The selected Terminal did not become ready after the Cloud wake request.",
        "Check the Computer's connection and the Terminal reference with sigo terminal list, then retry attach.",
    )
}

fn cloud_quota_error() -> CliError {
    CliError::new(
        ErrorCode::CloudWakeFailed,
        "The account has used its daily Cloud runtime.",
        "Check your Cloud plan or retry attach after the daily allowance resets.",
    )
}

fn report_cloud_progress(output: &mut OutputWriter<'_>, state: &'static str, message: &str) {
    output.progress(message);
    if output.is_json() {
        output.record(&AttachStatusRecord {
            record_type: "terminal_attach_status",
            state,
            request_id: None,
            message: Some(message),
        });
    }
}

fn resolve_remote_pane_ref(
    resp: &EnvironmentCatalog,
    computer_name: &str,
    selector: Option<&str>,
    require_ready: bool,
) -> Option<TerminalReference> {
    let mut patched = resp.clone();
    if !computer_name.is_empty() {
        computer_name.clone_into(&mut patched.name);
    }
    let projected =
        project_workbench_catalog(&patched, Some(ResourceKind::Pane), read_reference_context());
    let ReferenceResolution::Resolved { location } = resolve_reference(
        &projected.catalog,
        ResourceKind::Pane,
        selector,
        Some(&projected.context),
    ) else {
        return None;
    };
    let target_id = location.target_id?;
    let address = location.terminal_address?;
    if require_ready {
        let ready = resp.targets.iter().any(|t| {
            t.id == target_id
                && t.status == "ready"
                && t.terminals.iter().any(|term| term.terminal_id == address)
        });
        if !ready {
            return None;
        }
    }
    Some(TerminalReference {
        environment_id: location.computer_id,
        core_id: target_id,
        address,
    })
}

fn encode_computer_part(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if matches!(byte, b'%' | b':' | b'/') {
            let _ = write!(out, "%{byte:02X}");
        } else {
            out.push(byte as char);
        }
    }
    out
}

async fn try_read_remote_attach_target(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    selector: Option<&str>,
    timeout: Duration,
    require_ready: bool,
) -> Result<TerminalReference, RemoteConnectError> {
    let resp = get_remote_workbench_catalog(state_dir, catalog, entry, timeout).await?;
    if resp.environment_id != entry.computer.id {
        return Err(RemoteConnectError::Unconfirmed(CliError::new(
            ErrorCode::Failed,
            "Unexpected Computer catalog reply.",
            "sigo terminal list",
        )));
    }
    match resolve_remote_pane_ref(&resp, &entry.computer.name, selector, require_ready) {
        Some(term_ref) => Ok(term_ref),
        None => {
            if require_ready {
                Err(RemoteConnectError::ComputerOffline(CliError::new(
                    ErrorCode::ComputerOffline,
                    "The selected core is unavailable.",
                    "sigo status",
                )))
            } else {
                Err(RemoteConnectError::Other(CliError::new(
                    ErrorCode::Failed,
                    "The selected Terminal is unavailable.",
                    "sigo terminal list",
                )))
            }
        }
    }
}

#[cfg(unix)]
#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
async fn prepare_attach_target(
    state_dir: &Path,
    reference: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<PreparedAttach, CliError> {
    use tokio::signal::unix::{SignalKind, signal};

    if let Some(sel) = reference
        && parse_reference(sel, ResourceKind::Pane).is_none()
    {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Invalid Terminal reference: {sel}. Use {}.",
                ResourceKind::Pane.usage()
            ),
            "sigo terminal attach --help",
        ));
    }

    let computer_part = reference
        .and_then(|sel| parse_reference(sel, ResourceKind::Pane))
        .and_then(|parts| parts.computer);

    // Determine whether the selector targets a remote Computer (matching workbench-catalog.ts).
    let local_id = read_environment_id_if_exists(state_dir);
    let remote_selection = if let Some(ref comp) = computer_part {
        let matches_local = local_id
            .as_deref()
            .is_some_and(|id| id == comp || id.to_lowercase().starts_with(&comp.to_lowercase()));
        if matches_local {
            None
        } else if let Ok(local_cat) = fetch_local_catalog(state_dir).await {
            let encoded = encode_computer_part(comp);
            if matches!(
                resolve_reference(
                    &local_cat.catalog,
                    ResourceKind::Computer,
                    Some(&encoded),
                    None
                ),
                ReferenceResolution::Resolved { .. }
            ) {
                None
            } else {
                let account_cat = load_computer_catalog(state_dir).await?;
                let selected =
                    select_computer(&account_cat, Some(&encoded), "sigo terminal attach")?.clone();
                if selected.computer.local {
                    None
                } else {
                    Some((account_cat, selected))
                }
            }
        } else {
            // Local daemon is offline! Still resolve account catalog so we know if this is a
            // remote Computer — if so, ensure_local_daemon_running will fail with exit 5 and
            // ZERO Cloud wake!
            let encoded = encode_computer_part(comp);
            if let Ok(account_cat) = load_computer_catalog(state_dir).await {
                let maybe_remote =
                    select_computer(&account_cat, Some(&encoded), "sigo terminal attach")
                        .ok()
                        .filter(|selected| !selected.computer.local)
                        .cloned();
                maybe_remote.map(|selected| (account_cat, selected))
            } else {
                None
            }
        }
    } else {
        None
    };

    let Some((catalog, entry)) = remote_selection else {
        let projected = fetch_local_catalog(state_dir).await?;
        let (row, _loc) =
            resolve_pane_or_fail(&projected, reference, "sigo terminal attach", false)?;
        return Ok(PreparedAttach::Ready {
            target: AttachTarget::Local,
            reference: TerminalReference {
                environment_id: row.computer_id.clone(),
                core_id: row.target_id.clone(),
                address: row.address.clone(),
            },
        });
    };

    // Remote Computer attach path with Cloud auto-wake (mirrors apps/cli/src/cloud-terminal-attach.ts).
    // 1. Originating local daemon MUST be running before any remote access or Cloud wake!
    if let Err(err) = ensure_local_daemon_running(state_dir).await {
        return Err(err.into_cli_error());
    }

    let mut sigint = signal(SignalKind::interrupt()).ok();
    let mut sigterm = signal(SignalKind::terminate()).ok();
    let mut sighup = signal(SignalKind::hangup()).ok();
    let mut sigquit = signal(SignalKind::quit()).ok();

    // 2. Initial read attempt if directory says Computer is online.
    let initial_err = if entry.computer.online {
        tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            res = try_read_remote_attach_target(
                state_dir,
                &catalog,
                &entry,
                reference,
                REMOTE_CATALOG_TIMEOUT,
                false,
            ) => match res {
                Ok(term_ref) => {
                    return Ok(PreparedAttach::Ready {
                        target: AttachTarget::Remote(Box::new(RemoteAttachTarget {
                            catalog,
                            entry,
                        })),
                        reference: term_ref,
                    });
                }
                Err(err) => err,
            }
        }
    } else {
        RemoteConnectError::ComputerOffline(CliError::new(
            ErrorCode::ComputerOffline,
            "The selected Computer is offline.",
            "sigo computer list",
        ))
    };

    if !initial_err.is_cloud_wake_eligible() {
        return Err(initial_err.into_cli_error());
    }

    // 3. Check Cloud environment status (zero-wake GET /v1/cloud/environments/:id).
    let deadline = Instant::now() + CLOUD_READINESS_WAIT;
    let probe_client = ServiceClient::with_timeout(catalog.service.clone(), CLOUD_PROBE_WAIT)
        .map_err(|_| {
            CliError::new(
                ErrorCode::CloudWakeFailed,
                "Could not check the selected Cloud Computer with the Service.",
                "Check your Service connection and account with sigo whoami, then retry attach.",
            )
        })?;

    let status_res = tokio::select! {
        biased;
        () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
            return Ok(PreparedAttach::Cancelled);
        }
        res = probe_client.fetch_cloud_environment_status(catalog.bearer.expose_secret(), &entry.computer.id) => res,
    };

    let mut status = match status_res {
        Ok(st) if st.environment_id == entry.computer.id => st,
        Err(ServiceError::NotFound) => return Err(initial_err.into_cli_error()),
        _ => {
            return Err(CliError::new(
                ErrorCode::CloudWakeFailed,
                "Could not check the selected Cloud Computer with the Service.",
                "Check your Service connection and account with sigo whoami, then retry attach.",
            ));
        }
    };

    let generation = require_generation(entry.generation.as_deref())?.to_owned();

    // 4. If directory showed offline, try one quick probe before spending Cloud runtime.
    if !entry.computer.online {
        let probe_res = tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            res = try_read_remote_attach_target(
                state_dir,
                &catalog,
                &entry,
                reference,
                CLOUD_PROBE_WAIT,
                true,
            ) => res,
        };
        match probe_res {
            Ok(term_ref) => {
                return Ok(PreparedAttach::Ready {
                    target: AttachTarget::Remote(Box::new(RemoteAttachTarget { catalog, entry })),
                    reference: term_ref,
                });
            }
            Err(err) if !err.is_cloud_wake_eligible() => return Err(err.into_cli_error()),
            Err(_) => {}
        }
    }

    // 5. Wake if Hibernated!
    if status.state == CloudEnvironmentState::Hibernated {
        report_cloud_progress(output, "waking", "Waking Cloud Computer...");
        let wake_client = ServiceClient::with_timeout(
            catalog.service.clone(),
            CLOUD_READINESS_WAIT,
        )
        .map_err(|_| {
            CliError::new(
                ErrorCode::CloudWakeFailed,
                "The Service could not wake the selected Cloud Computer.",
                "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
            )
        })?;
        let wake_res = tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            () = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => {
                return Err(cloud_timeout_error());
            }
            res = wake_client.wake_cloud_environment(
                catalog.bearer.expose_secret(),
                &entry.computer.id,
                Some("terminal_attach"),
                Some(&generation),
            ) => res,
        };
        match wake_res {
            Ok(CloudWakeOutcome::Awake(st)) if st.environment_id == entry.computer.id => {
                status = st;
            }
            Ok(CloudWakeOutcome::QuotaExhausted) => return Err(cloud_quota_error()),
            Err(err) => {
                return Err(CliError::from_domain(
                    service_failure(err),
                    FailureContext::CloudWake,
                ));
            }
            Ok(CloudWakeOutcome::Awake(_)) => {
                return Err(CliError::new(
                    ErrorCode::CloudWakeFailed,
                    "The Service could not wake the selected Cloud Computer.",
                    "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
                ));
            }
        }
    }

    // 6. Wait for the woken Cloud Computer and requested Terminal to become ready.
    report_cloud_progress(
        output,
        "waiting_for_terminal",
        "Waiting for the selected Terminal...",
    );

    loop {
        if Instant::now() >= deadline {
            return Err(cloud_timeout_error());
        }
        if status.quota_exhausted {
            return Err(cloud_quota_error());
        }
        if status.state == CloudEnvironmentState::Hibernated {
            return Err(CliError::new(
                ErrorCode::CloudWakeFailed,
                "The Service could not wake the selected Cloud Computer.",
                "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
            ));
        }

        if status.state == CloudEnvironmentState::Running {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let attempt_timeout = remaining.min(CLOUD_PROBE_WAIT);
            if !attempt_timeout.is_zero() {
                let attempt = tokio::select! {
                    biased;
                    () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                        return Ok(PreparedAttach::Cancelled);
                    }
                    res = try_read_remote_attach_target(
                        state_dir,
                        &catalog,
                        &entry,
                        reference,
                        attempt_timeout,
                        true,
                    ) => res,
                };
                match attempt {
                    Ok(term_ref) => {
                        return Ok(PreparedAttach::Ready {
                            target: AttachTarget::Remote(Box::new(RemoteAttachTarget {
                                catalog,
                                entry,
                            })),
                            reference: term_ref,
                        });
                    }
                    Err(
                        RemoteConnectError::Other(err)
                        | RemoteConnectError::PendingApproval { error: err, .. },
                    ) => return Err(err),
                    Err(_) => {}
                }
            }
        }

        let sleep_until = Instant::now() + CLOUD_RETRY_INTERVAL;
        let next_tick = sleep_until.min(deadline);
        tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            () = tokio::time::sleep_until(tokio::time::Instant::from_std(next_tick)) => {}
        }
        if Instant::now() >= deadline {
            return Err(cloud_timeout_error());
        }

        let refreshed = tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            () = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => {
                return Err(cloud_timeout_error());
            }
            res = probe_client.fetch_cloud_environment_status(catalog.bearer.expose_secret(), &entry.computer.id) => res,
        };
        match refreshed {
            Ok(st) if st.environment_id == entry.computer.id => status = st,
            _ => {
                return Err(CliError::new(
                    ErrorCode::CloudWakeFailed,
                    "The Service could not wake the selected Cloud Computer.",
                    "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
                ));
            }
        }
    }
}

/// Runs `sigo terminal attach [reference] [--json]`.
pub fn run_attach(reference: Option<&str>, output: &mut OutputWriter<'_>) -> ExitCode {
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
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    #[cfg(unix)]
    {
        let (target, target_ref) =
            match rt.block_on(prepare_attach_target(&state_dir, reference, output)) {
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

        let exit_code = rt.block_on(run_attach_loop(
            &state_dir, target, target_ref, grid, output,
        ));
        // Explicitly drop raw mode guard before returning so `termios` is always restored cleanly.
        drop(raw_guard);
        exit_code
    }

    #[cfg(not(unix))]
    {
        let _ = (state_dir, reference, rt);
        output.failure(&CliError::new(
            ErrorCode::Failed,
            "Interactive terminal attach is only supported on Unix systems.",
            "sigo terminal view",
        ))
    }
}

#[cfg(unix)]
struct StdinReaderHandle {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[cfg(unix)]
impl StdinReaderHandle {
    fn spawn() -> (Self, mpsc::UnboundedReceiver<Vec<u8>>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        #[expect(
            clippy::disallowed_methods,
            reason = "blocking stdin reads need an OS thread; StdinReaderHandle stops and joins it on drop"
        )]
        let thread = std::thread::Builder::new()
            .name("sigo-attach-stdin".to_owned())
            .stack_size(128 * 1024)
            .spawn(move || {
                let mut buf = [0u8; 4096];
                while !stop_flag.load(Ordering::Relaxed) {
                    match read_timeout(std::io::stdin(), &mut buf, STDIN_POLL_INTERVAL) {
                        Ok(None) => {}
                        Ok(Some(0)) | Err(_) => break,
                        Ok(Some(len)) => {
                            let Some(read) = buf.get(..len) else {
                                break;
                            };
                            if tx.send(read.to_vec()).is_err() {
                                break;
                            }
                        }
                    }
                }
            })
            .ok();
        (Self { stop, thread }, rx)
    }

    fn stop_and_join(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(unix)]
impl Drop for StdinReaderHandle {
    fn drop(&mut self) {
        self.stop_and_join();
    }
}

/// Whether the terminal has been mounted, and whether that happened on the current attempt.
#[cfg(unix)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MountHistory {
    Never,
    /// Mounted on an earlier connection attempt, not on the current one.
    Earlier,
    /// Mounted on the current connection attempt.
    ThisAttempt,
}

#[cfg(unix)]
struct AttachState {
    cursor: Option<TerminalResumeCursor>,
    mounts: MountHistory,
    ready: bool,
    /// This attach, the same on every connection it opens (ADR-0095).
    client: ClientInstanceId,
    resume_control: bool,
    epoch: Option<u32>,
    sent_size: Option<TerminalGrid>,
    /// Resizes sent since the last take.
    resize_seq: u32,
    seq: u32,
    in_flight_seq: Option<u32>,
    take_id: u32,
    pending_take: Option<(u32, bool)>,
    queue: VecDeque<Vec<u8>>,
    queued_bytes: usize,
    queue_expires: Option<Instant>,
    /// The grid measured last. A mount and a take state it (ADR-0095).
    grid: TerminalGrid,
    measure: fn() -> Option<TerminalGrid>,
}

#[cfg(unix)]
impl AttachState {
    fn new(grid: TerminalGrid, measure: fn() -> Option<TerminalGrid>) -> Self {
        Self {
            cursor: None,
            mounts: MountHistory::Never,
            ready: false,
            client: ClientInstanceId(uuid::Uuid::new_v4().into_bytes()),
            resume_control: false,
            epoch: None,
            sent_size: None,
            resize_seq: 0,
            seq: 0,
            in_flight_seq: None,
            take_id: 0,
            pending_take: None,
            queue: VecDeque::new(),
            queued_bytes: 0,
            queue_expires: None,
            grid,
            measure,
        }
    }

    /// Measures again. A terminal that stopped reporting its size keeps the last one.
    fn current_grid(&mut self) -> TerminalGrid {
        self.grid = (self.measure)().unwrap_or(self.grid);
        self.grid
    }

    fn report(output: &mut OutputWriter<'_>, state: &'static str, message: Option<&str>) {
        Self::report_with_request(output, state, None, message);
    }

    fn report_with_request(
        output: &mut OutputWriter<'_>,
        state: &'static str,
        request_id: Option<&str>,
        message: Option<&str>,
    ) {
        if output.is_json() {
            output.record(&AttachStatusRecord {
                record_type: "terminal_attach_status",
                state,
                request_id,
                message,
            });
        } else if let Some(msg) = message {
            output.progress(msg);
        }
    }

    fn drop_queue(&mut self, output: &mut OutputWriter<'_>, message: Option<&str>) {
        let had = self.queued_bytes > 0 || self.in_flight_seq.is_some();
        self.queue.clear();
        self.queued_bytes = 0;
        self.queue_expires = None;
        self.in_flight_seq = None;
        if had && let Some(msg) = message {
            Self::report(output, "notice", Some(msg));
        }
    }

    fn enqueue_input(&mut self, data: Vec<u8>, output: &mut OutputWriter<'_>) {
        if data.is_empty() {
            return;
        }
        if let Some(exp) = self.queue_expires
            && Instant::now() > exp
        {
            self.drop_queue(output, Some("Queued Terminal input expired."));
        }
        if self.queued_bytes.saturating_add(data.len()) > MAX_QUEUED_INPUT_BYTES {
            Self::report(
                output,
                "notice",
                Some("Terminal input queue is full. New input was dropped."),
            );
            return;
        }
        if self.queued_bytes == 0 {
            self.queue_expires = Some(Instant::now() + INPUT_QUEUE_LIFETIME);
        }
        self.queued_bytes += data.len();
        self.queue.push_back(data);
    }

    fn on_disconnect(&mut self, output: &mut OutputWriter<'_>) {
        let had_control = self.epoch.is_some() || self.pending_take.is_some();
        let had_in_flight = self.in_flight_seq.is_some();
        self.ready = false;
        self.epoch = None;
        self.pending_take = None;
        self.sent_size = None;
        if had_in_flight {
            // CRITICAL: Never replay unacknowledged input!
            self.drop_queue(
                output,
                Some("Terminal input was not confirmed. It will not be sent again."),
            );
        }
        // Preserve `resume_control` across multiple failed reconnect attempts until a new
        // connection receives `Control` and either resumes or yields control.
        self.resume_control |= had_control;
    }

    fn next_upstream_to_send(&mut self, output: &mut OutputWriter<'_>) -> Option<UpstreamRecord> {
        if !self.ready || self.pending_take.is_some() || self.in_flight_seq.is_some() {
            return None;
        }
        if self.queued_bytes == 0 {
            return None;
        }
        if let Some(exp) = self.queue_expires
            && Instant::now() > exp
        {
            self.drop_queue(output, Some("Queued Terminal input expired."));
            return None;
        }
        let Some(epoch) = self.epoch else {
            return Some(self.build_take(false));
        };
        let mut front = self.queue.pop_front()?;
        let data = if front.len() > MAX_TERMINAL_INPUT_CHUNK_BYTES {
            let rest = front.split_off(MAX_TERMINAL_INPUT_CHUNK_BYTES);
            self.queue.push_front(rest);
            front
        } else {
            front
        };
        self.queued_bytes = self.queued_bytes.saturating_sub(data.len());
        if self.queued_bytes == 0 {
            self.queue_expires = None;
        }
        self.seq = self.seq.saturating_add(1).max(1);
        self.in_flight_seq = Some(self.seq);
        Some(UpstreamRecord::Input {
            mount_id: MOUNT_ID,
            epoch,
            seq: self.seq,
            data,
            trace: false,
        })
    }

    fn build_take(&mut self, resume: bool) -> UpstreamRecord {
        self.take_id = self.take_id.saturating_add(1).max(1);
        self.pending_take = Some((self.take_id, resume));
        let grid = self.current_grid();
        self.sent_size = Some(grid);
        self.resize_seq = 0;
        UpstreamRecord::Take {
            mount_id: MOUNT_ID,
            take_id: self.take_id,
            cols: grid.cols,
            rows: grid.rows,
            resume,
        }
    }

    fn build_resize_if_changed(&mut self) -> Option<UpstreamRecord> {
        let epoch = self.epoch?;
        let grid = self.current_grid();
        if self.sent_size == Some(grid) {
            return None;
        }
        self.sent_size = Some(grid);
        self.resize_seq = self.resize_seq.saturating_add(1);
        Some(UpstreamRecord::Resize {
            mount_id: MOUNT_ID,
            epoch,
            seq: self.resize_seq,
            cols: grid.cols,
            rows: grid.rows,
        })
    }
}

#[cfg(unix)]
enum AttemptOutcome {
    CleanExit,
    Disconnected,
    Fatal(CliError),
}

/// The update failure for a Computer service whose terminal records revision is not this CLI's.
/// `computer_id` names the selected Computer, or is `None` for this one.
fn records_revision_failure(version: u16, computer_id: Option<&str>) -> Option<CliError> {
    let cli_outdated = match version.cmp(&TERMINAL_RECORDS_VERSION) {
        std::cmp::Ordering::Equal => return None,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Greater => true,
    };
    let daemon_version = None;
    Some(match computer_id {
        Some(computer_id) => CliError::from_domain(
            reported_failure(if cli_outdated {
                "update_client"
            } else {
                "update_daemon"
            }),
            FailureContext::RemoteComputer { computer_id },
        ),
        None => CliError::from_domain(
            local_client_failure(if cli_outdated {
                LocalClientError::UpdateClient { daemon_version }
            } else {
                LocalClientError::UpdateDaemon { daemon_version }
            }),
            FailureContext::LocalDaemon,
        ),
    })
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

    let (mut stdin_handle, mut stdin_rx) = StdinReaderHandle::spawn();
    let mut state = AttachState::new(grid, measure_grid);

    let mut attempts: usize = 0;
    let mut reconnect_deadline: Option<Instant> = None;

    let exit_code = loop {
        if state.mounts == MountHistory::ThisAttempt {
            state.mounts = MountHistory::Earlier;
        }
        let outcome = run_single_connection(
            state_dir,
            &mut target,
            &reference,
            &mut state,
            output,
            &mut stdin_rx,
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
                            maybe_bytes = stdin_rx.recv() => {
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
    };

    stdin_handle.stop_and_join();
    exit_code
}

#[cfg(unix)]
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
async fn run_single_connection(
    state_dir: &Path,
    target: &mut AttachTarget,
    reference: &TerminalReference,
    state: &mut AttachState,
    output: &mut OutputWriter<'_>,
    stdin_rx: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    sigint: &mut Option<tokio::signal::unix::Signal>,
    sigterm: &mut Option<tokio::signal::unix::Signal>,
    sighup: &mut Option<tokio::signal::unix::Signal>,
    sigquit: &mut Option<tokio::signal::unix::Signal>,
    sigwinch: &mut Option<tokio::signal::unix::Signal>,
) -> AttemptOutcome {
    let computer_id = match &*target {
        AttachTarget::Local => None,
        AttachTarget::Remote(remote) => Some(remote.entry.computer.id.clone()),
    };
    let (client, raw_stream, writable) = match target {
        AttachTarget::Local => {
            let Ok(c) = LocalDaemonClient::connect(state_dir, CONNECT_TIMEOUT).await else {
                return AttemptOutcome::Disconnected;
            };
            let Ok(raw_stream) = c.open_terminal_records_stream() else {
                c.close();
                return AttemptOutcome::Disconnected;
            };
            (c, raw_stream, true)
        }
        AttachTarget::Remote(remote) => {
            match open_remote_terminal_attach(
                state_dir,
                &remote.catalog,
                &remote.entry,
                reference,
                REMOTE_CATALOG_TIMEOUT,
            )
            .await
            {
                Ok(attached) => (attached.client, attached.stream, attached.writable),
                Err(
                    RemoteConnectError::Other(err)
                    | RemoteConnectError::PendingApproval { error: err, .. },
                ) => return AttemptOutcome::Fatal(err),
                Err(_) => return AttemptOutcome::Disconnected,
            }
        }
    };
    let stream = Arc::new(raw_stream);
    // Dedicated reader task keeps `MuxStream::recv()` out of `tokio::select!` (it is not cancel-safe).
    let (stream_rx_tx, mut stream_rx) = mpsc::unbounded_channel::<Result<Vec<u8>, ()>>();
    let reader_stream = Arc::clone(&stream);
    let reader_tracker = tokio_util::task::TaskTracker::new();
    let reader_task = reader_tracker.spawn(async move {
        loop {
            match reader_stream.recv().await {
                Ok(Some(bytes)) => {
                    if stream_rx_tx.send(Ok(bytes)).is_err() {
                        break;
                    }
                }
                Ok(None) => break,
                Err(_) => {
                    let _ = stream_rx_tx.send(Err(()));
                    break;
                }
            }
        }
    });

    let mut decoder = RecordDecoder::downstream();
    let mut saw_hello = false;
    let mut mounted_this_conn = false;
    let mut pending_resize_at: Option<Instant> = None;

    let outcome = loop {
        let resize_fut = async {
            if let Some(at) = pending_resize_at {
                tokio::time::sleep_until(tokio::time::Instant::from_std(at)).await;
            } else {
                std::future::pending::<()>().await;
            }
        };

        tokio::select! {
            biased;
            () = recv_stop_signal(sigint, sigterm, sighup, sigquit) => {
                if mounted_this_conn
                    && let Ok(bytes) = encode_upstream(&UpstreamRecord::Unmount { mount_id: MOUNT_ID })
                {
                    let _ = stream.send(bytes).await;
                }
                break AttemptOutcome::CleanExit;
            }
            maybe_bytes = stdin_rx.recv() => {
                match maybe_bytes {
                    Some(bytes) => {
                        state.enqueue_input(bytes, output);
                        let mut write_denied = false;
                        while let Some(up) = state.next_upstream_to_send(output) {
                            if !writable && matches!(up, UpstreamRecord::Take { .. }) {
                                write_denied = true;
                                break;
                            }
                            if let Ok(encoded) = encode_upstream(&up)
                                && stream.send(encoded).await.is_err()
                            {
                                break;
                            }
                        }
                        if write_denied {
                            break AttemptOutcome::Fatal(CliError::new(
                                ErrorCode::RemoteWriteDisabled,
                                "Cross-Computer writes are disabled by a Computer service.",
                                "Run sigo update on the selected Computer.",
                            ));
                        }
                    }
                    None => break AttemptOutcome::CleanExit,
                }
            }
            () = recv_opt(sigwinch) => {
                if state.epoch.is_some() {
                    pending_resize_at = Some(Instant::now() + RESIZE_DEBOUNCE);
                }
            }
            () = resize_fut => {
                pending_resize_at = None;
                if let Some(up) = state.build_resize_if_changed()
                    && let Ok(encoded) = encode_upstream(&up)
                    && stream.send(encoded).await.is_err()
                {
                    break AttemptOutcome::Disconnected;
                }
            }
            recv_res = stream_rx.recv() => {
                let Some(Ok(raw)) = recv_res else { break AttemptOutcome::Disconnected };
                if let Some(notice_json) = raw.strip_prefix(ATTACH_NOTICE_SENTINEL.as_slice())
                    && !notice_json.is_empty()
                {
                    let Ok(notice) = serde_json::from_slice::<AttachDaemonNotice>(notice_json) else {
                        break AttemptOutcome::Fatal(CliError::new(
                            ErrorCode::Failed,
                            "The Computer sent an invalid control notice.",
                            "sigo status",
                        ));
                    };
                    match notice.kind.as_str() {
                        "approval_required" => {
                            let req_id = notice.request_id.as_deref();
                            state.queue_expires = Some(Instant::now() + Duration::from_secs(125));
                            AttachState::report_with_request(
                                output,
                                "approval_required",
                                req_id,
                                Some("Waiting for approval in Inbox."),
                            );
                        }
                        "approval_rejected" => {
                            state.pending_take = None;
                            state.drop_queue(
                                output,
                                Some("Control request was declined or expired."),
                            );
                        }
                        "error" => {
                            let code = notice.code.as_deref().unwrap_or("");
                            let mut failure = reported_failure(code);
                            if let Some(id) = notice.request_id {
                                failure = failure.with_detail(DETAIL_REQUEST_ID, id);
                            }
                            let err =
                                CliError::from_domain(failure, FailureContext::TerminalControl);
                            break AttemptOutcome::Fatal(err);
                        }
                        _ => {}
                    }
                    continue;
                }
                let Ok(records) = decoder.push(&raw) else {
                        break AttemptOutcome::Fatal(CliError::new(
                            ErrorCode::Failed,
                            "The Computer sent invalid Terminal records.",
                            "sigo status",
                        ));
                    };
                let mut fatal_or_end: Option<AttemptOutcome> = None;
                for rec in records {
                    match rec {
                        DownstreamRecord::Hello { version, .. } => {
                            if let Some(err) = records_revision_failure(version, computer_id.as_deref()) {
                                fatal_or_end = Some(AttemptOutcome::Fatal(err));
                                break;
                            }
                            if saw_hello {
                                fatal_or_end = Some(AttemptOutcome::Fatal(CliError::new(
                                    ErrorCode::Failed,
                                    "The Computer sent invalid Terminal records.",
                                    "sigo status",
                                )));
                                break;
                            }
                            saw_hello = true;
                            let mount = UpstreamRecord::Mount {
                                mount_id: MOUNT_ID,
                                client: state.client,
                                visible: true,
                                screen_only: false,
                                reference: reference.clone(),
                                grid: state.current_grid(),
                                mode: MountMode::Resume(state.cursor.clone()),
                            };
                            if let Ok(encoded) = encode_upstream(&mount)
                                && stream.send(encoded).await.is_err()
                            {
                                fatal_or_end = Some(AttemptOutcome::Disconnected);
                                break;
                            }
                        }
                        DownstreamRecord::Mounted { mount_id } if mount_id == MOUNT_ID => {
                            mounted_this_conn = true;
                            state.mounts = MountHistory::ThisAttempt;
                        }
                        DownstreamRecord::ResumeStarted {
                            mount_id,
                            cursor,
                            snapshot,
                        } if mount_id == MOUNT_ID => {
                            let had_cursor = state.cursor.is_some();
                            if had_cursor && snapshot {
                                state.drop_queue(output, None);
                                AttachState::report(
                                    output,
                                    "notice",
                                    Some("Terminal history was refreshed."),
                                );
                            }
                            state.cursor = Some(cursor);
                            state.ready = true;
                            AttachState::report(output, "observing", None);
                            // Flush any queued input immediately if already ready.
                            while let Some(up) = state.next_upstream_to_send(output) {
                                if !writable && matches!(up, UpstreamRecord::Take { .. }) {
                                    fatal_or_end = Some(AttemptOutcome::Fatal(CliError::new(
                                        ErrorCode::RemoteWriteDisabled,
                                        "Cross-Computer writes are disabled by a Computer service.",
                                        "Run sigo update on the selected Computer.",
                                    )));
                                    break;
                                }
                                if let Ok(encoded) = encode_upstream(&up)
                                    && stream.send(encoded).await.is_err()
                                {
                                    fatal_or_end = Some(AttemptOutcome::Disconnected);
                                    break;
                                }
                            }
                            if fatal_or_end.is_some() {
                                break;
                            }
                        }
                        DownstreamRecord::Output { mount_id, data } if mount_id == MOUNT_ID => {
                            let write_ok = if output.is_json() {
                                let encoded = BASE64_STD.encode(&data);
                                output.record(&AttachDataRecord {
                                    record_type: "terminal_attach_data",
                                    encoding: "base64",
                                    data: &encoded,
                                });
                                true
                            } else {
                                output.write_raw_stdout(&data).is_ok()
                            };
                            if !write_ok {
                                fatal_or_end = Some(AttemptOutcome::CleanExit);
                                break;
                            }
                            // Advance cursor offset strictly AFTER bytes are written out!
                            if let Some(cur) = state.cursor.as_mut() {
                                cur.offset = cur.offset.saturating_add(data.len() as u64);
                            }
                        }
                        DownstreamRecord::Control {
                            mount_id,
                            epoch,
                            take_id,
                            take,
                            grid,
                            owner,
                            ..
                        } if mount_id == MOUNT_ID => {
                            // The Host daemon states where the PTY is; a holder's resize follows below.
                            if let Some(grid) = grid {
                                state.sent_size = Some(grid);
                            }
                            if let Some((expected_id, _was_resume)) = state.pending_take
                                && take_id == expected_id
                            {
                                state.pending_take = None;
                                match take {
                                    TakeResult::Taken if matches!(owner, ControlOwner::SelfOwned) => {
                                        state.epoch = Some(epoch);
                                        state.resume_control = false;
                                        AttachState::report(output, "controlling", None);
                                    }
                                    TakeResult::Conflict => {
                                        state.epoch = None;
                                        state.resume_control = false;
                                        state.drop_queue(
                                            output,
                                            Some("Another viewer took control. Queued input was dropped."),
                                        );
                                    }
                                    _ => {
                                        state.epoch = None;
                                        state.resume_control = false;
                                        state.drop_queue(
                                            output,
                                            Some("Could not take control of the Terminal."),
                                        );
                                    }
                                }
                            } else if matches!(owner, ControlOwner::Other { .. }) {
                                let was_controlling = state.epoch.take().is_some();
                                state.resume_control = false;
                                if was_controlling {
                                    AttachState::report(output, "observing", None);
                                }
                                state.drop_queue(
                                    output,
                                    Some("Another viewer took control. Queued input was dropped."),
                                );
                            } else if matches!(owner, ControlOwner::None) {
                                if state.epoch.take().is_some() {
                                    AttachState::report(output, "observing", None);
                                }
                                // If we held control before disconnect and no other viewer took it,
                                // issue a guarded `take(resume=true)` (`0x0f`).
                                if state.resume_control && state.pending_take.is_none() {
                                    state.resume_control = false;
                                    let take_rec = state.build_take(true);
                                    if let Ok(encoded) = encode_upstream(&take_rec) {
                                        let _ = stream.send(encoded).await;
                                    }
                                }
                            }

                            if grid.is_some()
                                && let Some(resize) = state.build_resize_if_changed()
                                && let Ok(encoded) = encode_upstream(&resize)
                            {
                                let _ = stream.send(encoded).await;
                            }

                            while let Some(up) = state.next_upstream_to_send(output) {
                                if let Ok(encoded) = encode_upstream(&up)
                                    && stream.send(encoded).await.is_err()
                                {
                                    fatal_or_end = Some(AttemptOutcome::Disconnected);
                                    break;
                                }
                            }
                        }
                        DownstreamRecord::InputReceipt {
                            mount_id,
                            seq,
                            result,
                        } if mount_id == MOUNT_ID => {
                            if state.in_flight_seq == Some(seq) {
                                state.in_flight_seq = None;
                            }
                            match result {
                                InputReceiptResult::Accepted { .. } => {}
                                InputReceiptResult::Rejected {
                                    reason: InputRejection::OutcomeUnknown,
                                } => {
                                    state.drop_queue(
                                        output,
                                        Some(
                                            "Terminal input was not confirmed. It will not be sent again.",
                                        ),
                                    );
                                }
                                InputReceiptResult::Rejected {
                                    reason: InputRejection::StaleEpoch | InputRejection::NotHeld,
                                } => {
                                    state.epoch = None;
                                    state.drop_queue(
                                        output,
                                        Some("Terminal input control changed. Queued input was dropped."),
                                    );
                                }
                                InputReceiptResult::Rejected { .. } => {
                                    state.drop_queue(
                                        output,
                                        Some("Terminal input could not be delivered."),
                                    );
                                }
                            }
                            while let Some(up) = state.next_upstream_to_send(output) {
                                if let Ok(encoded) = encode_upstream(&up)
                                    && stream.send(encoded).await.is_err()
                                {
                                    fatal_or_end = Some(AttemptOutcome::Disconnected);
                                    break;
                                }
                            }
                        }
                        DownstreamRecord::Unmounted { mount_id, reason }
                            if mount_id == MOUNT_ID =>
                        {
                            use sigo_records::records::UnmountReason;
                            match reason {
                                UnmountReason::Unmounted | UnmountReason::TerminalEnded => {
                                    fatal_or_end = Some(AttemptOutcome::CleanExit);
                                }
                                UnmountReason::CoreUnavailable => {
                                    fatal_or_end = Some(AttemptOutcome::Disconnected);
                                }
                                _ => {
                                    fatal_or_end = Some(AttemptOutcome::Fatal(CliError::new(
                                        ErrorCode::Failed,
                                        "The selected Terminal is unavailable.",
                                        "sigo terminal list",
                                    )));
                                }
                            }
                            break;
                        }
                        DownstreamRecord::End { .. } => {
                            fatal_or_end = Some(AttemptOutcome::Disconnected);
                            break;
                        }
                        _ => {}
                    }
                }
                if let Some(end) = fatal_or_end {
                    break end;
                }
            }
        }
    };

    stream.close();
    reader_task.abort();
    client.close();
    outcome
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
        for computer_id in [None, Some("studio")] {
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
