//! Bounded display-only Inbox snapshot projection (`StreamInboxDisplay`).

use crate::inbox::{
    AgentState, InboxEntry, InboxGroup, InboxMark, TerminalInbox, TerminalReference,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InboxDisplaySnapshot {
    pub saved_at: u64,
    pub entries: Vec<InboxDisplayEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InboxDisplayEntry {
    pub reference: TerminalReference,
    pub created_at: Option<u64>,
    pub group: InboxGroup,
    pub state: Option<AgentState>,
    pub title: String,
    pub agent: String,
    pub kind: String,
    pub cwd: String,
    pub progress: Option<u32>,
    pub since: Option<u64>,
    pub turn: u64,
    pub parent: Option<TerminalReference>,
    pub detached: bool,
    pub mark: InboxMark,
}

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
        reference: entry.reference.clone(),
        created_at: entry.created_at,
        group: entry.group,
        state: entry.state,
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
        progress: entry.progress,
        since: entry.since,
        turn: entry.turn,
        parent: entry.parent.clone(),
        detached: entry.detached,
        mark: InboxMark {
            pinned: false,
            ..entry.mark.clone()
        },
    }
}

fn display_entry_timestamp(entry: &InboxDisplayEntry) -> u64 {
    entry.since.or(entry.created_at).unwrap_or(0)
}

fn select_display_eviction_index(entries: &[InboxDisplayEntry]) -> usize {
    let mut idle_index: Option<usize> = None;
    let mut idle_time = u64::MAX;
    let mut oldest_index = 0usize;
    let mut oldest_time = u64::MAX;
    for (idx, entry) in entries.iter().enumerate() {
        let ts = display_entry_timestamp(entry);
        if entry.group == InboxGroup::Idle && ts < idle_time {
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
    let entries = crate::proto::display::display_entries(entries);
    serde_json::to_vec(&crate::proto::display::DisplaySnapshot::new(&entries))
        .map_or(usize::MAX, |bytes| bytes.len())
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
