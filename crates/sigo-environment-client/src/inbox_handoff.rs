//! Dedicated Inbox and Desktop Handoff RPC client domain types and anti-corruption mapping
//! for `sigo-environment-client` (ADR-0007, ADR-0014, ADR-0087, SIGO-1056).
//!
//! Translates `sigo.terminals.v1.InboxService` and `sigo.notifications.v1.NotificationsService`
//! (`ReportHandoffFocus` / `ReportHandoffPresence`) strictly inside this module so no generated
//! `sigo_protocol` types ever leak across Layer 3 into `sigo-native` or TSX.

use sigo_protocol::notifications::v1::{
    HandoffTerminalTarget, ReportHandoffFocusRequest, ReportHandoffPresenceRequest,
};
use sigo_protocol::terminals::v1::{
    AgentState, GetInboxResponse, InboxCursor, InboxEntry, InboxFallbackTerminal, InboxGroup,
    InboxHandoff, InboxMark, InboxMarkAction, InboxSnapshot, MarkInboxRequest, StreamInboxResponse,
    TerminalRef, stream_inbox_response,
};

use crate::transport::BoxFuture;
use crate::types::EnvironmentClientError;

/// Pure domain representation of Environment-side Inbox marks (`read`, `snoozed`, `muted`, `pinned`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InboxMarkInfo {
    pub read: bool,
    pub snoozed_until: Option<u64>,
    pub reminded_at: Option<u64>,
    pub muted: bool,
    pub pinned: bool,
}

/// Pure domain projection of one Inbox agent entry from `InboxService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxEntryDetail {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub created_at: Option<u64>,
    /// Canonical group label: `"Needs you"`, `"Done"`, `"In progress"`, `"Idle"`.
    pub group: String,
    /// Canonical agent state label: `"Needs you"`, `"In progress"`, `"Done"`, `"Idle"`, `"Error"`.
    pub state: String,
    pub title: String,
    pub agent: String,
    pub kind: String,
    pub message: Option<String>,
    pub progress: Option<u32>,
    pub since: Option<u64>,
    pub turn: u64,
    pub parent_core_id: Option<String>,
    pub parent_terminal_id: Option<String>,
    pub detached: bool,
    pub cwd: String,
    pub mark: InboxMarkInfo,
}

/// Fallback terminal listed when no terminal on this computer has reported agent status yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxFallbackTerminalInfo {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub title: String,
}

/// Active Desktop handoff entry included in Inbox snapshots while the computer is away (`DP-051`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxHandoffInfo {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub title: String,
    pub left_at: u64,
    pub expires_at: u64,
}

/// Full pure domain snapshot returned by `InboxService/GetInbox` and `StreamInbox`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InboxSnapshotInfo {
    pub entries: Vec<InboxEntryDetail>,
    pub has_fallback: bool,
    pub fallback: Vec<InboxFallbackTerminalInfo>,
    pub handoff: Option<InboxHandoffInfo>,
}

/// Resumable stream cursor for `InboxService/StreamInbox`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxCursorInfo {
    pub id: String,
    pub seq: u64,
}

/// Typed live event emitted by `InboxService/StreamInbox`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxStreamEvent {
    Snapshot {
        cursor: Option<InboxCursorInfo>,
        snapshot: Box<InboxSnapshotInfo>,
    },
    Entry {
        cursor: Option<InboxCursorInfo>,
        entry: Box<InboxEntryDetail>,
    },
    Removed {
        cursor: Option<InboxCursorInfo>,
        environment_id: String,
        core_id: String,
        terminal_id: String,
    },
    Resumed {
        cursor: Option<InboxCursorInfo>,
    },
}

/// Server-streaming port for `InboxService/StreamInbox`.
pub trait InboxStreamPort: Send {
    /// Receives the next typed Inbox event, or `None` on clean stream completion.
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, EnvironmentClientError>>;

    /// Cancels the stream cleanly.
    fn close(&mut self);
}

/// Environment-side mark action supported by `InboxService/MarkInbox`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboxMarkActionKind {
    Read,
    Unread,
    Snooze,
    Mute,
    Unmute,
    Pin,
    Unpin,
}

/// Identity fields required by `InboxService/MarkInbox`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxMarkTarget {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub created_at: Option<u64>,
    pub turn: u64,
    /// Canonical agent state (`"Needs you"`, `"In progress"`, `"Done"`, `"Idle"`, `"Error"`).
    pub state: String,
    pub since: Option<u64>,
}

/// Focused terminal target reported to `NotificationsService/ReportHandoffFocus`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffFocusTarget {
    pub core_id: String,
    pub terminal_id: String,
}

pub(crate) fn map_agent_state_label(raw: i32) -> &'static str {
    match AgentState::try_from(raw) {
        Ok(AgentState::NeedsYou) => "Needs you",
        Ok(AgentState::InProgress) => "In progress",
        Ok(AgentState::Done) => "Done",
        Ok(AgentState::Idle) => "Idle",
        Ok(AgentState::Error) => "Error",
        _ => "Idle",
    }
}

