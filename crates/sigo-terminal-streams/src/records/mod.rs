//! Binary terminal records channel (`TERMINAL_RECORDS_VERSION`) over raw mux streams.

mod forwarder;
mod handlers;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};

use herdr_client::types::Display as CoreDisplay;
use sigo_channel::session::MuxStream;
use sigo_records::records::{
    ChannelEndReason, ControlHolder, DownstreamRecord, FileUploadStatus, InputReceiptResult,
    MAX_TERMINAL_RECORD_BYTES, MountMode, PasteResult, RecordDecoder, TERMINAL_RECORDS_VERSION,
    TakeResult, TerminalGrid, TerminalResumeCursor, UnmountReason, UpstreamRecord,
    encode_downstream_into,
};
use sigo_rpc::RpcContext;
use sigo_types::BoxFuture;
use sigo_types::sync::MutexExt;
use tokio::sync::{Notify, mpsc};

use crate::control::{
    Client, ControlTake, ControllerId, Departure, HerdrAttach, TerminalControl, Viewer, ViewerId,
    ViewerRuntime,
};
use crate::manager::TerminalStreams;
use crate::stream::SharedTerminalStream;
use crate::terminal_images::{MountImages, MountLandingCallbacks};
use crate::util::{ChannelBacklog, channel_end_reason_label, take_result_label};
use forwarder::spawn_mount_forwarder;

const HIDDEN_SETTLE_MS: u64 = 1000;
const MAX_MOUNTS_PER_CHANNEL: usize = 512;
pub(crate) const INTERACTIVE_YIELD_MS: u64 = 16;

