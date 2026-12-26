//! Protobuf/domain conversions for Inbox DTOs and Operation Approvals.

use sigo_protocol::terminals::v1::{
    AgentRequest, InboxAgentSummary, InboxControlHolder, InboxControlHolderKind,
    InboxEntry as ProtoInboxEntry, InboxEntryIdentity as ProtoInboxEntryIdentity,
    InboxFallbackTerminal, InboxHandlerInfo, InboxHandoff as ProtoInboxHandoff,
    InboxLoan as ProtoInboxLoan, InboxMark as ProtoInboxMark, InboxRequestStatus, InboxSnapshot,
    OperationApproval as ProtoOperationApproval, TerminalRef,
};

use crate::approvals::OperationApproval;
use crate::inbox::{
    AgentState, InboxEntry, InboxGroup, InboxMark, InboxRequest, InboxResolution, ProjectedInbox,
    TerminalInbox, TerminalReference,
};
use crate::marks::InboxEntryIdentity;

pub(crate) fn ref_to_proto(reference: &TerminalReference) -> TerminalRef {
    TerminalRef {
        environment_id: reference.environment_id.to_string(),
        core_id: reference.core_id.to_string(),
        terminal_id: reference.address.to_string(),
    }
}

pub(crate) fn ref_from_proto(proto: TerminalRef) -> Option<TerminalReference> {
    TerminalReference::try_new(proto.environment_id, proto.core_id, proto.terminal_id)
}

pub fn entry_to_proto(entry: &InboxEntry) -> sigo_protocol::terminals::v1::AgentEntry {
    use sigo_protocol::terminals::v1::{AgentEntry, AgentRequest};

    AgentEntry {
        reference: Some(ref_to_proto(&entry.reference)),
        has_created_at: entry.created_at.is_some(),
        created_at: entry.created_at.unwrap_or(0),
        group: entry.group.to_proto(),
        state: entry.state.map_or(0, AgentState::to_proto),
        title: entry.title.clone(),
        agent: entry.agent.clone().unwrap_or_default(),
        kind: entry.kind.clone().unwrap_or_default(),
        has_message: entry.message.is_some(),
        message: entry.message.clone().unwrap_or_default(),
        has_progress: entry.progress.is_some(),
        progress: entry.progress.unwrap_or(0),
        has_since: entry.since.is_some(),
        since: entry.since.unwrap_or(0),
        turn: entry.turn,
        parent: entry.parent.as_ref().map(ref_to_proto),
        detached: entry.detached,
        cwd: entry.cwd.clone().unwrap_or_default(),
        request: entry.request.as_ref().map(|r| AgentRequest {
            reference: Some(ref_to_proto(&r.reference)),
            created_at: r.created_at,
            turn: r.turn,
            blocked_at: r.blocked_at,
        }),
        pinned: entry.mark.pinned,
    }
}

/// Converts a Protobuf `sigo.terminals.v1.AgentEntry` back into an `InboxEntry`.
pub fn entry_from_proto(proto: sigo_protocol::terminals::v1::AgentEntry) -> Option<InboxEntry> {
    let pref = proto.reference?;
    let reference = ref_from_proto(pref)?;
    let state = AgentState::from_proto(proto.state);
    let group = InboxGroup::from_proto(proto.group).unwrap_or(InboxGroup::Idle);
    let parent = match proto.parent {
        Some(p) => Some(ref_from_proto(p)?),
        None => None,
    };
    let request = proto.request.and_then(|r| {
        let rref = r.reference?;
        let reference = ref_from_proto(rref)?;
        Some(InboxRequest {
            reference,
            created_at: r.created_at,
            turn: r.turn,
            blocked_at: r.blocked_at,
        })
    });
    Some(InboxEntry {
        reference,
        created_at: proto.has_created_at.then_some(proto.created_at),
        group,
        state,
        title: proto.title,
        agent: (!proto.agent.is_empty()).then_some(proto.agent),
        kind: (!proto.kind.is_empty()).then_some(proto.kind),
        message: proto.has_message.then_some(proto.message),
        progress: proto.has_progress.then_some(proto.progress),
        since: proto.has_since.then_some(proto.since),
        turn: proto.turn,
        parent,
        detached: proto.detached,
        cwd: (!proto.cwd.is_empty()).then_some(proto.cwd),
        request,
        mark: InboxMark {
            read: group == InboxGroup::Idle,
            snoozed_until: None,
            reminded_at: None,
            muted: false,
            pinned: proto.pinned,
        },
        permission: None,
        loan: None,
    })
}

