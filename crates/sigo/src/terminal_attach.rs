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
use std::io::IsTerminal;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use serde::Serialize;
use sigo_daemon::client::LocalDaemonClient;
use sigo_records::records::{
    ControlOwner, DownstreamRecord, InputReceiptResult, InputRejection,
    MAX_TERMINAL_INPUT_CHUNK_BYTES, MountMode, RecordDecoder,
    TERMINAL_RECORDS_INITIAL_GRID_VERSION, TakeResult, TerminalGrid, TerminalReference,
    TerminalResumeCursor, UpstreamRecord, encode_upstream,
};
use tokio::sync::mpsc;

use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::terminal::{build_current_thread_runtime, fetch_local_catalog, resolve_pane_or_fail};

const MOUNT_ID: u32 = 1;
const MAX_QUEUED_INPUT_BYTES: usize = 16 * 1024;
const INPUT_QUEUE_LIFETIME: Duration = Duration::from_secs(10);
const RECONNECT_WINDOW: Duration = Duration::from_secs(30);
const RECONNECT_DELAYS_MS: &[u64] = &[0, 100, 250, 500, 1_000, 2_000];
const RESIZE_DEBOUNCE: Duration = Duration::from_millis(25);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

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
    message: Option<&'a str>,
}

/// RAII guard that switches stdin into raw mode and unconditionally restores the original
/// `termios` state on drop (ensuring `cli-attach-pty.py` never observes residual raw mode).
#[cfg(unix)]
struct RawModeGuard {
    fd: libc::c_int,
    saved: libc::termios,
}

#[cfg(unix)]
impl RawModeGuard {
    fn enter(fd: libc::c_int) -> std::io::Result<Self> {
        // SAFETY: `termios` is a plain C struct safe to zero-initialize.
        let mut saved = unsafe { std::mem::zeroed::<libc::termios>() };
        // SAFETY: `tcgetattr` writes into our stack-allocated `saved` for a valid TTY fd.
        if unsafe { libc::tcgetattr(fd, &mut saved) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        let mut raw = saved;
        // SAFETY: `cfmakeraw` mutates our local copy; `tcsetattr` applies it atomically.
        unsafe {
            libc::cfmakeraw(&mut raw);
            if libc::tcsetattr(fd, libc::TCSANOW, &raw) != 0 {
                return Err(std::io::Error::last_os_error());
            }
        }
        Ok(Self { fd, saved })
    }
}

#[cfg(unix)]
impl Drop for RawModeGuard {
    fn drop(&mut self) {
        // SAFETY: Restores the exact `termios` captured on `enter()`. Using `TCSAFLUSH` (rather
        // than `TCSANOW`) clears macOS `PENDIN` so `termios.tcgetattr` matches bit-for-bit.
        unsafe {
            let _ = libc::tcsetattr(self.fd, libc::TCSAFLUSH, &self.saved);
        }
    }
}

#[cfg(unix)]
fn read_tty_grid(fd: libc::c_int) -> TerminalGrid {
    // SAFETY: `winsize` is a plain C struct safe to zero-initialize.
    let mut ws = unsafe { std::mem::zeroed::<libc::winsize>() };
    // SAFETY: `ioctl(TIOCGWINSZ)` writes into our stack-allocated `winsize`.
    let ok = unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut ws) } == 0;
    if ok && ws.ws_col > 0 && ws.ws_row > 0 {
        TerminalGrid {
            cols: ws.ws_col,
            rows: ws.ws_row,
        }
    } else {
        TerminalGrid { cols: 80, rows: 24 }
    }
}

#[cfg(unix)]
fn geometry_fd() -> libc::c_int {
    if std::io::stdout().is_terminal() {
        libc::STDOUT_FILENO
    } else if std::io::stderr().is_terminal() {
        libc::STDERR_FILENO
    } else {
        libc::STDIN_FILENO
    }
}