fn parse_agent_state_proto(label: &str) -> i32 {
    match label {
        "Needs you" | "blocked" | "needs_you" => AgentState::NeedsYou as i32,
        "In progress" | "working" | "in_progress" => AgentState::InProgress as i32,
        "Done" | "done" => AgentState::Done as i32,
        "Error" | "error" => AgentState::Error as i32,
        _ => AgentState::Idle as i32,
    }
}

pub(crate) fn map_inbox_group_label(raw: i32) -> &'static str {
    match InboxGroup::try_from(raw) {
        Ok(InboxGroup::NeedsYou) => "Needs you",
        Ok(InboxGroup::Done) => "Done",
        Ok(InboxGroup::InProgress) => "In progress",
        Ok(InboxGroup::Idle) => "Idle",
        _ => "Idle",
    }
}

fn map_mark(mark: Option<InboxMark>) -> InboxMarkInfo {
    match mark {
        Some(m) => InboxMarkInfo {
            read: m.read,
            snoozed_until: m.has_snoozed_until.then_some(m.snoozed_until),
            reminded_at: m.has_reminded_at.then_some(m.reminded_at),
            muted: m.muted,
            pinned: m.pinned,
        },
        None => InboxMarkInfo::default(),
    }
}

pub(crate) fn map_inbox_entry_detail(entry: InboxEntry) -> InboxEntryDetail {
    let (environment_id, core_id, terminal_id) = match entry.reference {
        Some(r) => (r.environment_id, r.core_id, r.terminal_id),
        None => (String::new(), String::new(), String::new()),
    };
    let (parent_core_id, parent_terminal_id) = match entry.parent {
        Some(p) if !p.terminal_id.is_empty() => (Some(p.core_id), Some(p.terminal_id)),
        _ => (None, None),
    };
    InboxEntryDetail {
        environment_id,
        core_id,
        terminal_id,
        created_at: entry.has_created_at.then_some(entry.created_at),
        group: map_inbox_group_label(entry.group).to_owned(),
        state: map_agent_state_label(entry.state).to_owned(),
        title: entry.title,
        agent: entry.agent,
        kind: entry.kind,
        message: entry.has_message.then_some(entry.message),
        progress: entry.has_progress.then_some(entry.progress),
        since: entry.has_since.then_some(entry.since),
        turn: entry.turn,
        parent_core_id,
        parent_terminal_id,
        detached: entry.detached,
        cwd: entry.cwd,
        mark: map_mark(entry.mark),
    }
}

fn map_fallback(item: InboxFallbackTerminal) -> InboxFallbackTerminalInfo {
    let (environment_id, core_id, terminal_id) = match item.reference {
        Some(r) => (r.environment_id, r.core_id, r.terminal_id),
        None => (String::new(), String::new(), String::new()),
    };
    InboxFallbackTerminalInfo {
        environment_id,
        core_id,
        terminal_id,
        title: item.title,
    }
}

fn map_handoff(h: InboxHandoff) -> InboxHandoffInfo {
    let (environment_id, core_id, terminal_id) = match h.reference {
        Some(r) => (r.environment_id, r.core_id, r.terminal_id),
        None => (String::new(), String::new(), String::new()),
    };
    InboxHandoffInfo {
        environment_id,
        core_id,
        terminal_id,
        title: h.title,
        left_at: h.left_at,
        expires_at: h.expires_at,
    }
}

pub(crate) fn map_inbox_snapshot(snap: InboxSnapshot) -> InboxSnapshotInfo {
    InboxSnapshotInfo {
        entries: snap
            .entries
            .into_iter()
            .map(map_inbox_entry_detail)
            .collect(),
        has_fallback: snap.has_fallback,
        fallback: snap.fallback.into_iter().map(map_fallback).collect(),
        handoff: snap.handoff.map(map_handoff),
    }
}

pub(crate) fn map_get_inbox_response(resp: GetInboxResponse) -> InboxSnapshotInfo {
    resp.inbox.map(map_inbox_snapshot).unwrap_or_default()
}

pub(crate) fn to_proto_inbox_cursor(cursor: Option<InboxCursorInfo>) -> Option<InboxCursor> {
    cursor.map(|c| InboxCursor {
        id: c.id,
        seq: c.seq,
    })
}

pub(crate) fn map_stream_inbox_response(resp: StreamInboxResponse) -> Option<InboxStreamEvent> {
    let cursor = resp.cursor.map(|c| InboxCursorInfo {
        id: c.id,
        seq: c.seq,
    });
    match resp.event? {
        stream_inbox_response::Event::Snapshot(snap) => Some(InboxStreamEvent::Snapshot {
            cursor,
            snapshot: Box::new(map_inbox_snapshot(snap)),
        }),
        stream_inbox_response::Event::Entry(entry) => Some(InboxStreamEvent::Entry {
            cursor,
            entry: Box::new(map_inbox_entry_detail(entry)),
        }),
        stream_inbox_response::Event::Removed(removed) => {
            let (environment_id, core_id, terminal_id) = match removed.reference {
                Some(r) => (r.environment_id, r.core_id, r.terminal_id),
                None => (String::new(), String::new(), String::new()),
            };
            Some(InboxStreamEvent::Removed {
                cursor,
                environment_id,
                core_id,
                terminal_id,
            })
        }
        stream_inbox_response::Event::Resumed(_) => Some(InboxStreamEvent::Resumed { cursor }),
    }
}