/// Converts a domain `InboxEntry` to `sigo.terminals.v1.InboxEntry`.
pub(crate) fn inbox_entry_to_proto(entry: &InboxEntry) -> ProtoInboxEntry {
    ProtoInboxEntry {
        reference: Some(ref_to_proto(&entry.reference)),
        has_created_at: entry.created_at.is_some(),
        created_at: entry.created_at.unwrap_or(0),
        group: entry.group.to_proto(),
        state: entry.state.map_or(0, AgentState::to_proto),
        title: entry.title.clone(),
        agent: entry.agent.clone().unwrap_or_default(),
        kind: entry.kind.clone().unwrap_or_default(),
        has_message: entry.message.is_some(),
        message: entry.message.clone().unwrap_or_default(),
        has_progress: entry.progress.is_some(),
        progress: entry.progress.unwrap_or(0),
        has_since: entry.since.is_some(),
        since: entry.since.unwrap_or(0),
        turn: entry.turn,
        parent: entry.parent.as_ref().map(ref_to_proto),
        detached: entry.detached,
        cwd: entry.cwd.clone().unwrap_or_default(),
        request: entry.request.as_ref().map(|r| AgentRequest {
            reference: Some(ref_to_proto(&r.reference)),
            created_at: r.created_at,
            turn: r.turn,
            blocked_at: r.blocked_at,
        }),
        permission: entry.permission.as_ref().map(|p| {
            sigo_protocol::terminals::v1::InboxPermissionPrompt {
                question: p.question.clone(),
                command: p.command.clone(),
                options: p
                    .options
                    .iter()
                    .map(|o| sigo_protocol::terminals::v1::InboxPermissionOption {
                        key: o.key.clone(),
                        text: o.text.clone(),
                    })
                    .collect(),
                escape: p.escape.clone(),
            }
        }),
        mark: Some(ProtoInboxMark {
            read: entry.mark.read,
            has_snoozed_until: entry.mark.snoozed_until.is_some(),
            snoozed_until: entry.mark.snoozed_until.unwrap_or(0),
            has_reminded_at: entry.mark.reminded_at.is_some(),
            reminded_at: entry.mark.reminded_at.unwrap_or(0),
            muted: entry.mark.muted,
            pinned: entry.mark.pinned,
        }),
        loan: entry.loan.as_ref().map(|loan| ProtoInboxLoan {
            bot_id: loan.bot_id.clone(),
            bot_name: loan.bot_name.clone(),
            avatar_seed: loan.avatar_seed,
            avatar_tone: loan.avatar_tone,
            task_id: loan.task_id.clone(),
            since: loan.since,
            answering: loan.answering,
        }),
    }
}

pub(crate) fn operation_approval_to_proto(approval: &OperationApproval) -> ProtoOperationApproval {
    ProtoOperationApproval {
        id: approval.id.clone(),
        origin: approval.origin.clone(),
        agent: approval.agent.clone(),
        terminal: Some(ref_to_proto(&approval.terminal)),
        action: approval.action.clone(),
        target: approval.target.clone(),
        created_at: u64::try_from(approval.created_at.0).unwrap_or(0),
        expires_at: u64::try_from(approval.expires_at.0).unwrap_or(0),
        state: approval.state.to_proto(),
        has_decided_by: approval.decided_by.is_some(),
        decided_by: approval.decided_by.clone().unwrap_or_default(),
        explainer: approval.explainer.as_ref().map(|target| {
            sigo_protocol::terminals::v1::ExplainerOperationApproval {
                id: target.id.clone(),
                version: target.version,
                thumbnail: target.thumbnail,
                workspace_name: target.workspace_name.clone(),
                member_count: target.member_count,
            }
        }),
    }
}