/// `value` as `f64` for the output token bucket.
#[expect(
    clippy::cast_precision_loss,
    reason = "budgets and frame sizes stay far below 2^53 bytes; rounding above that only nudges the bucket"
)]
fn approx_f64(value: u64) -> f64 {
    value as f64
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum FrameKind {
    Output,
    /// Input was written to the terminal: the program usually answers at once.
    InputWritten,
    Control,
}

pub(crate) struct OutboundFrame {
    pub bytes: Vec<u8>,
    pub kind: FrameKind,
}

/// How long a receipt for written input waits for the output that it causes.
const ECHO_WAIT: Duration = Duration::from_millis(20);

/// Upper bound of the records that share one message; one record can be larger on its own.
const MAX_JOINED_BYTES: usize = 64 * 1024;

/// Takes the records that wait, up to [`MAX_JOINED_BYTES`], as one message.
///
/// A stream takes one message for each round trip, and records are framed on their own. A message
/// for each record would let a slow network return one receipt per round trip. A receipt for input
/// waits up to [`ECHO_WAIT`] for the echo, which would otherwise arrive a whole round trip later.
/// With an output budget, output goes alone, so nothing else waits for the budget.
async fn next_message(
    rx: &mut mpsc::Receiver<OutboundFrame>,
    held: &mut Option<OutboundFrame>,
    budgeted: impl Fn() -> bool,
) -> Option<OutboundFrame> {
    let mut message = match held.take() {
        Some(frame) => frame,
        None => rx.recv().await?,
    };
    let echo_deadline = tokio::time::Instant::now() + ECHO_WAIT;
    loop {
        let frame = match rx.try_recv() {
            Ok(frame) => frame,
            Err(_) if message.kind == FrameKind::InputWritten && !budgeted() => {
                match tokio::time::timeout_at(echo_deadline, rx.recv()).await {
                    Ok(Some(frame)) => frame,
                    _ => break,
                }
            }
            Err(_) => break,
        };
        let has_output = message.kind == FrameKind::Output || frame.kind == FrameKind::Output;
        let joins = message.bytes.len() + frame.bytes.len() <= MAX_JOINED_BYTES
            && !(has_output && budgeted());
        if !joins {
            *held = Some(frame);
            break;
        }
        message.bytes.extend_from_slice(&frame.bytes);
        if has_output {
            message.kind = FrameKind::Output;
        } else if frame.kind == FrameKind::InputWritten {
            message.kind = FrameKind::InputWritten;
        }
    }
    Some(message)
}

#[derive(Clone)]
pub(crate) struct ChannelOutboundTx {
    pub tx: mpsc::Sender<OutboundFrame>,
    pub backlog: Arc<ChannelBacklog>,
    overflow: tokio_util::sync::CancellationToken,
}

impl ChannelOutboundTx {
    fn new() -> (Self, mpsc::Receiver<OutboundFrame>) {
        let (tx, rx) = mpsc::channel(256);
        let sender = Self {
            tx,
            backlog: Arc::new(ChannelBacklog::new()),
            overflow: tokio_util::sync::CancellationToken::new(),
        };
        (sender, rx)
    }

    pub(crate) fn send(
        &self,
        frame: OutboundFrame,
    ) -> Result<usize, mpsc::error::TrySendError<OutboundFrame>> {
        let len = frame.bytes.len();
        let pending = self.backlog.add(len);
        if let Err(err) = self.tx.try_send(frame) {
            // Records (including credit and receipts) cannot be discarded. Reset
            // the stalled channel so clients reconnect using their last cursor.
            if matches!(err, mpsc::error::TrySendError::Full(_)) {
                self.overflow.cancel();
            }
            self.backlog.sub(len);
            return Err(err);
        }
        Ok(pending)
    }

    async fn finish(self, stream: &MuxStream, mut writer_task: tokio::task::JoinHandle<()>) {
        let overflow = self.overflow.clone();
        drop(self);
        tokio::select! {
            biased;
            () = overflow.cancelled() => {
                stream.reset();
                writer_task.abort();
                let _ = writer_task.await;
                return;
            }
            _ = &mut writer_task => {}
        }
        stream.close();
    }

    pub(crate) fn peak_pending_bytes(&self) -> usize {
        self.backlog.peak()
    }
}

/// Sends one encoded downstream record through the channel outbox.
pub(crate) fn send_record(
    rec: &DownstreamRecord,
    scratch: &mut Vec<u8>,
    tx: &ChannelOutboundTx,
) -> usize {
    let kind = match rec {
        DownstreamRecord::InputReceipt {
            result: InputReceiptResult::Accepted { .. },
            ..
        } => FrameKind::InputWritten,
        _ => FrameKind::Control,
    };
    scratch.clear();
    if encode_downstream_into(rec, scratch).is_ok() {
        tx.send(OutboundFrame {
            bytes: scratch.clone(),
            kind,
        })
        .unwrap_or(0)
    } else {
        0
    }
}

/// Who opened a records channel and what control they may hold.
pub struct RecordsCaller {
    /// How other viewers see this caller as a control holder.
    pub holder: ControlHolder,
    /// Whose client a Control grace waits for; `None` for callers without a stable identity.
    pub controller: Option<ControllerId>,
    /// Output resume scope for this caller's cursors.
    pub resume_scope: String,
    /// Whether this caller may take control at all.
    pub allow_control: bool,
}

struct MountCallbacksImpl {
    mount_id: u32,
    viewer: ViewerId,
    /// Set once the mount joined its control group.
    control: Arc<OnceLock<Arc<TerminalControl>>>,
    out_tx: ChannelOutboundTx,
}

impl MountLandingCallbacks for MountCallbacksImpl {
    fn holds(&self, epoch: u32) -> BoxFuture<'_, bool> {
        let control = self.control.get().cloned();
        let viewer = self.viewer;
        Box::pin(async move {
            match control {
                Some(control) => control.holds(viewer, epoch).await.is_ok(),
                None => false,
            }
        })
    }

    fn write(&self, epoch: u32, bytes: &[u8]) -> BoxFuture<'_, bool> {
        let control = self.control.get().cloned();
        let viewer = self.viewer;
        let bytes = bytes.to_vec();
        Box::pin(async move {
            match control {
                Some(control) => control.insert(viewer, epoch, bytes).await.is_ok(),
                None => false,
            }
        })
    }

    fn reply_paste(&self, paste_id: u32, result: PasteResult) {
        let mut buf = Vec::with_capacity(32);
        if encode_downstream_into(
            &DownstreamRecord::Paste {
                mount_id: self.mount_id,
                paste_id,
                result,
            },
            &mut buf,
        )
        .is_ok()
        {
            let _ = self.out_tx.send(OutboundFrame {
                bytes: buf,
                kind: FrameKind::Control,
            });
        }
    }

    fn reply_file(&self, paste_id: u32, status: FileUploadStatus) {
        let mut buf = Vec::with_capacity(64);
        if encode_downstream_into(
            &DownstreamRecord::FileUploaded {
                mount_id: self.mount_id,
                paste_id,
                status,
            },
            &mut buf,
        )
        .is_ok()
        {
            let _ = self.out_tx.send(OutboundFrame {
                bytes: buf,
                kind: FrameKind::Control,
            });
        }
    }
}