pub(crate) fn build_mark_inbox_request(
    action: InboxMarkActionKind,
    target: InboxMarkTarget,
) -> MarkInboxRequest {
    let proto_action = match action {
        InboxMarkActionKind::Read => InboxMarkAction::Read,
        InboxMarkActionKind::Unread => InboxMarkAction::Unread,
        InboxMarkActionKind::Snooze => InboxMarkAction::Snooze,
        InboxMarkActionKind::Mute => InboxMarkAction::Mute,
        InboxMarkActionKind::Unmute => InboxMarkAction::Unmute,
        InboxMarkActionKind::Pin => InboxMarkAction::Pin,
        InboxMarkActionKind::Unpin => InboxMarkAction::Unpin,
    };
    MarkInboxRequest {
        action: proto_action as i32,
        entry: Some(sigo_protocol::terminals::v1::InboxEntryIdentity {
            reference: Some(TerminalRef {
                environment_id: target.environment_id,
                core_id: target.core_id,
                terminal_id: target.terminal_id,
            }),
            has_created_at: target.created_at.is_some(),
            created_at: target.created_at.unwrap_or(0),
            turn: target.turn,
            state: parse_agent_state_proto(&target.state),
            has_since: target.since.is_some(),
            since: target.since.unwrap_or(0),
        }),
    }
}

pub(crate) fn build_report_handoff_focus_request(
    target: Option<HandoffFocusTarget>,
    since_ms: u64,
) -> ReportHandoffFocusRequest {
    ReportHandoffFocusRequest {
        terminal: target.map(|t| HandoffTerminalTarget {
            core_id: t.core_id,
            terminal_id: t.terminal_id,
        }),
        since: since_ms,
    }
}

pub(crate) fn build_report_handoff_presence_request(
    away: bool,
    at_ms: u64,
) -> ReportHandoffPresenceRequest {
    ReportHandoffPresenceRequest { away, at: at_ms }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translates_inbox_snapshot_marks_parent_and_handoff() {
        let proto = InboxSnapshot {
            entries: vec![InboxEntry {
                reference: Some(TerminalRef {
                    environment_id: String::from("env-1"),
                    core_id: String::from("core-1"),
                    terminal_id: String::from("t2"),
                }),
                has_created_at: true,
                created_at: 100,
                group: InboxGroup::NeedsYou as i32,
                state: AgentState::NeedsYou as i32,
                title: String::from("ask-a"),
                agent: String::from("claude"),
                kind: String::from("question"),
                has_message: true,
                message: String::from("Approve tool?"),
                has_progress: false,
                progress: 0,
                has_since: true,
                since: 5_000,
                turn: 3,
                parent: Some(TerminalRef {
                    environment_id: String::from("env-1"),
                    core_id: String::from("core-1"),
                    terminal_id: String::from("t1"),
                }),
                detached: false,
                cwd: String::from("/repo"),
                request: None,
                mark: Some(InboxMark {
                    read: false,
                    has_snoozed_until: false,
                    snoozed_until: 0,
                    has_reminded_at: false,
                    reminded_at: 0,
                    muted: false,
                    pinned: true,
                }),
                permission: None,
            }],
            has_fallback: false,
            fallback: vec![],
            handoff: Some(InboxHandoff {
                reference: Some(TerminalRef {
                    environment_id: String::from("env-1"),
                    core_id: String::from("core-1"),
                    terminal_id: String::from("t7"),
                }),
                title: String::from("handoff-probe"),
                left_at: 1_031_000,
                expires_at: 8_231_000,
            }),
            approvals: vec![],
        };

        let mapped = map_inbox_snapshot(proto);
        assert_eq!(mapped.entries.len(), 1);
        let entry = &mapped.entries[0];
        assert_eq!(entry.group, "Needs you");
        assert_eq!(entry.state, "Needs you");
        assert_eq!(entry.parent_terminal_id.as_deref(), Some("t1"));
        assert!(entry.mark.pinned);
        assert!(!entry.mark.read);

        let handoff = mapped.handoff.expect("handoff mapped");
        assert_eq!(handoff.terminal_id, "t7");
        assert_eq!(handoff.title, "handoff-probe");
        assert_eq!(handoff.expires_at - handoff.left_at, 7_200_000);
    }

    #[test]
    fn builds_handoff_focus_and_presence_requests() {
        let focus_req = build_report_handoff_focus_request(
            Some(HandoffFocusTarget {
                core_id: String::from("c1"),
                terminal_id: String::from("t7"),
            }),
            42_000,
        );
        assert_eq!(focus_req.since, 42_000);
        assert_eq!(focus_req.terminal.as_ref().unwrap().terminal_id, "t7");

        let presence_req = build_report_handoff_presence_request(true, 73_000);
        assert!(presence_req.away);
        assert_eq!(presence_req.at, 73_000);
    }
}