/// Converts a domain `TerminalInbox` to `sigo.terminals.v1.InboxSnapshot`.
pub(crate) fn inbox_to_proto(inbox: &TerminalInbox) -> InboxSnapshot {
    let entries = inbox.entries.iter().map(inbox_entry_to_proto).collect();
    let (has_fallback, fallback) = match &inbox.fallback {
        Some(list) => (
            true,
            list.iter()
                .map(|item| InboxFallbackTerminal {
                    reference: Some(ref_to_proto(&item.reference)),
                    title: item.title.clone(),
                })
                .collect(),
        ),
        None => (false, Vec::new()),
    };
    InboxSnapshot {
        entries,
        has_fallback,
        fallback,
        handoff: inbox.handoff.as_ref().map(|h| ProtoInboxHandoff {
            reference: Some(ref_to_proto(&h.reference)),
            title: h.title.clone(),
            left_at: h.left_at,
            expires_at: h.expires_at,
        }),
        approvals: inbox
            .approvals
            .iter()
            .map(operation_approval_to_proto)
            .collect(),
    }
}

pub(crate) fn identity_from_proto(proto: ProtoInboxEntryIdentity) -> Option<InboxEntryIdentity> {
    let pref = proto.reference?;
    if pref.environment_id.is_empty() || pref.core_id.is_empty() || pref.terminal_id.is_empty() {
        return None;
    }
    Some(InboxEntryIdentity {
        reference: ref_from_proto(pref)?,
        created_at: proto.has_created_at.then_some(proto.created_at),
        turn: proto.turn,
        state: AgentState::from_proto(proto.state),
        since: proto.has_since.then_some(proto.since),
    })
}
pub(crate) fn request_from_proto(proto: AgentRequest) -> Option<InboxRequest> {
    let pref = proto.reference?;
    if pref.environment_id.is_empty() || pref.core_id.is_empty() || pref.terminal_id.is_empty() {
        return None;
    }
    Some(InboxRequest {
        reference: ref_from_proto(pref)?,
        created_at: proto.created_at,
        turn: proto.turn,
        blocked_at: proto.blocked_at,
    })
}

pub(crate) fn agent_summary_of(
    projected: &ProjectedInbox,
    reference: &TerminalReference,
) -> Option<InboxAgentSummary> {
    let entry = projected
        .inbox
        .entries
        .iter()
        .find(|candidate| candidate.reference == *reference)?;
    Some(InboxAgentSummary {
        state: entry.state.map_or(0, AgentState::to_proto),
        title: entry.title.clone(),
        has_since: entry.since.is_some(),
        since: entry.since.unwrap_or(0),
    })
}
fn holder_to_proto(holder: &crate::handler::HandlerHolder) -> InboxControlHolder {
    match holder {
        crate::handler::HandlerHolder::Computer => InboxControlHolder {
            kind: InboxControlHolderKind::Environment as i32,
            has_name: false,
            name: String::new(),
        },
        crate::handler::HandlerHolder::Device { name } => InboxControlHolder {
            kind: InboxControlHolderKind::Device as i32,
            has_name: name.is_some(),
            name: name.clone().unwrap_or_default(),
        },
        crate::handler::HandlerHolder::Bot { name } => InboxControlHolder {
            kind: InboxControlHolderKind::Bot as i32,
            has_name: true,
            name: name.clone(),
        },
    }
}

pub(crate) fn handler_to_proto(record: &crate::handler::InboxHandlerRecord) -> InboxHandlerInfo {
    InboxHandlerInfo {
        holder: Some(holder_to_proto(&record.holder)),
        at: record.at,
        input: record.input.clone(),
    }
}

pub(crate) fn resolution_to_stale_status(
    resolution: &InboxResolution,
) -> Option<InboxRequestStatus> {
    match resolution {
        InboxResolution::Handled => Some(InboxRequestStatus::Handled),
        InboxResolution::Superseded => Some(InboxRequestStatus::Superseded),
        InboxResolution::Unverifiable => Some(InboxRequestStatus::Unverifiable),
        InboxResolution::TerminalUnavailable => Some(InboxRequestStatus::TerminalUnavailable),
        InboxResolution::Current(_) | InboxResolution::CoreUnavailable => None,
    }
}
