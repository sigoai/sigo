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
    AgentRequest, AgentState, DecideOperationApprovalRequest, DecideOperationApprovalResponse,
    ExplainerOperationApproval, GetInboxResponse, InboxCursor, InboxDisplayEntry,
    InboxDisplaySnapshot, InboxEntry, InboxFallbackTerminal, InboxGroup, InboxHandoff, InboxMark,
    InboxMarkAction, InboxPermissionOption, InboxPermissionPrompt, InboxSnapshot, MarkInboxRequest,
    OperationApproval, OperationApprovalDecision, OperationApprovalState,
    StreamInboxDisplayRequest, StreamInboxDisplayResponse, StreamInboxResponse, TerminalRef,
    stream_inbox_display_response, stream_inbox_response,
};
use sigo_types::BoxFuture;
use sigo_types::id::{
    ApprovalRequestId, BotId, CoreId, EnvironmentId, ExplainerId, InboxCursorId, TerminalId,
};

use crate::bots::BotAvatarInfo;
use crate::error::{CallError, EnvironmentClientError};

use crate::{EnvironmentClient, EnvironmentInbox, InboxDisplayStream};

/// Pure domain representation of Environment-side Inbox marks (`read`, `snoozed`, `muted`, `pinned`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InboxMarkInfo {
    pub read: bool,
    pub snoozed_until: Option<u64>,
    pub reminded_at: Option<u64>,
    pub muted: bool,
    pub pinned: bool,
}

/// Pure domain representation of an active agent reply request (`AgentRequest`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxAgentRequestInfo {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub created_at: u64,
    pub turn: u64,
    pub blocked_at: u64,
}

/// One selectable option in an Inbox permission prompt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxPermissionOptionInfo {
    pub key: String,
    pub text: String,
}

/// Pure domain representation of an Inbox permission prompt (`InboxPermissionPrompt`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxPermissionPromptInfo {
    pub question: String,
    pub command: Option<String>,
    pub options: Vec<InboxPermissionOptionInfo>,
    pub escape: Option<String>,
}

/// Lifecycle state of an operation approval item in the Inbox.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OperationApprovalStateKind {
    Unspecified,
    Pending,
    Executing,
    Approved,
    Declined,
    Expired,
    Unavailable,
    OutcomeUnknown,
}

/// User decision for `InboxService/DecideOperationApproval`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OperationApprovalDecisionKind {
    Approve,
    Decline,
}

/// Explainer metadata attached to an operation approval, if any.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplainerOperationApprovalInfo {
    pub id: ExplainerId,
    pub version: u32,
    pub thumbnail: bool,
    pub workspace_name: Option<String>,
    pub member_count: Option<u32>,
}

/// Pure domain projection of an Inbox operation approval (`OperationApproval`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OperationApprovalInfo {
    pub id: ApprovalRequestId,
    pub origin: String,
    pub agent: String,
    pub environment_id: Option<EnvironmentId>,
    pub core_id: Option<CoreId>,
    pub terminal_id: Option<TerminalId>,
    pub action: String,
    pub target: String,
    pub created_at: u64,
    pub expires_at: u64,
    pub state: OperationApprovalStateKind,
    pub decided_by: Option<String>,
    pub explainer: Option<ExplainerOperationApprovalInfo>,
}

/// Pure domain projection of one Inbox agent entry from `InboxService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxEntryDetail {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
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
    pub parent_core_id: Option<CoreId>,
    pub parent_terminal_id: Option<TerminalId>,
    pub detached: bool,
    pub cwd: String,
    pub request: Option<InboxAgentRequestInfo>,
    pub mark: InboxMarkInfo,
    pub permission: Option<InboxPermissionPromptInfo>,
    pub loan: Option<InboxLoanInfo>,
}

/// The Bot that looks after a Lent terminal (ADR-0104).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxLoanInfo {
    pub bot_id: BotId,
    pub bot_name: String,
    pub avatar: BotAvatarInfo,
    /// The agent asked something and the Bot answers it.
    pub answering: bool,
}

/// Fallback terminal listed when no terminal on this computer has reported agent status yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxFallbackTerminalInfo {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub title: String,
}

/// Active Desktop handoff entry included in Inbox snapshots while the computer is away (`DP-051`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxHandoffInfo {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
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
    pub approvals: Vec<OperationApprovalInfo>,
}

