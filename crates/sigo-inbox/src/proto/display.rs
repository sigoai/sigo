//! Serialize the wire display snapshot in the offline Inbox cache format.

use super::ref_to_proto;
use crate::display::InboxDisplaySnapshot as Display;
use serde::Serialize;
use sigo_protocol::terminals::v1::{
    InboxDisplayEntry, InboxDisplaySnapshot, InboxMark, TerminalRef,
};

use crate::inbox::{AgentState, InboxGroup};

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

pub(crate) fn display_to_proto(snapshot: &Display) -> InboxDisplaySnapshot {
    InboxDisplaySnapshot {
        saved_at: snapshot.saved_at,
        entries: display_entries(&snapshot.entries),
    }
}

pub(crate) fn display_entries(
    entries: &[crate::display::InboxDisplayEntry],
) -> Vec<InboxDisplayEntry> {
    entries
        .iter()
        .map(|entry| InboxDisplayEntry {
            reference: Some(ref_to_proto(&entry.reference)),
            has_created_at: entry.created_at.is_some(),
            created_at: entry.created_at.unwrap_or_default(),
            group: entry.group.to_proto(),
            state: entry.state.map_or(0, AgentState::to_proto),
            title: entry.title.clone(),
            agent: entry.agent.clone(),
            kind: entry.kind.clone(),
            cwd: entry.cwd.clone(),
            has_progress: entry.progress.is_some(),
            progress: entry.progress.unwrap_or_default(),
            has_since: entry.since.is_some(),
            since: entry.since.unwrap_or_default(),
            turn: entry.turn,
            parent: entry.parent.as_ref().map(ref_to_proto),
            detached: entry.detached,
            mark: Some(InboxMark {
                read: entry.mark.read,
                has_snoozed_until: entry.mark.snoozed_until.is_some(),
                snoozed_until: entry.mark.snoozed_until.unwrap_or_default(),
                has_reminded_at: entry.mark.reminded_at.is_some(),
                reminded_at: entry.mark.reminded_at.unwrap_or_default(),
                muted: entry.mark.muted,
                pinned: entry.mark.pinned,
            }),
        })
        .collect()
}