pub(crate) struct ActiveMount {
    pub(crate) viewer: ViewerId,
    pub(crate) stream: Arc<SharedTerminalStream>,
    pub(crate) control: Arc<TerminalControl>,
    pub(crate) forwarder: tokio::task::JoinHandle<()>,
    pub(crate) visible: Arc<AtomicBool>,
    pub(crate) visibility_notify: Arc<Notify>,
    pub(crate) display: CoreDisplay,
    pub(crate) images: Arc<StdMutex<MountImages>>,
}

pub(crate) struct ChannelState {
    pub mounts: HashMap<u32, ActiveMount>,
    pub encode_scratch: Vec<u8>,
    pub focused_mount_id: Arc<AtomicU64>,
    pub interactive_yield_until_ms: Arc<AtomicU64>,
}

impl TerminalStreams {
    fn record_device_observation(
        &self,
        holder: &ControlHolder,
        reference: &sigo_records::records::TerminalReference,
    ) {
        if !matches!(holder, ControlHolder::Device { .. }) {
            return;
        }
        let callback = self.inner.on_device_observe.lock_unpoisoned().clone();
        if let Some(callback) = callback
            && let (Ok(core_id), Ok(address)) =
                (reference.core_id.try_id(), reference.address.try_id())
        {
            callback(&core_id, &address);
        }
    }