/// Pure domain entry delivered by `InboxService/StreamInboxDisplay`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxDisplayEntryInfo {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub created_at: Option<u64>,
    pub group: String,
    pub state: String,
    pub title: String,
    pub agent: String,
    pub kind: String,
    pub cwd: String,
    pub progress: Option<u32>,
    pub since: Option<u64>,
    pub turn: u64,
    pub parent_core_id: Option<CoreId>,
    pub parent_terminal_id: Option<TerminalId>,
    pub detached: bool,
    pub mark: InboxMarkInfo,
}

/// Pure domain display snapshot delivered by `InboxService/StreamInboxDisplay`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InboxDisplaySnapshotInfo {
    pub saved_at: u64,
    pub entries: Vec<InboxDisplayEntryInfo>,
}

/// Typed live event emitted by `InboxService/StreamInboxDisplay`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxDisplayStreamEvent {
    Snapshot {
        cursor: Option<InboxCursorInfo>,
        snapshot: Box<InboxDisplaySnapshotInfo>,
    },
    Resumed {
        cursor: Option<InboxCursorInfo>,
    },
}

/// Resumable stream cursor for `InboxService/StreamInbox`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxCursorInfo {
    pub id: InboxCursorId,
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
        environment_id: EnvironmentId,
        core_id: CoreId,
        terminal_id: TerminalId,
    },
    Resumed {
        cursor: Option<InboxCursorInfo>,
    },
}

/// Server-streaming port for `InboxService/StreamInbox`. Shell projection tests supply
/// synthetic typed events without opening a channel.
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
    Unsnooze,
    Mute,
    Unmute,
    Pin,
    Unpin,
}

/// Identity fields required by `InboxService/MarkInbox`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxMarkTarget {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub created_at: Option<u64>,
    pub turn: u64,
    /// Canonical agent state (`"Needs you"`, `"In progress"`, `"Done"`, `"Idle"`, `"Error"`).
    pub state: String,
    pub since: Option<u64>,
}

/// Focused terminal target reported to `NotificationsService/ReportHandoffFocus`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffFocusTarget {
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

