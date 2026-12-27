//! High-frequency terminal metadata coalescing (ADR-0087, SIGO-1116).
//!
//! - Terminal titles coalesce on a 50ms window (matching existing `sigo-native` cadence).
//! - Working directory (`cwd`) and progress coalesce on a per-frame (16ms) window.
//!
//! Time is explicitly passed in (`now_ms`) so coalescing is deterministic and unit-testable
//! without wall-clock sleeps.

use sigo_types::id::PaneId;
use sigo_types::patch::Patch;
use std::collections::BTreeMap;

/// Coalescing interval for output-driven terminal title updates (milliseconds).
pub const TITLE_COALESCE_INTERVAL_MS: u64 = 50;

/// Coalescing interval for frame-paced terminal `cwd` and `progress` updates (milliseconds).
pub const FRAME_COALESCE_INTERVAL_MS: u64 = 16;

/// Published coalesced metadata for one terminal pane.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TerminalCoalescedMetadata {
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub progress: Option<u32>,
}

#[derive(Debug, Default)]
struct PaneCoalesceEntry {
    published: TerminalCoalescedMetadata,
    pending_title: Option<String>,
    last_title_flush_ms: Option<u64>,
    pending_cwd: Patch<Option<String>>,
    pending_progress: Patch<Option<u32>>,
    last_frame_flush_ms: Option<u64>,
}

/// Pure, time-injected coalescer for high-frequency per-pane title, `cwd`, and `progress` values.
#[derive(Debug, Default)]
pub struct MetadataCoalescer {
    entries: BTreeMap<PaneId, PaneCoalesceEntry>,
}

impl MetadataCoalescer {
    /// Creates an empty metadata coalescer.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Records an incoming terminal title update for `pane_id`.
    ///
    /// Returns `true` if the published title changed immediately (first update or >= 50ms elapsed).
    pub fn push_title(&mut self, pane_id: &PaneId, title: String, now_ms: u64) -> bool {
        let entry = self.entries.entry(pane_id.to_owned()).or_default();
        let due = entry
            .last_title_flush_ms
            .is_none_or(|last| now_ms.saturating_sub(last) >= TITLE_COALESCE_INTERVAL_MS);
        if due {
            entry.pending_title = None;
            entry.last_title_flush_ms = Some(now_ms);
            if entry.published.title.as_deref() != Some(title.as_str()) {
                entry.published.title = Some(title);
                return true;
            }
            return false;
        }
        entry.pending_title = Some(title);
        false
    }

    /// Records an incoming `cwd` update for `pane_id` (frame-coalesced at 16ms).
    pub fn push_cwd(&mut self, pane_id: &PaneId, cwd: Option<String>, now_ms: u64) -> bool {
        let entry = self.entries.entry(pane_id.to_owned()).or_default();
        let due = entry
            .last_frame_flush_ms
            .is_none_or(|last| now_ms.saturating_sub(last) >= FRAME_COALESCE_INTERVAL_MS);
        if due {
            entry.pending_cwd = Patch::Keep;
            entry.last_frame_flush_ms = Some(now_ms);
            if entry.published.cwd != cwd {
                entry.published.cwd = cwd;
                return true;
            }
            return false;
        }
        entry.pending_cwd = Patch::Set(cwd);
        false
    }

    /// Records an incoming `progress` update for `pane_id` (frame-coalesced at 16ms).
    pub fn push_progress(&mut self, pane_id: &PaneId, progress: Option<u32>, now_ms: u64) -> bool {
        let entry = self.entries.entry(pane_id.to_owned()).or_default();
        let due = entry
            .last_frame_flush_ms
            .is_none_or(|last| now_ms.saturating_sub(last) >= FRAME_COALESCE_INTERVAL_MS);
        if due {
            entry.pending_progress = Patch::Keep;
            entry.last_frame_flush_ms = Some(now_ms);
            if entry.published.progress != progress {
                entry.published.progress = progress;
                return true;
            }
            return false;
        }
        entry.pending_progress = Patch::Set(progress);
        false
    }

    /// Flushes any pending title / cwd / progress values whose coalescing window has elapsed by
    /// `now_ms`. Returns the list of `pane_id`s whose published metadata actually changed.
    pub fn flush_due(&mut self, now_ms: u64) -> Vec<PaneId> {
        let mut changed_panes = Vec::new();
        for (pane_id, entry) in &mut self.entries {
            let mut changed = false;

            if let Some(pending_title) = entry.pending_title.as_ref() {
                let due = entry
                    .last_title_flush_ms
                    .is_none_or(|last| now_ms.saturating_sub(last) >= TITLE_COALESCE_INTERVAL_MS);
                if due {
                    let next = pending_title.clone();
                    entry.pending_title = None;
                    entry.last_title_flush_ms = Some(now_ms);
                    if entry.published.title.as_deref() != Some(next.as_str()) {
                        entry.published.title = Some(next);
                        changed = true;
                    }
                }
            }

            let frame_due = entry
                .last_frame_flush_ms
                .is_none_or(|last| now_ms.saturating_sub(last) >= FRAME_COALESCE_INTERVAL_MS);
            if frame_due && (entry.pending_cwd.is_set() || entry.pending_progress.is_set()) {
                entry.last_frame_flush_ms = Some(now_ms);
                if let Patch::Set(next_cwd) = std::mem::take(&mut entry.pending_cwd)
                    && entry.published.cwd != next_cwd
                {
                    entry.published.cwd = next_cwd;
                    changed = true;
                }
                if let Patch::Set(next_progress) = std::mem::take(&mut entry.pending_progress)
                    && entry.published.progress != next_progress
                {
                    entry.published.progress = next_progress;
                    changed = true;
                }
            }

            if changed {
                changed_panes.push(pane_id.clone());
            }
        }
        changed_panes
    }

    /// Returns the currently published coalesced metadata for `pane_id`, if any.
    #[must_use]
    pub fn published(&self, pane_id: &PaneId) -> Option<&TerminalCoalescedMetadata> {
        self.entries.get(pane_id).map(|e| &e.published)
    }

    /// Removes coalesced state for a closed/unmounted pane.
    pub fn remove(&mut self, pane_id: &PaneId) {
        self.entries.remove(pane_id);
    }
}