/// Runs `sigo terminal attach [reference] [--json]`.
pub fn run_attach(reference: Option<String>, output: &mut OutputWriter<'_>) -> ExitCode {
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

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    // Resolve selector to concrete local TerminalReference before entering raw mode.
    let target_ref = match rt.block_on(async {
        let projected = fetch_local_catalog(&state_dir).await?;
        let (row, _loc) = resolve_pane_or_fail(
            &projected,
            reference.as_deref(),
            "sigo terminal attach",
            false,
        )?;
        Ok::<TerminalReference, CliError>(TerminalReference {
            environment_id: row.computer_id.clone(),
            core_id: row.target_id.clone(),
            address: row.address.clone(),
        })
    }) {
        Ok(r) => r,
        Err(err) => return output.failure(&err),
    };

    #[cfg(unix)]
    {
        let raw_guard = match RawModeGuard::enter(libc::STDIN_FILENO) {
            Ok(g) => g,
            Err(err) => {
                return output.failure(&CliError::new(
                    ErrorCode::Failed,
                    format!("Could not enter raw terminal mode: {err}"),
                    "sigo terminal view",
                ));
            }
        };

        let exit_code = rt.block_on(run_attach_loop(&state_dir, target_ref, output));
        // Explicitly drop raw mode guard before returning so `termios` is always restored cleanly.
        drop(raw_guard);
        exit_code
    }

    #[cfg(not(unix))]
    {
        let _ = (state_dir, target_ref);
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
        let thread = std::thread::Builder::new()
            .name("sigo-attach-stdin".to_owned())
            .stack_size(128 * 1024)
            .spawn(move || {
                let mut buf = [0u8; 4096];
                while !stop_flag.load(Ordering::Relaxed) {
                    let mut pfd = libc::pollfd {
                        fd: libc::STDIN_FILENO,
                        events: libc::POLLIN,
                        revents: 0,
                    };
                    // SAFETY: `poll` on a single stack-allocated `pollfd` with short timeout.
                    let rc = unsafe { libc::poll(&mut pfd, 1, 25) };
                    if rc < 0 {
                        let err = std::io::Error::last_os_error();
                        if err.kind() == std::io::ErrorKind::Interrupted {
                            continue;
                        }
                        break;
                    }
                    if rc == 0 {
                        continue;
                    }
                    if (pfd.revents & (libc::POLLERR | libc::POLLNVAL)) != 0 {
                        break;
                    }
                    if (pfd.revents & (libc::POLLIN | libc::POLLHUP)) != 0 {
                        // SAFETY: `read` into our stack buffer from fd 0.
                        let n = unsafe {
                            libc::read(libc::STDIN_FILENO, buf.as_mut_ptr().cast(), buf.len())
                        };
                        if n < 0 {
                            let err = std::io::Error::last_os_error();
                            if err.kind() == std::io::ErrorKind::Interrupted {
                                continue;
                            }
                            break;
                        }
                        if n == 0 {
                            break;
                        }
                        if tx.send(buf[..n as usize].to_vec()).is_err() {
                            break;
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

#[cfg(unix)]
struct AttachState {
    cursor: Option<TerminalResumeCursor>,
    mounted_ever: bool,
    reconnected_this_attempt: bool,
    ready: bool,
    resume_control: bool,
    epoch: Option<u32>,
    sent_size: Option<TerminalGrid>,
    seq: u32,
    in_flight_seq: Option<u32>,
    take_id: u32,
    pending_take: Option<(u32, bool)>,
    queue: VecDeque<Vec<u8>>,
    queued_bytes: usize,
    queue_expires: Option<Instant>,
    geom_fd: libc::c_int,
}

#[cfg(unix)]
impl AttachState {
    fn new(geom_fd: libc::c_int) -> Self {
        Self {
            cursor: None,
            mounted_ever: false,
            reconnected_this_attempt: false,
            ready: false,
            resume_control: false,
            epoch: None,
            sent_size: None,
            seq: 0,
            in_flight_seq: None,
            take_id: 0,
            pending_take: None,
            queue: VecDeque::new(),
            queued_bytes: 0,
            queue_expires: None,
            geom_fd,
        }
    }

    fn report(output: &mut OutputWriter<'_>, state: &'static str, message: Option<&str>) {
        if output.is_json() {
            output.record(&AttachStatusRecord {
                record_type: "terminal_attach_status",
                state,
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
        let grid = read_tty_grid(self.geom_fd);
        self.sent_size = Some(grid);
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
        let grid = read_tty_grid(self.geom_fd);
        if self.sent_size == Some(grid) {
            return None;
        }
        self.sent_size = Some(grid);
        Some(UpstreamRecord::Resize {
            mount_id: MOUNT_ID,
            epoch,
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

#[cfg(unix)]
async fn run_attach_loop(
    state_dir: &Path,
    reference: TerminalReference,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    use tokio::signal::unix::{SignalKind, signal};

    let mut sigint = signal(SignalKind::interrupt()).ok();
    let mut sigterm = signal(SignalKind::terminate()).ok();
    let mut sighup = signal(SignalKind::hangup()).ok();
    let mut sigquit = signal(SignalKind::quit()).ok();
    let mut sigwinch = signal(SignalKind::window_change()).ok();

    let (mut stdin_handle, mut stdin_rx) = StdinReaderHandle::spawn();
    let mut state = AttachState::new(geometry_fd());

    let mut attempts: usize = 0;
    let mut reconnect_deadline: Option<Instant> = None;

    let exit_code = loop {
        state.reconnected_this_attempt = false;
        let outcome = run_single_connection(
            state_dir,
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
                if state.reconnected_this_attempt
                    || (state.mounted_ever && reconnect_deadline.is_none())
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
                            _ = &mut sleep => break,
                            maybe_bytes = stdin_rx.recv() => {
                                match maybe_bytes {
                                    Some(bytes) => state.enqueue_input(bytes, output),
                                    None => {
                                        cancelled = true;
                                        break;
                                    }
                                }
                            }
                            _ = recv_opt(&mut sigwinch) => {
                                // Observing/disconnected: never send resize; new grid will be read on take.
                            }
                            _ = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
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
#[allow(clippy::too_many_arguments)]
async fn run_single_connection(
    state_dir: &Path,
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
    let Ok(client) = LocalDaemonClient::connect(state_dir, CONNECT_TIMEOUT).await else {
        return AttemptOutcome::Disconnected;
    };
    let Ok(raw_stream) = client.open_terminal_records_stream() else {
        client.close();
        return AttemptOutcome::Disconnected;
    };
    let stream = Arc::new(raw_stream);
    // Dedicated reader task keeps `MuxStream::recv()` out of `tokio::select!` (it is not cancel-safe).
    let (stream_rx_tx, mut stream_rx) = mpsc::unbounded_channel::<Result<Vec<u8>, ()>>();
    let reader_stream = Arc::clone(&stream);
    let reader_task = tokio::spawn(async move {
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
            _ = recv_stop_signal(sigint, sigterm, sighup, sigquit) => {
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
                        while let Some(up) = state.next_upstream_to_send(output) {
                            if let Ok(encoded) = encode_upstream(&up)
                                && stream.send(encoded).await.is_err()
                            {
                                break;
                            }
                        }
                    }
                    None => break AttemptOutcome::CleanExit,
                }
            }
            _ = recv_opt(sigwinch) => {
                if state.epoch.is_some() {
                    pending_resize_at = Some(Instant::now() + RESIZE_DEBOUNCE);
                }
            }
            _ = resize_fut => {
                pending_resize_at = None;
                if let Some(up) = state.build_resize_if_changed()
                    && let Ok(encoded) = encode_upstream(&up)
                    && stream.send(encoded).await.is_err()
                {
                    break AttemptOutcome::Disconnected;
                }
            }
            recv_res = stream_rx.recv() => {
                let raw = match recv_res {
                    Some(Ok(bytes)) => bytes,
                    Some(Err(())) | None => break AttemptOutcome::Disconnected,
                };
                let records = match decoder.push(&raw) {
                    Ok(recs) => recs,
                    Err(_) => {
                        break AttemptOutcome::Fatal(CliError::new(
                            ErrorCode::Failed,
                            "The Computer sent invalid Terminal records.",
                            "sigo status",
                        ));
                    }
                };
                let mut fatal_or_end: Option<AttemptOutcome> = None;
                for rec in records {
                    match rec {
                        DownstreamRecord::Hello { version, .. } => {
                            if saw_hello || version < TERMINAL_RECORDS_INITIAL_GRID_VERSION {
                                fatal_or_end = Some(AttemptOutcome::Fatal(CliError::new(
                                    ErrorCode::Failed,
                                    "The Computer service does not support this Terminal protocol revision.",
                                    "sigo doctor",
                                )));
                                break;
                            }
                            saw_hello = true;
                            let mount = UpstreamRecord::Mount {
                                mount_id: MOUNT_ID,
                                visible: true,
                                screen_only: false,
                                reference: reference.clone(),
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
                            state.mounted_ever = true;
                            state.reconnected_this_attempt = true;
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
                                if let Ok(encoded) = encode_upstream(&up)
                                    && stream.send(encoded).await.is_err()
                                {
                                    fatal_or_end = Some(AttemptOutcome::Disconnected);
                                    break;
                                }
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
                        DownstreamRecord::Size { .. } => {}
                        DownstreamRecord::Control {
                            mount_id,
                            epoch,
                            take_id,
                            take,
                            owner,
                            ..
                        } if mount_id == MOUNT_ID => {
                            if let Some((expected_id, _was_resume)) = state.pending_take
                                && take_id == expected_id
                            {
                                state.pending_take = None;
                                match take {
                                    TakeResult::Taken if matches!(owner, ControlOwner::SelfOwned) => {
                                        state.epoch = Some(epoch);
                                        state.resume_control = false;
                                        AttachState::report(output, "controlling", None);
                                        if let Some(resize) = state.build_resize_if_changed()
                                            && let Ok(encoded) = encode_upstream(&resize)
                                        {
                                            let _ = stream.send(encoded).await;
                                        }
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
                            } else if matches!(owner, ControlOwner::Other(_)) {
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
        _ = recv_opt(sigint) => {}
        _ = recv_opt(sigterm) => {}
        _ = recv_opt(sighup) => {}
        _ = recv_opt(sigquit) => {}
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
        let mut state = AttachState::new(libc::STDIN_FILENO);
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
}
