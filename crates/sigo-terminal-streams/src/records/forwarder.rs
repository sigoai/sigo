//! Per-mount output/control forwarder task for a mounted terminal stream.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use sigo_records::records::{
    DownstreamRecord, MAX_TERMINAL_OUTPUT_CHUNK_BYTES, TerminalGrid, UnmountReason,
    encode_downstream_into,
};
use sigo_types::sync::MutexExt;
use tokio::sync::{Notify, mpsc};
use tokio_util::task::TaskTracker;

use crate::records::{ChannelOutboundTx, FrameKind, OutboundFrame};
use crate::stream::SharedTerminalStream;
use crate::tracer::LatencyTracer;

const HIDDEN_FLUSH_MS: u64 = 500;
const HIDDEN_SETTLE_MS: u64 = 1000;
const INTERACTIVE_YIELD_MS: u64 = 16;
const INTERACTIVE_BYTES: u64 = 4 * 1024;

/// The mount that opened a stream: core's history waits for it, until it leaves.
struct FirstReader(Arc<SharedTerminalStream>);

impl FirstReader {
    fn read_to(&self, offset: u64) {
        self.0.first_reader.send_replace(Some(offset));
    }
}

impl Drop for FirstReader {
    fn drop(&mut self) {
        self.0.first_reader.send_replace(None);
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn spawn_mount_forwarder(
    tasks: &TaskTracker,
    mount_id: u32,
    fwd_stream: Arc<SharedTerminalStream>,
    fwd_tx: ChannelOutboundTx,
    fwd_tracer: Arc<LatencyTracer>,
    fwd_visible: Arc<AtomicBool>,
    fwd_vis_notify: Arc<Notify>,
    fwd_focused: Arc<AtomicU64>,
    fwd_yield_until: Arc<AtomicU64>,
    fwd_budget: Arc<AtomicU64>,
    mut ctrl_rx: mpsc::UnboundedReceiver<DownstreamRecord>,
    start_offset: u64,
    opened_stream: bool,
    initial_size: Option<TerminalGrid>,
    initial_settle_until: u64,
    channel_epoch: Instant,
) -> tokio::task::JoinHandle<()> {
    tasks.spawn(async move {
        let now_ms = || {
            u64::try_from(channel_epoch.elapsed().as_millis()).unwrap_or(u64::MAX)
        };
                            let mut cursor = start_offset;
                            let first_reader = opened_stream.then(|| FirstReader(Arc::clone(&fwd_stream)));
                            let mut last_size_emitted = initial_size;
                            let mut settle_until_ms = initial_settle_until;
                            let mut hidden_hold_since: Option<Instant> = None;
                            let mut frame_buf = Vec::with_capacity(4096);
                            let mut ctrl_buf = Vec::with_capacity(128);
                            loop {
                                // Drain any pending control events first (never delayed by coalescing/budget).
                                while let Ok(ctrl_rec) = ctrl_rx.try_recv() {
                                    ctrl_buf.clear();
                                    if encode_downstream_into(&ctrl_rec, &mut ctrl_buf).is_ok()
                                        && fwd_tx
                                            .send(OutboundFrame {
                                                bytes: ctrl_buf.clone(),
                                                kind: FrameKind::Control,
                                            })
                                            .is_err()
                                    {
                                        return;
                                    }
                                }

                                // Inspect ring state before deciding whether to emit, hold, or wait.
                                let (
                                    fell_behind,
                                    size_at_cursor,
                                    avail_bytes,
                                    closed_reason,
                                    is_closed,
                                ) = {
                                    let g = fwd_stream.state.lock_unpoisoned();
                                    if cursor < g.ring.start_offset() {
                                        (
                                            true,
                                            None,
                                            0u64,
                                            Some(UnmountReason::TerminalUnavailable),
                                            true,
                                        )
                                    } else {
                                        let size_ev = g
                                            .ring
                                            .next_size_after(cursor, true)
                                            .filter(|ev| ev.offset == cursor)
                                            .map(|ev| ev.grid)
                                            .filter(|&gr| last_size_emitted != Some(gr));
                                        let avail = g.ring.end_offset().saturating_sub(cursor);
                                        let end_r = if g.closed && cursor >= g.ring.end_offset() {
                                            Some(
                                                g.end_reason
                                                    .unwrap_or(UnmountReason::TerminalEnded),
                                            )
                                        } else {
                                            None
                                        };
                                        (false, size_ev, avail, end_r, g.closed)
                                    }
                                };

                                if fell_behind {
                                    if let Some(reason) = closed_reason {
                                        ctrl_buf.clear();
                                        if encode_downstream_into(
                                            &DownstreamRecord::Unmounted { mount_id, reason },
                                            &mut ctrl_buf,
                                        )
                                        .is_ok()
                                        {
                                            let _ = fwd_tx.send(OutboundFrame {
                                                bytes: ctrl_buf.clone(),
                                                kind: FrameKind::Control,
                                            });
                                        }
                                    }
                                    return;
                                }

                                if let Some(grid) = size_at_cursor {
                                    hidden_hold_since = None;
                                    last_size_emitted = Some(grid);
                                    if !fwd_visible.load(Ordering::Acquire) {
                                        settle_until_ms = now_ms().saturating_add(HIDDEN_SETTLE_MS);
                                    }
                                    ctrl_buf.clear();
                                    if encode_downstream_into(
                                        &DownstreamRecord::Size {
                                            mount_id,
                                            cols: grid.cols,
                                            rows: grid.rows,
                                        },
                                        &mut ctrl_buf,
                                    )
                                    .is_ok()
                                        && fwd_tx
                                            .send(OutboundFrame {
                                                bytes: ctrl_buf.clone(),
                                                kind: FrameKind::Control,
                                            })
                                            .is_err()
                                    {
                                        return;
                                    }
                                    continue;
                                }

                                if avail_bytes > 0 {
                                    let is_visible = fwd_visible.load(Ordering::Acquire);
                                    let budget_active = fwd_budget.load(Ordering::Relaxed) > 0;
                                    // Hidden-mount coalescing (`HIDDEN_FLUSH_MS = 500 ms`) when settled,
                                    // below full chunk, not closing, and not under Relay immediate budget.
                                    if !is_visible
                                        && !is_closed
                                        && !budget_active
                                        && avail_bytes < MAX_TERMINAL_OUTPUT_CHUNK_BYTES as u64
                                        && now_ms() >= settle_until_ms
                                    {
                                        let since =
                                            *hidden_hold_since.get_or_insert_with(Instant::now);
                                        let target = since + Duration::from_millis(HIDDEN_FLUSH_MS);
                                        if Instant::now() < target {
                                            let notified = fwd_stream.data_notify.notified();
                                            let vis_notified = fwd_vis_notify.notified();
                                            tokio::select! {
                                                () = tokio::time::sleep_until(tokio::time::Instant::from_std(target)) => {}
                                                () = vis_notified => {
                                                    hidden_hold_since = None;
                                                }
                                                () = notified => {}
                                                maybe_ctrl = ctrl_rx.recv() => {
                                                    match maybe_ctrl {
                                                        Some(ctrl_rec) => {
                                                            ctrl_buf.clear();
                                                            if encode_downstream_into(&ctrl_rec, &mut ctrl_buf).is_ok()
                                                                && fwd_tx.send(OutboundFrame {
                                                                    bytes: ctrl_buf.clone(),
                                                                    kind: FrameKind::Control,
                                                                }).is_err()
                                                            {
                                                                return;
                                                            }
                                                        }
                                                        None => return,
                                                    }
                                                }
                                            }
                                            continue;
                                        }
                                    } else {
                                        hidden_hold_since = None;
                                    }

                                    // Competing unfocused bulk mounts briefly yield during interactive typing.
                                    let focused = fwd_focused.load(Ordering::Relaxed);
                                    if focused != 0
                                        && focused != u64::from(mount_id)
                                        && avail_bytes > INTERACTIVE_BYTES
                                    {
                                        let yield_until = fwd_yield_until.load(Ordering::Relaxed);
                                        let cur_ms = now_ms();
                                        if cur_ms < yield_until {
                                            tokio::time::sleep(Duration::from_millis(
                                                (yield_until - cur_ms).min(INTERACTIVE_YIELD_MS),
                                            ))
                                            .await;
                                        }
                                    }

                                    let (chunk_outcome, rx_at) = {
                                        let g = fwd_stream.state.lock_unpoisoned();
                                        frame_buf.clear();
                                        let res = g.ring.encode_chunk_into(
                                            mount_id,
                                            cursor,
                                            MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
                                            &mut frame_buf,
                                        );
                                        (res, g.last_core_rx_at)
                                    };

                                    if let Ok(Some(bytes_sent)) = chunk_outcome {
                                        hidden_hold_since = None;
                                        cursor += bytes_sent as u64;
                                        if let Some(reader) = &first_reader {
                                            reader.read_to(cursor);
                                        }
                                        if fwd_tx
                                            .send(OutboundFrame {
                                                bytes: frame_buf.clone(),
                                                kind: FrameKind::Output,
                                            })
                                            .is_err()
                                        {
                                            return;
                                        }
                                        if let Some(rx_ts) = rx_at {
                                            fwd_tracer.record_output_hop(rx_ts.elapsed());
                                        }
                                        continue;
                                    }
                                }

                                if let Some(reason) = closed_reason {
                                    ctrl_buf.clear();
                                    if encode_downstream_into(
                                        &DownstreamRecord::Unmounted { mount_id, reason },
                                        &mut ctrl_buf,
                                    )
                                    .is_ok()
                                    {
                                        let _ = fwd_tx.send(OutboundFrame {
                                            bytes: ctrl_buf.clone(),
                                            kind: FrameKind::Control,
                                        });
                                    }
                                    return;
                                }

                                let notified = fwd_stream.data_notify.notified();
                                tokio::pin!(notified);
                                notified.as_mut().enable();
                                let has_more = {
                                    let g = fwd_stream.state.lock_unpoisoned();
                                    cursor < g.ring.end_offset() || g.closed
                                };
                                if has_more {
                                    continue;
                                }
                                tokio::select! {
                                    () = notified => {}
                                    () = fwd_vis_notify.notified() => {}
                                    maybe_ctrl = ctrl_rx.recv() => {
                                        match maybe_ctrl {
                                            Some(ctrl_rec) => {
                                                ctrl_buf.clear();
                                                if encode_downstream_into(&ctrl_rec, &mut ctrl_buf).is_ok()
                                                    && fwd_tx.send(OutboundFrame {
                                                        bytes: ctrl_buf.clone(),
                                                        kind: FrameKind::Control,
                                                    }).is_err()
                                                {
                                                    return;
                                                }
                                            }
                                            None => return,
                                        }
                                    }
                                }
                            }
    })
}