    #[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
    pub async fn handle_records_stream_scoped_with_control(
        &self,
        stream: Arc<MuxStream>,
        caller: RecordsCaller,
        ctx: RpcContext,
    ) {
        tracing::debug!("opened terminal records stream");
        let channel_session_id = self
            .inner
            .next_channel_session_id
            .fetch_add(1, Ordering::Relaxed);
        let RecordsCaller {
            holder,
            controller,
            resume_scope,
            allow_control,
        } = caller;
        let controller = controller.unwrap_or(ControllerId::Anonymous {
            channel: channel_session_id,
        });
        let channel_epoch = Instant::now();
        let now_ms = move || u64::try_from(channel_epoch.elapsed().as_millis()).unwrap_or(u64::MAX);

        let (out_tx, mut out_rx) = ChannelOutboundTx::new();
        let backlog = Arc::clone(&out_tx.backlog);

        let mut state = ChannelState {
            mounts: HashMap::new(),
            encode_scratch: Vec::with_capacity(128),
            focused_mount_id: Arc::new(AtomicU64::new(0)),
            interactive_yield_until_ms: Arc::new(AtomicU64::new(0)),
        };

        // Send initial `0x41 hello` (`TERMINAL_RECORDS_VERSION`, maxRecordBytes = 65600).
        send_record(
            &DownstreamRecord::Hello {
                version: TERMINAL_RECORDS_VERSION,
                max_record_bytes: u32::try_from(MAX_TERMINAL_RECORD_BYTES).unwrap_or(u32::MAX),
            },
            &mut state.encode_scratch,
            &out_tx,
        );

        // Single writer task preserves record ordering and enforces channel-level `Budget`
        // (1-second token bucket matching `OutputBudget` in `terminal-output-budget.ts`)
        // strictly on terminal `output` frames so control/receipt frames are never delayed.
        let budget_bps = Arc::new(AtomicU64::new(0));
        let writer_stream = Arc::clone(&stream);
        let writer_budget = Arc::clone(&budget_bps);
        let writer_backlog = Arc::clone(&backlog);
        let tasks = self.inner.tasks.clone();
        let writer_task = tasks.spawn(async move {
            let mut last_bps: u64 = 0;
            let mut tokens: f64 = 0.0;
            let mut last_refill = Instant::now();
            let mut held = None;
            let budgeted = || writer_budget.load(Ordering::Relaxed) > 0;
            while let Some(frame) = next_message(&mut out_rx, &mut held, budgeted).await {
                let frame_len = frame.bytes.len();
                if frame.kind == FrameKind::Output && !frame.bytes.is_empty() {
                    let bps = writer_budget.load(Ordering::Relaxed);
                    if bps > 0 {
                        let now = Instant::now();
                        if bps == last_bps {
                            let elapsed = now.saturating_duration_since(last_refill).as_secs_f64();
                            tokens = (tokens + elapsed * approx_f64(bps)).min(approx_f64(bps));
                            last_refill = now;
                        } else {
                            last_bps = bps;
                            tokens = approx_f64(bps);
                            last_refill = now;
                        }
                        tokens -= approx_f64(u64::try_from(frame_len).unwrap_or(u64::MAX));
                        if tokens < 0.0 {
                            let wait_secs = (-tokens) / approx_f64(bps);
                            tokio::time::sleep(Duration::from_secs_f64(wait_secs.min(10.0))).await;
                        }
                    } else {
                        last_bps = 0;
                    }
                }
                let res = writer_stream.send(frame.bytes).await;
                writer_backlog.sub(frame_len);
                if res.is_err() {
                    break;
                }
            }
        });

        let mut decoder = RecordDecoder::upstream();

        let mut revoked_access = false;
        let mut close_reason: Option<ChannelEndReason> = None;
        loop {
            if ctx.is_cancelled() {
                if ctx.is_revoked() {
                    revoked_access = true;
                    close_reason = Some(ChannelEndReason::AccessRevoked);
                    send_record(
                        &DownstreamRecord::End {
                            reason: ChannelEndReason::AccessRevoked,
                        },
                        &mut state.encode_scratch,
                        &out_tx,
                    );
                }
                break;
            }

            let next_chunk = tokio::select! {
                biased;
                () = ctx.cancelled() => {
                    if ctx.is_revoked() {
                        revoked_access = true;
                        close_reason = Some(ChannelEndReason::AccessRevoked);
                        send_record(
                            &DownstreamRecord::End {
                                reason: ChannelEndReason::AccessRevoked,
                            },
                            &mut state.encode_scratch,
                            &out_tx,
                        );
                    }
                    break;
                }
                () = out_tx.overflow.cancelled() => break,
                item = stream.recv() => item,
            };

            let Ok(Some(chunk)) = next_chunk else {
                break;
            };

            let Ok(parsed) = decoder.push(&chunk) else {
                close_reason = Some(ChannelEndReason::ProtocolError);
                send_record(
                    &DownstreamRecord::End {
                        reason: ChannelEndReason::ProtocolError,
                    },
                    &mut state.encode_scratch,
                    &out_tx,
                );
                break;
            };

            let mut protocol_error = false;
            for record in parsed {
                match record {
                    UpstreamRecord::Budget { bytes_per_second } => {
                        budget_bps.store(u64::from(bytes_per_second), Ordering::Relaxed);
                    }
                    UpstreamRecord::Mount {
                        mount_id,
                        client: instance,
                        visible,
                        screen_only,
                        reference,
                        grid,
                        mode,
                    } => {
                        if state.mounts.contains_key(&mount_id) {
                            close_reason = Some(ChannelEndReason::ProtocolError);
                            send_record(
                                &DownstreamRecord::End {
                                    reason: ChannelEndReason::ProtocolError,
                                },
                                &mut state.encode_scratch,
                                &out_tx,
                            );
                            protocol_error = true;
                            break;
                        }
                        if state.mounts.len() >= MAX_MOUNTS_PER_CHANNEL {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Limit,
                                },
                                &mut state.encode_scratch,
                                &out_tx,
                            );
                            continue;
                        }

                        let (resumable, requested_cursor) = match mode {
                            MountMode::Standard => (false, None),
                            MountMode::Resume(cursor) => (true, cursor),
                        };

                        let open_res = self
                            .open_or_resume_stream(
                                &reference,
                                &resume_scope,
                                requested_cursor.as_ref(),
                                screen_only,
                                grid,
                            )
                            .await;

                        let (shared, start_offset, snapshot) = match open_res {
                            Ok(v) => v,
                            Err(reason) => {
                                send_record(
                                    &DownstreamRecord::Unmounted { mount_id, reason },
                                    &mut state.encode_scratch,
                                    &out_tx,
                                );
                                continue;
                            }
                        };

                        let viewer =
                            ViewerId(self.inner.next_viewer_id.fetch_add(1, Ordering::Relaxed));
                        // A stalled viewer must not block other viewers of the same
                        // terminal. Overflow resets its records channel.
                        let (ctrl_tx, ctrl_rx) = mpsc::channel(64);
                        let mount_control = Arc::new(OnceLock::new());
                        let images = Arc::new(StdMutex::new(MountImages::new(
                            Arc::new(MountCallbacksImpl {
                                mount_id,
                                viewer,
                                control: Arc::clone(&mount_control),
                                out_tx: out_tx.clone(),
                            }),
                            self.inner.tasks.clone(),
                        )));

                        shared.cancel_detach_timer();
                        {
                            let mut sg = shared.state.lock_unpoisoned();
                            sg.active_viewers += 1;
                        }
                        let (control, ctrl) = self
                            .inner
                            .controls
                            .connect(
                                &reference,
                                Viewer {
                                    id: viewer,
                                    client: Client {
                                        caller: controller.clone(),
                                        instance,
                                    },
                                    holder: holder.clone(),
                                    connection: stream.session_number(),
                                    visible,
                                },
                                ViewerRuntime {
                                    mount_id,
                                    control_tx: ctrl_tx,
                                    overflow: out_tx.overflow.clone(),
                                    images: Arc::clone(&images),
                                },
                            )
                            .await;
                        let _ = mount_control.set(Arc::clone(&control));
                        self.record_device_observation(&holder, &reference);

                        // Send `mounted`, optional `resume_started`, initial `size`, and `control`.
                        send_record(
                            &DownstreamRecord::Mounted { mount_id },
                            &mut state.encode_scratch,
                            &out_tx,
                        );
                        if resumable {
                            let cursor_id = shared.cursor_id(&self.daemon_id());
                            send_record(
                                &DownstreamRecord::ResumeStarted {
                                    mount_id,
                                    cursor: TerminalResumeCursor {
                                        id: cursor_id,
                                        offset: start_offset,
                                    },
                                    snapshot,
                                },
                                &mut state.encode_scratch,
                                &out_tx,
                            );
                        }
                        let initial_size = {
                            let g = shared.state.lock_unpoisoned();
                            g.ring.grid_at(start_offset).or_else(|| {
                                (g.cols > 0 && g.rows > 0).then_some(TerminalGrid {
                                    cols: g.cols,
                                    rows: g.rows,
                                })
                            })
                        };
                        if let Some(grid) = initial_size {
                            send_record(
                                &DownstreamRecord::Size {
                                    mount_id,
                                    cols: grid.cols,
                                    rows: grid.rows,
                                },
                                &mut state.encode_scratch,
                                &out_tx,
                            );
                        }
                        send_record(&ctrl, &mut state.encode_scratch, &out_tx);

                        // Spawn output & control forwarder for this mount (reusing its frame buffer).
                        let visible_flag = Arc::new(AtomicBool::new(visible));
                        let visibility_notify = Arc::new(Notify::new());
                        let initial_settle_until = if visible {
                            0
                        } else {
                            now_ms().saturating_add(HIDDEN_SETTLE_MS)
                        };
                        let forwarder = spawn_mount_forwarder(
                            &self.inner.tasks,
                            mount_id,
                            Arc::clone(&shared),
                            out_tx.clone(),
                            Arc::clone(&self.inner.tracer),
                            Arc::clone(&visible_flag),
                            Arc::clone(&visibility_notify),
                            Arc::clone(&state.focused_mount_id),
                            Arc::clone(&state.interactive_yield_until_ms),
                            Arc::clone(&budget_bps),
                            ctrl_rx,
                            start_offset,
                            snapshot,
                            initial_size,
                            initial_settle_until,
                            channel_epoch,
                        );

                        state.mounts.insert(
                            mount_id,
                            ActiveMount {
                                viewer,
                                stream: shared,
                                control,
                                forwarder,
                                visible: visible_flag,
                                visibility_notify,
                                display: CoreDisplay::default(),
                                images,
                            },
                        );
                    }
                    UpstreamRecord::Unmount { mount_id } => {
                        if state.focused_mount_id.load(Ordering::Relaxed) == u64::from(mount_id) {
                            state.focused_mount_id.store(0, Ordering::Relaxed);
                        }
                        if let Some(m) = state.mounts.remove(&mount_id) {
                            m.forwarder.abort();
                            m.images.lock_unpoisoned().dispose();
                            self.detach_viewer(
                                &m.stream,
                                &m.control,
                                m.viewer,
                                Departure::Unmounted,
                            )
                            .await;
                        }
                        send_record(
                            &DownstreamRecord::Unmounted {
                                mount_id,
                                reason: UnmountReason::Unmounted,
                            },
                            &mut state.encode_scratch,
                            &out_tx,
                        );
                    }
                    UpstreamRecord::Visibility { mount_id, visible } => {
                        let Some(m) = state.mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut state.encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        let prev = m.visible.swap(visible, Ordering::AcqRel);
                        if prev == visible {
                            continue;
                        }
                        if visible {
                            m.visibility_notify.notify_one();
                        } else {
                            m.images.lock_unpoisoned().cancel_uploads();
                            if state.focused_mount_id.load(Ordering::Relaxed) == u64::from(mount_id)
                            {
                                state.focused_mount_id.store(0, Ordering::Relaxed);
                            }
                        }
                        m.control.set_visibility(m.viewer, visible).await;
                    }
                    UpstreamRecord::Take {
                        mount_id,
                        take_id,
                        cols,
                        rows,
                        resume,
                    } => {
                        let started_at = if resume {
                            tracing::info!(
                                mount_id,
                                take_id,
                                "Terminal reconnect take queued (mount {mount_id}, take {take_id})."
                            );
                            Some(Instant::now())
                        } else {
                            None
                        };
                        let Some(m) = state.mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut state.encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        if m.visible.load(Ordering::Acquire) {
                            let _ = state.focused_mount_id.compare_exchange(
                                0,
                                u64::from(mount_id),
                                Ordering::Relaxed,
                                Ordering::Relaxed,
                            );
                        }
                        if !allow_control {
                            let reply = m
                                .control
                                .snapshot(m.viewer, mount_id, take_id, TakeResult::Unavailable)
                                .await;
                            let pending = send_record(&reply, &mut state.encode_scratch, &out_tx);
                            if let Some(started) = started_at {
                                let elapsed_ms = started.elapsed().as_millis();
                                let take_label = take_result_label(TakeResult::Unavailable);
                                tracing::info!(
                                    mount_id,
                                    take_id,
                                    take = take_label,
                                    processing_ms = elapsed_ms,
                                    pending_bytes = pending,
                                    "Terminal reconnect take replied (mount {mount_id}, take {take_id}, {take_label}, processing ms {elapsed_ms}, pending bytes {pending})."
                                );
                            }
                            continue;
                        }
                        let closed = m.stream.state.lock_unpoisoned().closed;
                        let pty = self.current_pty(&m.stream).await;
                        let (take_result, reply) = if closed {
                            let reply = m
                                .control
                                .snapshot(m.viewer, mount_id, take_id, TakeResult::Unavailable)
                                .await;
                            (TakeResult::Unavailable, reply)
                        } else {
                            m.control
                                .take(ControlTake {
                                    viewer: m.viewer,
                                    mount_id,
                                    take_id,
                                    grid: TerminalGrid { cols, rows },
                                    resume,
                                    pty,
                                    display: m.display.clone(),
                                    attach: Box::new(HerdrAttach {
                                        streams: self.clone(),
                                        stream: Arc::clone(&m.stream),
                                    }),
                                })
                                .await
                        };
                        let pending = send_record(&reply, &mut state.encode_scratch, &out_tx);
                        if let Some(started) = started_at {
                            let elapsed_ms = started.elapsed().as_millis();
                            let take_label = take_result_label(take_result);
                            tracing::info!(
                                mount_id,
                                take_id,
                                take = take_label,
                                processing_ms = elapsed_ms,
                                pending_bytes = pending,
                                "Terminal reconnect take replied (mount {mount_id}, take {take_id}, {take_label}, processing ms {elapsed_ms}, pending bytes {pending})."
                            );
                        }
                    }
                    UpstreamRecord::Resize {
                        mount_id,
                        epoch,
                        seq,
                        cols,
                        rows,
                    } => {
                        let Some(m) = state.mounts.get(&mount_id) else {
                            send_record(
                                &DownstreamRecord::Unmounted {
                                    mount_id,
                                    reason: UnmountReason::Unmounted,
                                },
                                &mut state.encode_scratch,
                                &out_tx,
                            );
                            continue;
                        };
                        let accepted = m
                            .control
                            .resize(m.viewer, epoch, seq, TerminalGrid { cols, rows })
                            .await;
                        if !accepted {
                            let ctrl = m
                                .control
                                .snapshot(m.viewer, mount_id, 0, TakeResult::None)
                                .await;
                            send_record(&ctrl, &mut state.encode_scratch, &out_tx);
                        }
                    }
                    record => {
                        state
                            .handle_data_record(record, self, &out_tx, now_ms)
                            .await;
                    }
                }
            }
            if protocol_error {
                break;
            }
        }

        // Log channel close diagnostics matching TS DataChannel.#finish (d4364cff).
        if !state.mounts.is_empty() || close_reason.is_some() {
            let reason_label = channel_end_reason_label(close_reason);
            let mount_count = state.mounts.len();
            let peak_pending_bytes = out_tx.peak_pending_bytes();
            tracing::info!(
                reason = reason_label,
                state.mounts = mount_count,
                peak_pending_bytes,
                "Terminal channel closed ({reason_label}, state.mounts {mount_count}, peak pending bytes {peak_pending_bytes})."
            );
        }

        // Clean up all state.mounts when the client stream closes. Control held by this app
        // instance waits for it under a Control grace unless its access was revoked.
        let departure = if revoked_access {
            Departure::Revoked
        } else {
            Departure::ChannelClosed
        };
        for (_, m) in state.mounts.drain() {
            m.forwarder.abort();
            m.images.lock_unpoisoned().dispose();
            self.detach_viewer(&m.stream, &m.control, m.viewer, departure)
                .await;
        }
        if revoked_access {
            self.evict_resume_scope(&resume_scope).await;
        }
        out_tx.finish(&stream, writer_task).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(text: &str, is_output: bool) -> OutboundFrame {
        OutboundFrame {
            bytes: text.as_bytes().to_vec(),
            kind: if is_output {
                FrameKind::Output
            } else {
                FrameKind::Control
            },
        }
    }

    async fn messages(frames: Vec<OutboundFrame>, budgeted: bool) -> Vec<Vec<u8>> {
        let (tx, mut rx) = mpsc::channel(64);
        for frame in frames {
            assert!(tx.try_send(frame).is_ok());
        }
        drop(tx);
        let mut held = None;
        let mut messages = Vec::new();
        while let Some(message) = next_message(&mut rx, &mut held, || budgeted).await {
            messages.push(message.bytes);
        }
        messages
    }

    #[tokio::test]
    async fn records_that_wait_share_a_message() {
        let frames = vec![frame("a", false), frame("b", true), frame("c", false)];
        assert_eq!(messages(frames, false).await, [b"abc".to_vec()]);
    }

    #[tokio::test]
    async fn a_budget_keeps_output_apart() {
        let frames = vec![
            frame("a", false),
            frame("b", false),
            frame("c", true),
            frame("d", false),
        ];
        assert_eq!(
            messages(frames, true).await,
            [b"ab".to_vec(), b"c".to_vec(), b"d".to_vec()]
        );
    }

    #[tokio::test]
    async fn a_joined_message_is_bounded_and_loses_nothing() {
        let large = "x".repeat(MAX_JOINED_BYTES);
        let frames = vec![frame("a", false), frame(&large, true), frame("b", false)];
        let sent = messages(frames, false).await;
        assert!(sent.iter().all(|message| message.len() <= MAX_JOINED_BYTES));
        assert_eq!(sent.concat(), format!("a{large}b").into_bytes());
    }

    fn receipt() -> OutboundFrame {
        OutboundFrame {
            bytes: b"r".to_vec(),
            kind: FrameKind::InputWritten,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_receipt_waits_for_the_echo_it_causes() {
        let (tx, mut rx) = mpsc::channel(64);
        assert!(tx.try_send(receipt()).is_ok());
        let echo = tokio::spawn(async move {
            tokio::time::sleep(ECHO_WAIT / 2).await;
            assert!(tx.try_send(frame("e", true)).is_ok());
            // The channel stays open: the message must not wait for it to end.
            tokio::time::sleep(ECHO_WAIT * 10).await;
        });
        let started = tokio::time::Instant::now();
        let message = next_message(&mut rx, &mut None, || false).await;
        assert_eq!(message.map(|m| m.bytes), Some(b"re".to_vec()));
        assert_eq!(started.elapsed(), ECHO_WAIT / 2);
        echo.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_receipt_without_an_echo_goes_alone_soon() {
        for (budgeted, wait) in [(false, ECHO_WAIT), (true, Duration::ZERO)] {
            let (tx, mut rx) = mpsc::channel(64);
            assert!(tx.try_send(receipt()).is_ok());
            let started = tokio::time::Instant::now();
            let message = next_message(&mut rx, &mut None, || budgeted).await;
            assert_eq!(message.map(|m| m.bytes), Some(b"r".to_vec()));
            assert!(started.elapsed() >= wait && started.elapsed() <= wait + ECHO_WAIT / 4);
        }
    }
}
