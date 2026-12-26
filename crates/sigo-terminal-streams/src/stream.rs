//! Shared resumable terminal stream state and core reader pump.

use sigo_types::id::{DaemonId, StreamId};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;

use herdr_client::session::{AttachFeatures, CoreTerminalChannel};
use herdr_client::types::{Terminal as CoreTerminal, TerminalState};
use sigo_records::records::{TerminalGrid, TerminalReference, UnmountReason};
use sigo_types::sync::MutexExt;
use tokio::sync::{Mutex, Notify, oneshot, watch};

use crate::cursor::encode_cursor_id;
use crate::handoff::HandoffStream;
use crate::resume_ring::{RESUME_RING_CAPACITY, ResumeRing};
use crate::terminal_images::{MachineLandingTarget, TerminalLandingRoute};

pub(crate) struct StreamInnerState {
    pub(crate) ring: ResumeRing,
    pub(crate) closed: bool,
    pub(crate) end_reason: Option<UnmountReason>,
    pub(crate) pty_pid: Option<u32>,
    pub(crate) pty_created_ms: u64,
    pub(crate) cols: u16,
    pub(crate) rows: u16,
    pub(crate) observe_channel_id: u32,
    pub(crate) features: AttachFeatures,
    pub(crate) active_viewers: usize,
    /// Timestamp of the last byte arrival from core (for daemon hop latency measurement).
    pub(crate) last_core_rx_at: Option<Instant>,
}

pub(crate) struct SharedTerminalStream {
    pub(crate) stream_id: StreamId,
    pub(crate) resume_scope: String,
    pub(crate) reference: TerminalReference,
    pub(crate) socket_path: PathBuf,
    pub(crate) machine: Option<MachineLandingTarget>,
    pub(crate) state: StdMutex<StreamInnerState>,
    pub(crate) data_notify: Arc<Notify>,
    pub(crate) reader_stop_tx: Mutex<Option<oneshot::Sender<()>>>,
    pub(crate) reader_handle: Mutex<Option<tokio::task::JoinHandle<CoreTerminalChannel>>>,
    pub(crate) detach_timer: StdMutex<Option<tokio::task::JoinHandle<()>>>,
    /// How far the mount that opened this stream has read; `None` when no such mount reads it.
    pub(crate) first_reader: watch::Sender<Option<u64>>,
}

impl SharedTerminalStream {
    pub(crate) fn pty_identity(&self) -> Option<(u32, u64)> {
        let g = self.state.lock_unpoisoned();
        g.pty_pid.map(|pid| (pid, g.pty_created_ms))
    }

    pub(crate) fn landing_route(&self) -> Option<TerminalLandingRoute> {
        let (pid, created_ms) = self.pty_identity()?;
        if self.socket_path.as_os_str().is_empty() {
            return None;
        }
        Some(TerminalLandingRoute {
            socket_path: self.socket_path.clone(),
            core_id: self.reference.core_id.try_id().ok()?,
            address: self.reference.address.to_string(),
            pid,
            created_ms,
            machine: self.machine.clone(),
        })
    }

    pub(crate) fn cursor_id(&self, daemon_id: &DaemonId) -> String {
        encode_cursor_id(daemon_id, &self.stream_id, self.pty_identity())
    }

    pub(crate) fn cancel_detach_timer(&self) {
        if let Some(handle) = self.detach_timer.lock_unpoisoned().take() {
            handle.abort();
        }
    }

    /// Waits until the ring can take `incoming` bytes without dropping any that the first mount has
    /// not read, or until `deadline`. Core sends all the history it holds at once, and that can be
    /// more than the ring keeps.
    pub(crate) async fn keep_for_first_reader(
        &self,
        incoming: usize,
        deadline: tokio::time::Instant,
    ) {
        if tokio::time::Instant::now() >= deadline {
            return;
        }
        let end = self.state.lock_unpoisoned().ring.end_offset() + incoming as u64;
        let fits = |read: &Option<u64>| {
            read.is_none_or(|read| end.saturating_sub(read) <= RESUME_RING_CAPACITY as u64)
        };
        let mut reader = self.first_reader.subscribe();
        let _ = tokio::time::timeout_at(deadline, reader.wait_for(fits)).await;
    }

    pub(crate) fn is_detached(&self) -> bool {
        self.state.lock_unpoisoned().active_viewers == 0
    }

    pub(crate) async fn close_and_drop_reader(&self) {
        self.close_and_drop_reader_with_reason(UnmountReason::TerminalEnded)
            .await;
    }

    pub(crate) async fn close_and_drop_reader_with_reason(&self, reason: UnmountReason) {
        self.cancel_detach_timer();
        if let Some(stop_tx) = self.reader_stop_tx.lock().await.take() {
            let _ = stop_tx.send(());
        }
        if let Some(handle) = self.reader_handle.lock().await.take()
            && let Ok(mut ch) = handle.await
        {
            ch.close();
        }
        {
            let mut g = self.state.lock_unpoisoned();
            g.closed = true;
            if g.end_reason.is_none() {
                g.end_reason = Some(reason);
            }
        }
        self.data_notify.notify_waiters();
    }
}

pub(crate) fn synthetic_terminal(hs: &HandoffStream, grid: TerminalGrid) -> CoreTerminal {
    CoreTerminal {
        address: hs.address.clone(),
        argv: Vec::new(),
        cols: grid.cols,
        created_ms: hs.pty_created_ms,
        cwd: String::new(),
        die_with_parent: false,
        exit_code: None,
        finished_ms: None,
        first_message: None,
        foreground: None,
        identity: String::new(),
        keep: false,
        labels: BTreeMap::new(),
        name: None,
        notify: false,
        parent: None,
        paste_gap_ms: None,
        pid: (hs.pty_pid != 0).then_some(hs.pty_pid),
        reason: None,
        records: BTreeMap::new(),
        reported: false,
        rm: false,
        rows: grid.rows,
        screen: herdr_client::types::ScreenExactness::Exact,
        signal: None,
        state: TerminalState::Live,
        status: None,
        status_ms: None,
        stop: None,
        submit: None,
        template: None,
        title: String::new(),
        turn: 0,
    }
}

#[cfg(test)]
#[path = "stream_tests.rs"]
mod tests;
