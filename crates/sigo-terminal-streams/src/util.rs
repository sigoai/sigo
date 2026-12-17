//! Small stream helpers and diagnostic labels.

use std::sync::atomic::{AtomicUsize, Ordering};

use herdr_client::types::Display as CoreDisplay;
use sigo_records::records::{ChannelEndReason, TakeResult};

pub(crate) fn has_display(display: &CoreDisplay) -> bool {
    display.cell.is_some()
        || display.fg.is_some()
        || display.bg.is_some()
        || display.cursor.is_some()
}

pub(crate) fn merge_display(target: &mut CoreDisplay, source: &CoreDisplay) {
    if let Some(cell) = source.cell {
        target.cell = Some(cell);
    }
    if let Some(fg) = &source.fg {
        target.fg = Some(fg.clone());
    }
    if let Some(bg) = &source.bg {
        target.bg = Some(bg.clone());
    }
    if let Some(cursor) = &source.cursor {
        target.cursor = Some(cursor.clone());
    }
}

pub(crate) fn is_not_found_or_finished(err: &herdr_client::error::CoreError) -> bool {
    matches!(
        err,
        herdr_client::error::CoreError::Rpc(rpc)
            if matches!(
                rpc.kind,
                herdr_client::types::CoreErrorKind::NotFound
                    | herdr_client::types::CoreErrorKind::Finished
            )
    )
}

pub(crate) struct ChannelBacklog {
    pending: AtomicUsize,
    peak: AtomicUsize,
}

impl ChannelBacklog {
    pub(crate) fn new() -> Self {
        Self {
            pending: AtomicUsize::new(0),
            peak: AtomicUsize::new(0),
        }
    }

    pub(crate) fn add(&self, bytes: usize) -> usize {
        let next = self
            .pending
            .fetch_add(bytes, Ordering::Relaxed)
            .saturating_add(bytes);
        self.peak.fetch_max(next, Ordering::Relaxed);
        next
    }

    pub(crate) fn sub(&self, bytes: usize) {
        let mut cur = self.pending.load(Ordering::Relaxed);
        while let Err(next) = self.pending.compare_exchange_weak(
            cur,
            cur.saturating_sub(bytes),
            Ordering::Relaxed,
            Ordering::Relaxed,
        ) {
            cur = next;
        }
    }

    pub(crate) fn peak(&self) -> usize {
        self.peak.load(Ordering::Relaxed)
    }
}

pub(crate) fn take_result_label(result: TakeResult) -> &'static str {
    match result {
        TakeResult::None => "none",
        TakeResult::Taken => "taken",
        TakeResult::Conflict => "conflict",
        TakeResult::Unavailable => "unavailable",
    }
}

pub(crate) fn channel_end_reason_label(reason: Option<ChannelEndReason>) -> &'static str {
    match reason {
        None => "peer_closed",
        Some(ChannelEndReason::SessionEnded) => "session_ended",
        Some(ChannelEndReason::AccessRevoked) => "access_revoked",
        Some(ChannelEndReason::CoreChanged) => "core_changed",
        Some(ChannelEndReason::Shutdown) => "shutdown",
        Some(ChannelEndReason::ProtocolError) => "protocol_error",
        Some(ChannelEndReason::Backlog) => "backlog",
    }
}