pub(crate) fn map_agent_state_label(raw: i32) -> &'static str {
    match AgentState::try_from(raw) {
        Ok(AgentState::NeedsYou) => "Needs you",
        Ok(AgentState::InProgress) => "In progress",
        Ok(AgentState::Done) => "Done",
        Ok(AgentState::Error) => "Error",
        // `Idle` and states this build does not know.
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
        // `Idle` and groups this build does not know.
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

fn parse_reference(
    reference: Option<TerminalRef>,
) -> Result<(EnvironmentId, CoreId, TerminalId), EnvironmentClientError> {
    let reference =
        reference.ok_or_else(|| CallError::invalid_response("Missing Inbox terminal reference"))?;
    Ok((
        reference.environment_id.parse()?,
        reference.core_id.parse()?,
        reference.terminal_id.parse()?,
    ))
}

fn parse_parent(
    parent: Option<TerminalRef>,
) -> Result<(Option<CoreId>, Option<TerminalId>), EnvironmentClientError> {
    match parent {
        Some(p) if !p.terminal_id.is_empty() => {
            Ok((Some(p.core_id.parse()?), Some(p.terminal_id.parse()?)))
        }
        _ => Ok((None, None)),
    }
}

fn map_agent_request(req: AgentRequest) -> Result<InboxAgentRequestInfo, EnvironmentClientError> {
    let (environment_id, core_id, terminal_id) = parse_reference(req.reference)?;
    Ok(InboxAgentRequestInfo {
        environment_id,
        core_id,
        terminal_id,
        created_at: req.created_at,
        turn: req.turn,
        blocked_at: req.blocked_at,
    })
}

fn map_permission_option(opt: InboxPermissionOption) -> InboxPermissionOptionInfo {
    InboxPermissionOptionInfo {
        key: opt.key,
        text: opt.text,
    }
}

fn map_permission_prompt(prompt: InboxPermissionPrompt) -> InboxPermissionPromptInfo {
    InboxPermissionPromptInfo {
        question: prompt.question,
        command: prompt.command,
        options: prompt
            .options
            .into_iter()
            .map(map_permission_option)
            .collect(),
        escape: prompt.escape,
    }
}

fn map_operation_approval_state(raw: i32) -> OperationApprovalStateKind {
    match OperationApprovalState::try_from(raw) {
        Ok(OperationApprovalState::Pending) => OperationApprovalStateKind::Pending,
        Ok(OperationApprovalState::Executing) => OperationApprovalStateKind::Executing,
        Ok(OperationApprovalState::Approved) => OperationApprovalStateKind::Approved,
        Ok(OperationApprovalState::Declined) => OperationApprovalStateKind::Declined,
        Ok(OperationApprovalState::Expired) => OperationApprovalStateKind::Expired,
        Ok(OperationApprovalState::Unavailable) => OperationApprovalStateKind::Unavailable,
        Ok(OperationApprovalState::OutcomeUnknown) => OperationApprovalStateKind::OutcomeUnknown,
        _ => OperationApprovalStateKind::Unspecified,
    }
}

fn map_explainer_approval(
    exp: ExplainerOperationApproval,
) -> Result<ExplainerOperationApprovalInfo, EnvironmentClientError> {
    Ok(ExplainerOperationApprovalInfo {
        id: exp.id.parse()?,
        version: exp.version,
        thumbnail: exp.thumbnail,
        workspace_name: exp.workspace_name,
        member_count: exp.member_count,
    })
}

pub(crate) fn map_operation_approval(
    approval: OperationApproval,
) -> Result<OperationApprovalInfo, EnvironmentClientError> {
    let (environment_id, core_id, terminal_id) = match approval.terminal {
        Some(r) => (
            Some(r.environment_id.parse()?),
            Some(r.core_id.parse()?),
            Some(r.terminal_id.parse()?),
        ),
        None => (None, None, None),
    };
    Ok(OperationApprovalInfo {
        id: approval.id.parse()?,
        origin: approval.origin,
        agent: approval.agent,
        environment_id,
        core_id,
        terminal_id,
        action: approval.action,
        target: approval.target,
        created_at: approval.created_at,
        expires_at: approval.expires_at,
        state: map_operation_approval_state(approval.state),
        decided_by: approval.has_decided_by.then_some(approval.decided_by),
        explainer: approval.explainer.map(map_explainer_approval).transpose()?,
    })
}

pub(crate) fn build_decide_operation_approval_request(
    request_id: &ApprovalRequestId,
    decision: OperationApprovalDecisionKind,
) -> DecideOperationApprovalRequest {
    let proto_decision = match decision {
        OperationApprovalDecisionKind::Approve => OperationApprovalDecision::Approve,
        OperationApprovalDecisionKind::Decline => OperationApprovalDecision::Decline,
    };
    DecideOperationApprovalRequest {
        request_id: request_id.to_string(),
        decision: proto_decision as i32,
    }
}

pub(crate) fn map_decide_operation_approval_response(
    resp: DecideOperationApprovalResponse,
) -> Result<OperationApprovalInfo, EnvironmentClientError> {
    resp.approval
        .map(map_operation_approval)
        .transpose()?
        .ok_or_else(|| {
            EnvironmentClientError::Call(CallError::invalid_response(String::from(
                "DecideOperationApproval returned empty approval",
            )))
        })
}

pub(crate) fn map_inbox_entry_detail(
    entry: InboxEntry,
) -> Result<InboxEntryDetail, EnvironmentClientError> {
    let (environment_id, core_id, terminal_id) = parse_reference(entry.reference)?;
    let (parent_core_id, parent_terminal_id) = parse_parent(entry.parent)?;
    Ok(InboxEntryDetail {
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
        request: entry.request.map(map_agent_request).transpose()?,
        mark: map_mark(entry.mark),
        permission: entry.permission.map(map_permission_prompt),
        loan: entry
            .loan
            .map(|loan| {
                let bot = loan
                    .assignee
                    .and_then(sigo_protocol::terminals::v1::LocalTaskAssignee::into_bot)
                    .ok_or_else(|| {
                        CallError::invalid_response("A Lent terminal needs a Bot Assignee.")
                    })?;
                Ok::<_, EnvironmentClientError>(InboxLoanInfo {
                    bot_id: bot.id.parse()?,
                    bot_name: bot.name,
                    avatar: BotAvatarInfo {
                        seed: loan.avatar_seed,
                        tone: loan.avatar_tone,
                    },
                    answering: loan.answering,
                })
            })
            .transpose()?,
    })
}

fn map_fallback(
    item: InboxFallbackTerminal,
) -> Result<InboxFallbackTerminalInfo, EnvironmentClientError> {
    let (environment_id, core_id, terminal_id) = parse_reference(item.reference)?;
    Ok(InboxFallbackTerminalInfo {
        environment_id,
        core_id,
        terminal_id,
        title: item.title,
    })
}

fn map_handoff(h: InboxHandoff) -> Result<InboxHandoffInfo, EnvironmentClientError> {
    let (environment_id, core_id, terminal_id) = parse_reference(h.reference)?;
    Ok(InboxHandoffInfo {
        environment_id,
        core_id,
        terminal_id,
        title: h.title,
        left_at: h.left_at,
        expires_at: h.expires_at,
    })
}

pub(crate) fn map_inbox_snapshot(
    snap: InboxSnapshot,
) -> Result<InboxSnapshotInfo, EnvironmentClientError> {
    Ok(InboxSnapshotInfo {
        entries: snap
            .entries
            .into_iter()
            .map(map_inbox_entry_detail)
            .collect::<Result<_, _>>()?,
        has_fallback: snap.has_fallback,
        fallback: snap
            .fallback
            .into_iter()
            .map(map_fallback)
            .collect::<Result<_, _>>()?,
        handoff: snap.handoff.map(map_handoff).transpose()?,
        approvals: snap
            .approvals
            .into_iter()
            .map(map_operation_approval)
            .collect::<Result<_, _>>()?,
    })
}

fn map_inbox_display_entry(
    entry: InboxDisplayEntry,
) -> Result<InboxDisplayEntryInfo, EnvironmentClientError> {
    let (environment_id, core_id, terminal_id) = parse_reference(entry.reference)?;
    let (parent_core_id, parent_terminal_id) = parse_parent(entry.parent)?;
    Ok(InboxDisplayEntryInfo {
        environment_id,
        core_id,
        terminal_id,
        created_at: entry.has_created_at.then_some(entry.created_at),
        group: map_inbox_group_label(entry.group).to_owned(),
        state: map_agent_state_label(entry.state).to_owned(),
        title: entry.title,
        agent: entry.agent,
        kind: entry.kind,
        cwd: entry.cwd,
        progress: entry.has_progress.then_some(entry.progress),
        since: entry.has_since.then_some(entry.since),
        turn: entry.turn,
        parent_core_id,
        parent_terminal_id,
        detached: entry.detached,
        mark: map_mark(entry.mark),
    })
}

fn map_inbox_display_snapshot(
    snap: InboxDisplaySnapshot,
) -> Result<InboxDisplaySnapshotInfo, EnvironmentClientError> {
    Ok(InboxDisplaySnapshotInfo {
        saved_at: snap.saved_at,
        entries: snap
            .entries
            .into_iter()
            .map(map_inbox_display_entry)
            .collect::<Result<_, _>>()?,
    })
}

pub(crate) fn build_stream_inbox_display_request(
    resume_cursor: Option<InboxCursorInfo>,
) -> StreamInboxDisplayRequest {
    StreamInboxDisplayRequest {
        resume_cursor: to_proto_inbox_cursor(resume_cursor),
    }
}

pub(crate) fn map_stream_inbox_display_response(
    resp: StreamInboxDisplayResponse,
) -> Result<Option<InboxDisplayStreamEvent>, EnvironmentClientError> {
    let cursor = resp
        .cursor
        .map(|c| {
            Ok::<_, EnvironmentClientError>(InboxCursorInfo {
                id: c.id.parse()?,
                seq: c.seq,
            })
        })
        .transpose()?;
    let Some(event) = resp.event else {
        return Ok(None);
    };
    Ok(match event {
        stream_inbox_display_response::Event::Snapshot(snap) => {
            Some(InboxDisplayStreamEvent::Snapshot {
                cursor,
                snapshot: Box::new(map_inbox_display_snapshot(snap)?),
            })
        }
        stream_inbox_display_response::Event::Resumed(_) => {
            Some(InboxDisplayStreamEvent::Resumed { cursor })
        }
    })
}

pub(crate) fn map_get_inbox_response(
    resp: GetInboxResponse,
) -> Result<InboxSnapshotInfo, EnvironmentClientError> {
    Ok(resp
        .inbox
        .map(map_inbox_snapshot)
        .transpose()?
        .unwrap_or_default())
}

pub(crate) fn to_proto_inbox_cursor(cursor: Option<InboxCursorInfo>) -> Option<InboxCursor> {
    cursor.map(|c| InboxCursor {
        id: c.id.into_inner(),
        seq: c.seq,
    })
}

pub(crate) fn map_stream_inbox_response(
    resp: StreamInboxResponse,
) -> Result<Option<InboxStreamEvent>, EnvironmentClientError> {
    let cursor = resp
        .cursor
        .map(|c| {
            Ok::<_, EnvironmentClientError>(InboxCursorInfo {
                id: c.id.parse()?,
                seq: c.seq,
            })
        })
        .transpose()?;
    let Some(event) = resp.event else {
        return Ok(None);
    };
    Ok(match event {
        stream_inbox_response::Event::Snapshot(snap) => Some(InboxStreamEvent::Snapshot {
            cursor,
            snapshot: Box::new(map_inbox_snapshot(snap)?),
        }),
        stream_inbox_response::Event::Entry(entry) => Some(InboxStreamEvent::Entry {
            cursor,
            entry: Box::new(map_inbox_entry_detail(entry)?),
        }),
        stream_inbox_response::Event::Removed(removed) => {
            let (environment_id, core_id, terminal_id) = parse_reference(removed.reference)?;
            Some(InboxStreamEvent::Removed {
                cursor,
                environment_id,
                core_id,
                terminal_id,
            })
        }
        stream_inbox_response::Event::Resumed(_) => Some(InboxStreamEvent::Resumed { cursor }),
    })
}

pub(crate) fn build_mark_inbox_request(
    action: InboxMarkActionKind,
    target: InboxMarkTarget,
) -> MarkInboxRequest {
    let proto_action = match action {
        InboxMarkActionKind::Read => InboxMarkAction::Read,
        InboxMarkActionKind::Unread => InboxMarkAction::Unread,
        InboxMarkActionKind::Snooze => InboxMarkAction::Snooze,
        InboxMarkActionKind::Unsnooze => InboxMarkAction::Unsnooze,
        InboxMarkActionKind::Mute => InboxMarkAction::Mute,
        InboxMarkActionKind::Unmute => InboxMarkAction::Unmute,
        InboxMarkActionKind::Pin => InboxMarkAction::Pin,
        InboxMarkActionKind::Unpin => InboxMarkAction::Unpin,
    };
    MarkInboxRequest {
        action: proto_action as i32,
        entry: Some(sigo_protocol::terminals::v1::InboxEntryIdentity {
            reference: Some(TerminalRef {
                environment_id: target.environment_id.into_inner(),
                core_id: target.core_id.into_inner(),
                terminal_id: target.terminal_id.into_inner(),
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
            core_id: t.core_id.into_inner(),
            terminal_id: t.terminal_id.into_inner(),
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

impl EnvironmentClient {
    /// Executes `InboxService/GetInbox` (retries once after silent reconnect on drop).
    pub async fn get_inbox(&self) -> Result<EnvironmentInbox, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.get_inbox(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `InboxService/GetInbox` returning the full snapshot (marks, parent refs, fallback, handoff).
    pub async fn get_inbox_snapshot(&self) -> Result<InboxSnapshotInfo, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.get_inbox_snapshot(options.rpc_timeout).await })
        })
        .await
    }

    /// Opens an `InboxService/StreamInbox` server stream (retries once after silent reconnect).
    pub async fn stream_inbox(
        &self,
        resume_cursor: Option<InboxCursorInfo>,
    ) -> Result<Box<dyn InboxStreamPort>, EnvironmentClientError> {
        self.call_replayable(move |conn, options| {
            let resume_cursor = resume_cursor.clone();
            Box::pin(async move { conn.stream_inbox(resume_cursor, options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `InboxService/MarkInbox` (`read`, `unread`, `snooze`, `mute`, `unmute`, `pin`, `unpin`).
    pub async fn mark_inbox(
        &self,
        action: InboxMarkActionKind,
        target: InboxMarkTarget,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_replayable(move |conn, options| {
            let target = target.clone();
            Box::pin(async move { conn.mark_inbox(action, target, options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `InboxService/DecideOperationApproval` (`approve` or `decline`).
    pub async fn decide_operation_approval(
        &self,
        request_id: &ApprovalRequestId,
        decision: OperationApprovalDecisionKind,
    ) -> Result<OperationApprovalInfo, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.decide_operation_approval(request_id, decision, self.rpc_timeout())
                .await
        })
        .await
    }

    /// Opens an `InboxService/StreamInboxDisplay` server stream.
    pub async fn stream_inbox_display(
        &self,
        resume_cursor: Option<InboxCursorInfo>,
    ) -> Result<InboxDisplayStream, EnvironmentClientError> {
        self.call_replayable(move |conn, options| {
            let resume_cursor = resume_cursor.clone();
            Box::pin(async move {
                conn.stream_inbox_display(resume_cursor, options.rpc_timeout)
                    .await
            })
        })
        .await
    }

    /// Executes `NotificationsService/ReportHandoffFocus` (Local owner only, `DP-051`).
    pub async fn report_handoff_focus(
        &self,
        target: Option<HandoffFocusTarget>,
        since_ms: u64,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_replayable(move |conn, options| {
            let target = target.clone();
            Box::pin(async move {
                conn.report_handoff_focus(target, since_ms, options.rpc_timeout)
                    .await
            })
        })
        .await
    }

    /// Executes `NotificationsService/ReportHandoffPresence` (Local owner only, `DP-051`).
    pub async fn report_handoff_presence(
        &self,
        away: bool,
        at_ms: u64,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_replayable(move |conn, options| {
            Box::pin(async move {
                conn.report_handoff_presence(away, at_ms, options.rpc_timeout)
                    .await
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translates_inbox_snapshot_marks_parent_and_handoff() {
        let proto = InboxSnapshot {
            entries: vec![InboxEntry {
                loan: None,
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

        let mapped = map_inbox_snapshot(proto).unwrap();
        assert_eq!(mapped.entries.len(), 1);
        let entry = &mapped.entries[0];
        assert_eq!(entry.group, "Needs you");
        assert_eq!(entry.state, "Needs you");
        assert_eq!(
            entry.parent_terminal_id.as_ref().map(TerminalId::as_str),
            Some("t1")
        );
        assert!(entry.mark.pinned);
        assert!(!entry.mark.read);

        let handoff = mapped.handoff.expect("handoff mapped");
        assert_eq!(handoff.terminal_id.as_str(), "t7");
        assert_eq!(handoff.title, "handoff-probe");
        assert_eq!(handoff.expires_at - handoff.left_at, 7_200_000);
    }

    #[test]
    fn builds_handoff_focus_and_presence_requests() {
        let focus_req = build_report_handoff_focus_request(
            Some(HandoffFocusTarget {
                core_id: CoreId::from_static("c1"),
                terminal_id: TerminalId::from_static("t7"),
            }),
            42_000,
        );
        assert_eq!(focus_req.since, 42_000);
        assert_eq!(focus_req.terminal.as_ref().unwrap().terminal_id, "t7");

        let presence_req = build_report_handoff_presence_request(true, 73_000);
        assert!(presence_req.away);
        assert_eq!(presence_req.at, 73_000);
    }

    #[test]
    fn translates_request_permission_approvals_decide_and_display_stream() {
        let proto = InboxSnapshot {
            entries: vec![InboxEntry {
                loan: None,
                reference: Some(TerminalRef {
                    environment_id: String::from("env-1"),
                    core_id: String::from("core-1"),
                    terminal_id: String::from("t2"),
                }),
                has_created_at: true,
                created_at: 100,
                group: InboxGroup::NeedsYou as i32,
                state: AgentState::NeedsYou as i32,
                title: String::from("Approve command"),
                agent: String::from("claude"),
                kind: String::from("permission"),
                has_message: true,
                message: String::from("Run cargo test?"),
                has_progress: false,
                progress: 0,
                has_since: true,
                since: 5_000,
                turn: 4,
                parent: None,
                detached: false,
                cwd: String::from("/repo"),
                request: Some(AgentRequest {
                    reference: Some(TerminalRef {
                        environment_id: String::from("env-1"),
                        core_id: String::from("core-1"),
                        terminal_id: String::from("t2"),
                    }),
                    created_at: 100,
                    turn: 4,
                    blocked_at: 5_000,
                }),
                mark: None,
                permission: Some(InboxPermissionPrompt {
                    question: String::from("Allow bash command?"),
                    command: Some(String::from("cargo test")),
                    options: vec![
                        InboxPermissionOption {
                            key: String::from("1"),
                            text: String::from("Yes"),
                        },
                        InboxPermissionOption {
                            key: String::from("2"),
                            text: String::from("No"),
                        },
                    ],
                    escape: Some(String::from("Esc")),
                }),
            }],
            has_fallback: false,
            fallback: vec![],
            handoff: None,
            approvals: vec![OperationApproval {
                id: String::from("op-1"),
                origin: String::from("explainer"),
                agent: String::from("claude"),
                terminal: Some(TerminalRef {
                    environment_id: String::from("env-1"),
                    core_id: String::from("core-1"),
                    terminal_id: String::from("t2"),
                }),
                action: String::from("share"),
                target: String::from("exp-9"),
                created_at: 1_000,
                expires_at: 9_000,
                state: OperationApprovalState::Pending as i32,
                has_decided_by: false,
                decided_by: String::new(),
                explainer: Some(ExplainerOperationApproval {
                    id: String::from("exp-9"),
                    version: 2,
                    thumbnail: true,
                    workspace_name: Some(String::from("Team")),
                    member_count: Some(5),
                }),
            }],
        };

        let mapped = map_inbox_snapshot(proto).unwrap();
        let entry = &mapped.entries[0];
        let req = entry.request.as_ref().expect("request mapped");
        assert_eq!(req.terminal_id.as_str(), "t2");
        assert_eq!(req.turn, 4);
        assert_eq!(req.blocked_at, 5_000);

        let perm = entry.permission.as_ref().expect("permission mapped");
        assert_eq!(perm.question, "Allow bash command?");
        assert_eq!(perm.command.as_deref(), Some("cargo test"));
        assert_eq!(perm.options.len(), 2);
        assert_eq!(perm.escape.as_deref(), Some("Esc"));

        assert_eq!(mapped.approvals.len(), 1);
        let appr = &mapped.approvals[0];
        assert_eq!(appr.id.as_str(), "op-1");
        assert_eq!(appr.state, OperationApprovalStateKind::Pending);
        let exp = appr.explainer.as_ref().expect("explainer mapped");
        assert_eq!(exp.workspace_name.as_deref(), Some("Team"));
        assert_eq!(exp.member_count, Some(5));

        let decide_req = build_decide_operation_approval_request(
            &ApprovalRequestId::from_static("op-1"),
            OperationApprovalDecisionKind::Decline,
        );
        assert_eq!(decide_req.request_id, "op-1");
        assert_eq!(
            decide_req.decision,
            OperationApprovalDecision::Decline as i32
        );

        let display_resp = StreamInboxDisplayResponse {
            cursor: Some(InboxCursor {
                id: String::from("d1"),
                seq: 3,
            }),
            event: Some(stream_inbox_display_response::Event::Snapshot(
                InboxDisplaySnapshot {
                    saved_at: 77_000,
                    entries: vec![InboxDisplayEntry {
                        reference: Some(TerminalRef {
                            environment_id: String::from("env-1"),
                            core_id: String::from("core-1"),
                            terminal_id: String::from("t2"),
                        }),
                        has_created_at: true,
                        created_at: 100,
                        group: InboxGroup::InProgress as i32,
                        state: AgentState::InProgress as i32,
                        title: String::from("Running"),
                        agent: String::from("codex"),
                        kind: String::from("work"),
                        cwd: String::from("/repo"),
                        has_progress: true,
                        progress: 50,
                        has_since: true,
                        since: 6_000,
                        turn: 2,
                        parent: None,
                        detached: false,
                        mark: None,
                    }],
                },
            )),
        };
        match map_stream_inbox_display_response(display_resp)
            .unwrap()
            .expect("display event mapped")
        {
            InboxDisplayStreamEvent::Snapshot { cursor, snapshot } => {
                assert_eq!(cursor.unwrap().seq, 3);
                assert_eq!(snapshot.saved_at, 77_000);
                assert_eq!(snapshot.entries[0].progress, Some(50));
                assert_eq!(snapshot.entries[0].state, "In progress");
            }
            other @ InboxDisplayStreamEvent::Resumed { .. } => {
                panic!("expected Snapshot, got {other:?}")
            }
        }
    }
}
