//! Bounded display-only Inbox snapshot projection (`StreamInboxDisplay`).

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

pub(crate) fn display_entry_json(entry: &InboxDisplayEntry) -> serde_json::Value {
    let group_str = match InboxGroup::from_proto(entry.group) {
        Some(InboxGroup::Attention) => "attention",
        Some(InboxGroup::Done) => "done",
        Some(InboxGroup::Active) => "active",
        _ => "idle",
    };
    let state_val = match AgentState::from_proto(entry.state) {
        Some(AgentState::Idle) => serde_json::Value::String("idle".to_owned()),
        Some(AgentState::Working) => serde_json::Value::String("working".to_owned()),
        Some(AgentState::Done) => serde_json::Value::String("done".to_owned()),
        Some(AgentState::Blocked) => serde_json::Value::String("blocked".to_owned()),
        Some(AgentState::Error) => serde_json::Value::String("error".to_owned()),
        None => serde_json::Value::Null,
    };
    let ref_json = |r: &TerminalRef| {
        serde_json::json!({
            "environmentId": r.environment_id,
            "coreId": r.core_id,
            "terminalId": r.terminal_id,
        })
    };
    let mark = entry.mark.as_ref();
    let mut obj = serde_json::Map::new();
    if let Some(r) = entry.reference.as_ref() {
        obj.insert("reference".to_owned(), ref_json(r));
    }
    obj.insert(
        "createdAt".to_owned(),
        if entry.has_created_at {
            serde_json::json!(entry.created_at)
        } else {
            serde_json::Value::Null
        },
    );
    obj.insert(
        "group".to_owned(),
        serde_json::Value::String(group_str.to_owned()),
    );
    obj.insert("state".to_owned(), state_val);
    obj.insert(
        "title".to_owned(),
        serde_json::Value::String(entry.title.clone()),
    );
    obj.insert(
        "agent".to_owned(),
        if entry.agent.is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::Value::String(entry.agent.clone())
        },
    );
    obj.insert(
        "kind".to_owned(),
        if entry.kind.is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::Value::String(entry.kind.clone())
        },
    );
    obj.insert(
        "cwd".to_owned(),
        if entry.cwd.is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::Value::String(entry.cwd.clone())
        },
    );
    obj.insert(
        "progress".to_owned(),
        if entry.has_progress {
            serde_json::json!(entry.progress)
        } else {
            serde_json::Value::Null
        },
    );
    obj.insert(
        "since".to_owned(),
        if entry.has_since {
            serde_json::json!(entry.since)
        } else {
            serde_json::Value::Null
        },
    );
    obj.insert("turn".to_owned(), serde_json::json!(entry.turn));
    obj.insert(
        "parent".to_owned(),
        entry
            .parent
            .as_ref()
            .map(ref_json)
            .unwrap_or(serde_json::Value::Null),
    );
    if entry.detached {
        obj.insert("detached".to_owned(), serde_json::Value::Bool(true));
    }
    obj.insert(
        "mark".to_owned(),
        serde_json::json!({
            "read": mark.is_some_and(|m| m.read),
            "snoozedUntil": mark.and_then(|m| m.has_snoozed_until.then_some(m.snoozed_until)),
            "remindedAt": mark.and_then(|m| m.has_reminded_at.then_some(m.reminded_at)),
            "muted": mark.is_some_and(|m| m.muted),
        }),
    );
    serde_json::Value::Object(obj)
}

fn display_snapshot_json_bytes(entries: &[InboxDisplayEntry]) -> usize {
    let val = serde_json::json!({
        "savedAt": 0,
        "entries": entries.iter().map(display_entry_json).collect::<Vec<_>>(),
    });
    serde_json::to_string(&val).map_or(usize::MAX, |s| s.len())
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
