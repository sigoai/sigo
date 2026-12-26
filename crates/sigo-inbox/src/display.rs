//! Bounded display-only Inbox snapshot projection (`StreamInboxDisplay`).

use serde::Serialize;
use sigo_protocol::terminals::v1::{
    InboxDisplayEntry, InboxDisplaySnapshot, InboxMark as ProtoInboxMark, TerminalRef,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DisplaySnapshot<'a> {
    saved_at: u64,
    entries: Vec<DisplayEntry<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayReference<'a> {
    #[serde(rename = "environmentId")]
    environment: &'a str,
    #[serde(rename = "coreId")]
    core: &'a str,
    #[serde(rename = "terminalId")]
    terminal: &'a str,
}

impl<'a> From<&'a TerminalRef> for DisplayReference<'a> {
    fn from(reference: &'a TerminalRef) -> Self {
        Self {
            environment: &reference.environment_id,
            core: &reference.core_id,
            terminal: &reference.terminal_id,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayMark {
    read: bool,
    snoozed_until: Option<u64>,
    reminded_at: Option<u64>,
    muted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayEntry<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    reference: Option<DisplayReference<'a>>,
    created_at: Option<u64>,
    group: &'static str,
    state: Option<&'static str>,
    title: &'a str,
    agent: Option<&'a str>,
    kind: Option<&'a str>,
    cwd: Option<&'a str>,
    progress: Option<u32>,
    since: Option<u64>,
    turn: u64,
    parent: Option<DisplayReference<'a>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    detached: bool,
    mark: DisplayMark,
}

impl<'a> From<&'a InboxDisplayEntry> for DisplayEntry<'a> {
    fn from(entry: &'a InboxDisplayEntry) -> Self {
        let mark = entry.mark.as_ref();
        Self {
            reference: entry.reference.as_ref().map(Into::into),
            created_at: entry.has_created_at.then_some(entry.created_at),
            group: match InboxGroup::from_proto(entry.group) {
                Some(InboxGroup::Attention) => "attention",
                Some(InboxGroup::Done) => "done",
                Some(InboxGroup::Active) => "active",
                _ => "idle",
            },
            state: AgentState::from_proto(entry.state).map(|state| match state {
                AgentState::Idle => "idle",
                AgentState::Working => "working",
                AgentState::Done => "done",
                AgentState::Blocked => "blocked",
                AgentState::Error => "error",
            }),
            title: &entry.title,
            agent: (!entry.agent.is_empty()).then_some(&entry.agent),
            kind: (!entry.kind.is_empty()).then_some(&entry.kind),
            cwd: (!entry.cwd.is_empty()).then_some(&entry.cwd),
            progress: entry.has_progress.then_some(entry.progress),
            since: entry.has_since.then_some(entry.since),
            turn: entry.turn,
            parent: entry.parent.as_ref().map(Into::into),
            detached: entry.detached,
            mark: DisplayMark {
                read: mark.is_some_and(|m| m.read),
                snoozed_until: mark.and_then(|m| m.has_snoozed_until.then_some(m.snoozed_until)),
                reminded_at: mark.and_then(|m| m.has_reminded_at.then_some(m.reminded_at)),
                muted: mark.is_some_and(|m| m.muted),
            },
        }
    }
}

impl<'a> DisplaySnapshot<'a> {
    pub(crate) fn new(entries: &'a [InboxDisplayEntry]) -> Self {
        Self {
            saved_at: 0,
            entries: entries.iter().map(Into::into).collect(),
        }
    }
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
