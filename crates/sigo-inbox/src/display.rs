//! Bounded display-only Inbox snapshot projection (`StreamInboxDisplay`).

pub(crate) use crate::proto::display::DisplaySnapshot;
use sigo_protocol::terminals::v1::{
    InboxDisplayEntry, InboxDisplaySnapshot, InboxMark as ProtoInboxMark,
};

use crate::inbox::{AgentState, InboxEntry, InboxGroup, TerminalInbox};
use crate::proto::ref_to_proto;

pub(crate) const MAX_DISPLAY_ENTRIES: usize = 50;
pub(crate) const MAX_DISPLAY_BYTES: usize = 32 * 1024 - 256;
pub(crate) const MAX_DISPLAY_LABEL_CHARS: usize = 120;

pub(crate) fn truncate_code_points(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn folder_basename(cwd: Option<&str>) -> String {
    let Some(raw) = cwd else {
        return String::new();
    };
    let Some(segment) = raw.split(['/', '\\']).rfind(|s| !s.is_empty()) else {
        return String::new();
    };
    truncate_code_points(segment, MAX_DISPLAY_LABEL_CHARS)
}

pub(crate) fn sanitize_display_entry(entry: &InboxEntry) -> InboxDisplayEntry {
    InboxDisplayEntry {
        reference: Some(ref_to_proto(&entry.reference)),
        has_created_at: entry.created_at.is_some(),
        created_at: entry.created_at.unwrap_or(0),
        group: entry.group.to_proto(),
        state: entry.state.map_or(0, AgentState::to_proto),
        title: truncate_code_points(&entry.title, MAX_DISPLAY_LABEL_CHARS),
        agent: entry
            .agent
            .as_deref()
            .map(|s| truncate_code_points(s, MAX_DISPLAY_LABEL_CHARS))
            .unwrap_or_default(),
        kind: entry
            .kind
            .as_deref()
            .map(|s| truncate_code_points(s, MAX_DISPLAY_LABEL_CHARS))
            .unwrap_or_default(),
        cwd: folder_basename(entry.cwd.as_deref()),
        has_progress: entry.progress.is_some(),
        progress: entry.progress.unwrap_or(0),
        has_since: entry.since.is_some(),
        since: entry.since.unwrap_or(0),
        turn: entry.turn,
        parent: entry.parent.as_ref().map(ref_to_proto),
        detached: entry.detached,
        mark: Some(ProtoInboxMark {
            read: entry.mark.read,
            has_snoozed_until: entry.mark.snoozed_until.is_some(),
            snoozed_until: entry.mark.snoozed_until.unwrap_or(0),
            has_reminded_at: entry.mark.reminded_at.is_some(),
            reminded_at: entry.mark.reminded_at.unwrap_or(0),
            muted: entry.mark.muted,
            pinned: false,
        }),
    }
}

fn display_entry_timestamp(entry: &InboxDisplayEntry) -> u64 {
    if entry.has_since {
        entry.since
    } else if entry.has_created_at {
        entry.created_at
    } else {
        0
    }
}

fn select_display_eviction_index(entries: &[InboxDisplayEntry]) -> usize {
    let mut idle_index: Option<usize> = None;
    let mut idle_time = u64::MAX;
    let mut oldest_index = 0usize;
    let mut oldest_time = u64::MAX;
    let idle_proto = InboxGroup::Idle.to_proto();
    for (idx, entry) in entries.iter().enumerate() {
        let ts = display_entry_timestamp(entry);
        if entry.group == idle_proto && ts < idle_time {
            idle_time = ts;
            idle_index = Some(idx);
        }
        if ts < oldest_time {
            oldest_time = ts;
            oldest_index = idx;
        }
    }
    idle_index.unwrap_or(oldest_index)
}

fn display_snapshot_json_bytes(entries: &[InboxDisplayEntry]) -> usize {
    serde_json::to_vec(&DisplaySnapshot::new(entries)).map_or(usize::MAX, |bytes| bytes.len())
}

/// Projects a bounded display-only `InboxDisplaySnapshot` matching `contexts/terminals/src/offline-inbox.ts:offlineInboxValue`.
pub(crate) fn build_display_snapshot(inbox: &TerminalInbox) -> InboxDisplaySnapshot {
    let mut entries: Vec<InboxDisplayEntry> =
        inbox.entries.iter().map(sanitize_display_entry).collect();
    while entries.len() > MAX_DISPLAY_ENTRIES {
        let idx = select_display_eviction_index(&entries);
        entries.remove(idx);
    }
    while !entries.is_empty() && display_snapshot_json_bytes(&entries) > MAX_DISPLAY_BYTES {
        let idx = select_display_eviction_index(&entries);
        entries.remove(idx);
    }
    InboxDisplaySnapshot {
        saved_at: 0,
        entries,
    }
}
