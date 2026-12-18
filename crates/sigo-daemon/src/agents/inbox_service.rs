//! `InboxService` Protobuf RPC handlers (`GetInbox`, `StreamInbox`, `MarkInbox`, `PreviewInbox`,
//! `ReplyInbox`, `StreamInboxDisplay`), replay cursor rings, entry diffing, `herdr.seen`/
//! `herdr.pinned` core label updates, and early-subscribe server push streams
//! (ADR-0007, ADR-0014, ADR-0066, ADR-0072).

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use herdr_client::labels::{
    is_pinned, mark_unread_patch, parse_seen_turn, pin_label_patch, seen_label_patch,
    should_write_seen,
};
use herdr_client::session::CoreRpcCallOptions;
use herdr_client::types::{
    KeysResult, METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult, TerminalKeysParams,
    TerminalReadParams, TerminalSendParams, TerminalState,
};
use prost::Message;
use sigo_channel::mux_frames::StreamPriority;
use sigo_channel::rpc::{
    RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, ServerPushStream, StatusCode,
    Trailer,
};
use sigo_protocol::terminals::v1::{
    AgentRequest, AgentTerminalRef, DecideOperationApprovalRequest,
    DecideOperationApprovalResponse, GetInboxRequest, GetInboxResponse, InboxAgentSummary,
    InboxControlHolder, InboxControlHolderKind, InboxCursor, InboxDisplayEntry,
    InboxDisplaySnapshot, InboxEntry as ProtoInboxEntry,
    InboxEntryIdentity as ProtoInboxEntryIdentity, InboxFallbackTerminal, InboxHandlerInfo,
    InboxHandoff as ProtoInboxHandoff, InboxMark as ProtoInboxMark,
    InboxMarkAction as ProtoInboxMarkAction, InboxPermissionOption as ProtoInboxPermissionOption,
    InboxPermissionPrompt as ProtoInboxPermissionPrompt, InboxQuickReplyInput,
    InboxQuickReplyInputKind, InboxRemoved, InboxRequestStatus, InboxResumed, InboxSnapshot,
    MarkInboxRequest, MarkInboxResponse, OperationApproval as ProtoOperationApproval,
    OperationApprovalDecision as ProtoOperationApprovalDecision, PreviewInboxRequest,
    PreviewInboxResponse, ReplyInboxRequest, ReplyInboxResponse, StreamInboxDisplayRequest,
    StreamInboxDisplayResponse, StreamInboxRequest, StreamInboxResponse,
    stream_inbox_display_response, stream_inbox_response,
};
use sigo_protocol::{
    DOMAIN_CODE_CONTROL_DENIED, DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_INVALID_REQUEST,
    DOMAIN_CODE_OUTCOME_UNKNOWN, DOMAIN_CODE_REQUEST_UNAVAILABLE, DOMAIN_CODE_SESSION_ENDED,
    DOMAIN_CODE_SESSION_REQUIRED, METHOD_INBOX_DECIDE_OPERATION_APPROVAL, METHOD_INBOX_GET,
    METHOD_INBOX_MARK, METHOD_INBOX_PREVIEW, METHOD_INBOX_REPLY, METHOD_INBOX_STREAM,
    METHOD_INBOX_STREAM_DISPLAY,
};
use sigo_records::records::ControlHolder;
use tokio::sync::{Mutex, watch};
use uuid::Uuid;

use crate::access::{AccessManager, SessionCaller};
use crate::agents::inbox::{
    AgentState, InboxEntry, InboxGroup, InboxPermissionOption, InboxPermissionPrompt, InboxRequest,
    InboxResolution, ProjectedInbox, TerminalInbox, TerminalReference, inbox_group_of,
};
use crate::agents::inbox_store::{InboxEntryIdentity, InboxMarksStore, PersistedMarkAction};
use crate::agents::projection::{
    ANSWER_KEY_PAUSE_MS, AgentProjectionManager, is_valid_quick_reply_key,
    is_valid_quick_reply_keys, is_valid_quick_reply_text,
};
use crate::conversations::adapter::{
    ChatAdapterRegistry, ScreenState, permission_entry_allows_key,
};
use crate::notifications::NotificationsManager;
use crate::notifications::handoff::DesktopHandoffTracker;
use crate::operation_approvals::{
    ApprovalAuthority, OperationApproval, OperationApprovalDecision, OperationApprovals,
};
use crate::peer::PeerCredentials;
use crate::rpc_server::DaemonRpcState;

const CHECKPOINT_COUNT: usize = 64;
const CHECKPOINT_BYTES: usize = 2 * 1024 * 1024;
const MAX_INBOX_FRAME_BYTES: usize = 4 * 1024 * 1024;
const CORE_LABEL_TIMEOUT: Duration = Duration::from_secs(15);
const QUICK_REPLY_TIMEOUT: Duration = Duration::from_secs(15);
const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(10);
const SCREEN_PERMISSION_READ_TIMEOUT: Duration = Duration::from_secs(2);
const SCREEN_PERMISSION_RETRY_INTERVAL: Duration = Duration::from_millis(300);
const QUICK_REPLY_TAIL_LINES: usize = 12;
const MAX_HANDLER_RECORDS: usize = 512;
const MAX_DISPLAY_ENTRIES: usize = 50;
const MAX_DISPLAY_BYTES: usize = 32 * 1024 - 256;
const MAX_DISPLAY_LABEL_CHARS: usize = 120;

#[derive(Debug, Clone)]
struct Checkpoint {
    seq: u64,
    inbox: TerminalInbox,
    bytes: usize,
}

/// Bounded checkpoint ring shared by subscribers to one authorized Inbox projection
/// (mirrors `apps/host-daemon/src/inbox-replay.ts`).
struct InboxReplay {
    id: String,
    checkpoints: VecDeque<Checkpoint>,
    bytes: usize,
    seq: u64,
}

impl InboxReplay {
    fn new() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            checkpoints: VecDeque::with_capacity(CHECKPOINT_COUNT),
            bytes: 0,
            seq: 0,
        }
    }

    fn find(&self, cursor: &InboxCursor) -> Option<TerminalInbox> {
        if cursor.id != self.id || cursor.seq == 0 {
            return None;
        }
        self.checkpoints
            .iter()
            .find(|c| c.seq == cursor.seq)
            .map(|c| c.inbox.clone())
    }

    fn checkpoint(&mut self, inbox: &TerminalInbox) -> InboxCursor {
        if let Some(last) = self.checkpoints.back()
            && last.seq == self.seq
            && last.inbox == *inbox
        {
            return InboxCursor {
                id: self.id.clone(),
                seq: last.seq,
            };
        }
        let estimated_bytes = inbox_to_proto(inbox).encoded_len();
        self.seq = self.seq.saturating_add(1);
        let cursor = InboxCursor {
            id: self.id.clone(),
            seq: self.seq,
        };
        if estimated_bytes > CHECKPOINT_BYTES {
            return cursor;
        }
        self.checkpoints.push_back(Checkpoint {
            seq: self.seq,
            inbox: inbox.clone(),
            bytes: estimated_bytes,
        });
        self.bytes = self.bytes.saturating_add(estimated_bytes);
        while self.bytes > CHECKPOINT_BYTES || self.checkpoints.len() > CHECKPOINT_COUNT {
            if let Some(evicted) = self.checkpoints.pop_front() {
                self.bytes = self.bytes.saturating_sub(evicted.bytes);
            } else {
                break;
            }
        }
        cursor
    }
}

/// Delta computed between two `TerminalInbox` snapshots (mirrors `contexts/terminals/src/inbox.ts:diffInbox`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxDiff {
    Snapshot(TerminalInbox),
    Entry(Box<InboxEntry>),
    Removed(TerminalReference),
}

pub fn diff_inbox(previous: &TerminalInbox, next: &TerminalInbox) -> Vec<InboxDiff> {
    if previous.handoff != next.handoff || previous.approvals != next.approvals {
        return vec![InboxDiff::Snapshot(next.clone())];
    }
    if previous.fallback.is_some() || next.fallback.is_some() {
        return if previous == next {
            Vec::new()
        } else {
            vec![InboxDiff::Snapshot(next.clone())]
        };
    }

    let mut before: HashMap<String, &InboxEntry> = previous
        .entries
        .iter()
        .map(|entry| (entry.reference.key(), entry))
        .collect();
    let mut events = Vec::new();
    for entry in &next.entries {
        let key = entry.reference.key();
        match before.remove(&key) {
            Some(old) if old == entry => {}
            _ => events.push(InboxDiff::Entry(Box::new(entry.clone()))),
        }
    }
    // Emit removals in deterministic order matching `previous.entries`.
    for entry in &previous.entries {
        let key = entry.reference.key();
        if before.contains_key(&key) {
            events.push(InboxDiff::Removed(entry.reference.clone()));
        }
    }
    events
}

fn permission_prompt_to_proto(prompt: &InboxPermissionPrompt) -> ProtoInboxPermissionPrompt {
    ProtoInboxPermissionPrompt {
        question: prompt.question.clone(),
        command: prompt.command.clone(),
        options: prompt
            .options
            .iter()
            .map(|opt| ProtoInboxPermissionOption {
                key: opt.key.clone(),
                text: opt.text.clone(),
            })
            .collect(),
        escape: prompt.escape.clone(),
    }
}

fn screen_permission_to_inbox_prompt(
    perm: &sigo_protocol::conversations::v1::PermissionEntry,
) -> InboxPermissionPrompt {
    InboxPermissionPrompt {
        question: perm.question.clone(),
        command: perm.command.clone(),
        options: perm
            .options
            .iter()
            .map(|opt| InboxPermissionOption {
                key: opt.key.clone(),
                text: opt.text.clone(),
            })
            .collect(),
        escape: perm.escape.clone(),
    }
}

/// Converts a domain `InboxEntry` to `sigo.terminals.v1.InboxEntry`.
pub fn inbox_entry_to_proto(entry: &InboxEntry) -> ProtoInboxEntry {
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
        mark: Some(ProtoInboxMark {
            read: entry.mark.read,
            has_snoozed_until: entry.mark.snoozed_until.is_some(),
            snoozed_until: entry.mark.snoozed_until.unwrap_or(0),
            has_reminded_at: entry.mark.reminded_at.is_some(),
            reminded_at: entry.mark.reminded_at.unwrap_or(0),
            muted: entry.mark.muted,
            pinned: entry.mark.pinned,
        }),
        permission: entry.permission.as_ref().map(permission_prompt_to_proto),
    }
}

pub fn operation_approval_to_proto(approval: &OperationApproval) -> ProtoOperationApproval {
    ProtoOperationApproval {
        id: approval.id.clone(),
        origin: approval.origin.clone(),
        agent: approval.agent.clone(),
        terminal: Some(ref_to_proto(&approval.terminal)),
        action: approval.action.clone(),
        target: approval.target.clone(),
        created_at: approval.created_at,
        expires_at: approval.expires_at,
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
pub fn inbox_to_proto(inbox: &TerminalInbox) -> InboxSnapshot {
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

fn ref_to_proto(reference: &TerminalReference) -> AgentTerminalRef {
    AgentTerminalRef {
        environment_id: reference.environment_id.clone(),
        core_id: reference.core_id.clone(),
        address: reference.address.clone(),
    }
}

fn identity_from_proto(proto: ProtoInboxEntryIdentity) -> Option<InboxEntryIdentity> {
    let pref = proto.reference?;
    if pref.environment_id.is_empty() || pref.core_id.is_empty() || pref.address.is_empty() {
        return None;
    }
    Some(InboxEntryIdentity {
        reference: TerminalReference {
            environment_id: pref.environment_id,
            core_id: pref.core_id,
            address: pref.address,
        },
        created_at: proto.has_created_at.then_some(proto.created_at),
        turn: proto.turn,
        state: AgentState::from_proto(proto.state),
        since: proto.has_since.then_some(proto.since),
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InboxHandlerRecord {
    holder: ControlHolder,
    at: u64,
    input: Option<InboxQuickReplyInput>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AnsweredRequestRecord {
    turn: u64,
    blocked_at: u64,
    handler: InboxHandlerRecord,
}

#[derive(Debug, Clone)]
struct DisplayCheckpoint {
    seq: u64,
    snapshot: InboxDisplaySnapshot,
    bytes: usize,
}

/// Bounded checkpoint ring for the display-only Inbox topic (`StreamInboxDisplay`).
struct InboxDisplayReplay {
    id: String,
    checkpoints: VecDeque<DisplayCheckpoint>,
    bytes: usize,
    seq: u64,
}

impl InboxDisplayReplay {
    fn new() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            checkpoints: VecDeque::with_capacity(CHECKPOINT_COUNT),
            bytes: 0,
            seq: 0,
        }
    }

    fn find(&self, cursor: &InboxCursor) -> Option<InboxDisplaySnapshot> {
        if cursor.id != self.id || cursor.seq == 0 {
            return None;
        }
        self.checkpoints
            .iter()
            .find(|c| c.seq == cursor.seq)
            .map(|c| c.snapshot.clone())
    }

    fn checkpoint(&mut self, snapshot: &InboxDisplaySnapshot) -> InboxCursor {
        if let Some(last) = self.checkpoints.back()
            && last.seq == self.seq
            && last.snapshot == *snapshot
        {
            return InboxCursor {
                id: self.id.clone(),
                seq: last.seq,
            };
        }
        let estimated_bytes = snapshot.encoded_len();
        self.seq = self.seq.saturating_add(1);
        let cursor = InboxCursor {
            id: self.id.clone(),
            seq: self.seq,
        };
        if estimated_bytes > CHECKPOINT_BYTES {
            return cursor;
        }
        self.checkpoints.push_back(DisplayCheckpoint {
            seq: self.seq,
            snapshot: snapshot.clone(),
            bytes: estimated_bytes,
        });
        self.bytes = self.bytes.saturating_add(estimated_bytes);
        while self.bytes > CHECKPOINT_BYTES || self.checkpoints.len() > CHECKPOINT_COUNT {
            if let Some(evicted) = self.checkpoints.pop_front() {
                self.bytes = self.bytes.saturating_sub(evicted.bytes);
            } else {
                break;
            }
        }
        cursor
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

fn truncate_code_points(text: &str, max: usize) -> String {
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

fn sanitize_display_entry(entry: &InboxEntry) -> InboxDisplayEntry {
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

fn display_entry_json(entry: &InboxDisplayEntry) -> serde_json::Value {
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
    let ref_json = |r: &AgentTerminalRef| {
        serde_json::json!({
            "environmentId": r.environment_id,
            "coreId": r.core_id,
            "address": r.address,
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
pub fn build_display_snapshot(inbox: &TerminalInbox) -> InboxDisplaySnapshot {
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

fn request_from_proto(proto: AgentRequest) -> Option<InboxRequest> {
    let pref = proto.reference?;
    if pref.environment_id.is_empty() || pref.core_id.is_empty() || pref.address.is_empty() {
        return None;
    }
    Some(InboxRequest {
        reference: TerminalReference {
            environment_id: pref.environment_id,
            core_id: pref.core_id,
            address: pref.address,
        },
        created_at: proto.created_at,
        turn: proto.turn,
        blocked_at: proto.blocked_at,
    })
}

fn agent_summary_of(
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

fn holder_to_proto(holder: &ControlHolder) -> InboxControlHolder {
    match holder {
        ControlHolder::Computer => InboxControlHolder {
            kind: InboxControlHolderKind::Computer as i32,
            has_name: false,
            name: String::new(),
        },
        ControlHolder::Device { name } => InboxControlHolder {
            kind: InboxControlHolderKind::Device as i32,
            has_name: name.is_some(),
            name: name.clone().unwrap_or_default(),
        },
    }
}

fn handler_to_proto(record: &InboxHandlerRecord) -> InboxHandlerInfo {
    InboxHandlerInfo {
        holder: Some(holder_to_proto(&record.holder)),
        at: record.at,
        input: record.input.clone(),
    }
}

fn resolution_to_stale_status(resolution: &InboxResolution) -> Option<InboxRequestStatus> {
    match resolution {
        InboxResolution::Handled => Some(InboxRequestStatus::Handled),
        InboxResolution::Superseded => Some(InboxRequestStatus::Superseded),
        InboxResolution::Unverifiable => Some(InboxRequestStatus::Unverifiable),
        InboxResolution::TerminalUnavailable => Some(InboxRequestStatus::TerminalUnavailable),
        InboxResolution::Current(_) | InboxResolution::CoreUnavailable => None,
    }
}

pub(crate) fn resolve_caller_holder(
    caller: &SessionCaller,
    access: &AccessManager,
) -> ControlHolder {
    match caller {
        SessionCaller::Local(_) => ControlHolder::Computer,
        SessionCaller::Relay(relay) => {
            let name = access
                .store()
                .list_devices()
                .into_iter()
                .find(|d| d.id == relay.device_id)
                .and_then(|d| d.name);
            ControlHolder::Device { name }
        }
    }
}

/// Service owning local & Trusted-device `InboxService` operations, replay history, quick reply
/// handler attribution, display topic projection, and sequential `herdr.seen` / `herdr.pinned`
/// core label writes.
#[derive(Clone)]
pub struct InboxService {
    agents: AgentProjectionManager,
    marks: InboxMarksStore,
    chat_adapters: Arc<StdMutex<Arc<ChatAdapterRegistry>>>,
    handoff: Arc<StdMutex<Option<DesktopHandoffTracker>>>,
    notifications: Arc<StdMutex<Option<NotificationsManager>>>,
    approvals: Arc<StdMutex<Option<OperationApprovals>>>,
    explainer_outbox: Arc<StdMutex<Option<crate::explainer_outbox::ExplainerOutbox>>>,
    replay: Arc<StdMutex<InboxReplay>>,
    display_replay: Arc<StdMutex<InboxDisplayReplay>>,
    handlers: Arc<StdMutex<HashMap<String, InboxHandlerRecord>>>,
    answered_requests: Arc<StdMutex<HashMap<String, AnsweredRequestRecord>>>,
    seen_locks: Arc<StdMutex<HashMap<String, Arc<Mutex<()>>>>>,
}

impl InboxService {
    pub fn new(agents: AgentProjectionManager, marks: InboxMarksStore) -> Self {
        Self {
            agents,
            marks,
            chat_adapters: Arc::new(StdMutex::new(Arc::new(ChatAdapterRegistry::default()))),
            handoff: Arc::new(StdMutex::new(None)),
            notifications: Arc::new(StdMutex::new(None)),
            approvals: Arc::new(StdMutex::new(None)),
            explainer_outbox: Arc::new(StdMutex::new(None)),
            replay: Arc::new(StdMutex::new(InboxReplay::new())),
            display_replay: Arc::new(StdMutex::new(InboxDisplayReplay::new())),
            handlers: Arc::new(StdMutex::new(HashMap::new())),
            answered_requests: Arc::new(StdMutex::new(HashMap::new())),
            seen_locks: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    /// Replaces the Chat adapter registry used for screen-only permission detection in Inbox
    /// projections and previews (ADR-0086, SIGO-1036).
    pub fn attach_chat_adapters(&self, adapters: Arc<ChatAdapterRegistry>) {
        *self.chat_adapters.lock().expect("inbox chat_adapters lock") = adapters;
    }

    fn chat_adapters(&self) -> Arc<ChatAdapterRegistry> {
        Arc::clone(&self.chat_adapters.lock().expect("inbox chat_adapters lock"))
    }

    fn has_unresolved_screen_permission(&self, inbox: &TerminalInbox) -> bool {
        let adapters = self.chat_adapters();
        inbox.entries.iter().any(|entry| {
            entry.state == Some(AgentState::Blocked)
                && entry.permission.is_none()
                && !entry.reference.address.contains('/')
                && entry
                    .agent
                    .as_deref()
                    .and_then(|app| adapters.get(app))
                    .is_some_and(|adapter| adapter.screen_only_permissions())
        })
    }

    /// Enriches blocked entries for screen-only permission adapters (ADR-0086, e.g. `agy`) with
    /// the parsed permission command and numbered options from the live terminal screen.
    async fn enrich_screen_permissions(&self, inbox: &mut TerminalInbox) {
        let adapters = self.chat_adapters();
        for entry in &mut inbox.entries {
            if entry.state != Some(AgentState::Blocked)
                || entry.permission.is_some()
                || entry.reference.address.contains('/')
            {
                continue;
            }
            let Some(adapter) = entry
                .agent
                .as_deref()
                .and_then(|app| adapters.get(app))
                .filter(|adapter| adapter.screen_only_permissions())
            else {
                continue;
            };
            let Ok(session) = self.find_core_session(&entry.reference.core_id).await else {
                continue;
            };
            let Ok(Ok(read)) = tokio::time::timeout(
                SCREEN_PERMISSION_READ_TIMEOUT,
                session.terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: entry.reference.address.clone(),
                }),
            )
            .await
            else {
                continue;
            };
            if let ScreenState::PendingPermission(perm) = adapter.detect_screen(&read.text) {
                let prompt = screen_permission_to_inbox_prompt(&perm);
                if entry.kind.is_none() {
                    entry.kind = Some("permission".to_owned());
                }
                if entry.message.is_none() {
                    entry.message = Some(prompt.question.clone());
                }
                entry.permission = Some(prompt);
            }
        }
    }

    pub(crate) fn attach_explainer_outbox(&self, outbox: crate::explainer_outbox::ExplainerOutbox) {
        *self
            .explainer_outbox
            .lock()
            .expect("inbox Explainer outbox lock") = Some(outbox);
    }

    pub(crate) fn explainer_outbox(&self) -> Option<crate::explainer_outbox::ExplainerOutbox> {
        self.explainer_outbox
            .lock()
            .expect("inbox Explainer outbox lock")
            .clone()
    }

    /// Attaches the Desktop handoff tracker so `GetInbox` and `StreamInbox` carry transient
    /// handoff entries without affecting push notifications.
    pub fn attach_handoff(&self, handoff: DesktopHandoffTracker) {
        *self.handoff.lock().expect("inbox handoff lock") = Some(handoff);
    }

    /// Attaches `NotificationsManager` so `ReplyInbox` marks the replying device's push alerts as
    /// read before sending input (preventing "Handled elsewhere" on the replying device).
    pub fn attach_notifications(&self, notifications: NotificationsManager) {
        *self.notifications.lock().expect("inbox notifications lock") = Some(notifications);
    }

    /// Attaches `OperationApprovals` so pending/settled Agent-context approval Requests surface
    /// in `GetInbox` and `StreamInbox` and can be decided via `DecideOperationApproval`.
    pub fn attach_operation_approvals(&self, approvals: OperationApprovals) {
        *self.approvals.lock().expect("inbox approvals lock") = Some(approvals);
    }

    fn subscribe_handoff(&self) -> Option<watch::Receiver<u64>> {
        self.handoff
            .lock()
            .expect("inbox handoff lock")
            .as_ref()
            .map(DesktopHandoffTracker::subscribe)
    }

    fn subscribe_approvals(&self) -> Option<watch::Receiver<u64>> {
        self.approvals
            .lock()
            .expect("inbox approvals lock")
            .as_ref()
            .map(OperationApprovals::subscribe)
    }

    fn current_approvals(&self) -> Vec<OperationApproval> {
        self.approvals
            .lock()
            .expect("inbox approvals lock")
            .as_ref()
            .map(OperationApprovals::snapshot)
            .unwrap_or_default()
    }

    fn decorate_with_handoff(&self, inbox: &TerminalInbox) -> TerminalInbox {
        let mut decorated = self.marks.decorate(inbox);
        decorated.handoff = self
            .handoff
            .lock()
            .expect("inbox handoff lock")
            .as_ref()
            .and_then(DesktopHandoffTracker::current);
        decorated.approvals = self.current_approvals();
        decorated
    }

    pub fn marks(&self) -> &InboxMarksStore {
        &self.marks
    }

    /// Returns the latest marks-, handoff-, and approvals-decorated `TerminalInbox`, or `None` if
    /// no core is connected and no operation approvals are pending.
    pub fn current_decorated(&self) -> Option<TerminalInbox> {
        if let Some(projected) = self.agents.current() {
            return Some(self.decorate_with_handoff(&projected.inbox));
        }
        let approvals = self.current_approvals();
        if approvals.is_empty() {
            None
        } else {
            Some(TerminalInbox {
                entries: Vec::new(),
                fallback: None,
                handoff: None,
                approvals,
            })
        }
    }

    /// Waits briefly for initial projection (or reads fresh from core) and applies marks, handoff,
    /// and operation approvals.
    pub async fn ensure_decorated(&self) -> Option<TerminalInbox> {
        if let Some(projected) = self.agents.ensure_projected().await {
            return Some(self.decorate_with_handoff(&projected.inbox));
        }
        let approvals = self.current_approvals();
        if approvals.is_empty() {
            None
        } else {
            Some(TerminalInbox {
                entries: Vec::new(),
                fallback: None,
                handoff: None,
                approvals,
            })
        }
    }

    /// Handles `InboxService/GetInbox`.
    pub async fn get_inbox(&self) -> Result<GetInboxResponse, Trailer> {
        let Some(mut inbox) = self.ensure_decorated().await else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };
        self.enrich_screen_permissions(&mut inbox).await;
        Ok(GetInboxResponse {
            inbox: Some(inbox_to_proto(&inbox)),
        })
    }

    /// Handles `InboxService/MarkInbox`.
    pub async fn mark_inbox(&self, req: MarkInboxRequest) -> Result<MarkInboxResponse, Trailer> {
        let action =
            ProtoInboxMarkAction::try_from(req.action).unwrap_or(ProtoInboxMarkAction::Unspecified);
        let Some(entry_proto) = req.entry else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "Missing Inbox entry identity.",
            ));
        };
        let Some(identity) = identity_from_proto(entry_proto) else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "Invalid Inbox entry identity.",
            ));
        };
        let local_env_id = self.agents.local_environment_id();
        if identity.reference.environment_id != local_env_id {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "Entry does not belong to this Environment.",
            ));
        }

        match action {
            ProtoInboxMarkAction::Unspecified => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    DOMAIN_CODE_INVALID_REQUEST,
                    "Unknown Inbox mark action.",
                ));
            }
            ProtoInboxMarkAction::Read
                if matches!(identity.state, Some(AgentState::Done | AgentState::Idle)) =>
            {
                self.mark_agent_seen(&identity).await?;
            }
            ProtoInboxMarkAction::Unread
                if matches!(identity.state, Some(AgentState::Done | AgentState::Idle)) =>
            {
                self.mark_agent_unread(&identity).await?;
                let _ = self.marks.mark(PersistedMarkAction::Unread, &identity);
            }
            ProtoInboxMarkAction::Pin => {
                self.write_pin_label(&identity, true).await?;
            }
            ProtoInboxMarkAction::Unpin => {
                self.write_pin_label(&identity, false).await?;
            }
            ProtoInboxMarkAction::Read => {
                self.marks
                    .mark(PersistedMarkAction::Read, &identity)
                    .map_err(|err| {
                        Trailer::error(
                            StatusCode::Internal,
                            "",
                            format!("Failed to persist mark: {err}"),
                        )
                    })?;
            }
            ProtoInboxMarkAction::Unread => {
                self.marks
                    .mark(PersistedMarkAction::Unread, &identity)
                    .map_err(|err| {
                        Trailer::error(
                            StatusCode::Internal,
                            "",
                            format!("Failed to persist mark: {err}"),
                        )
                    })?;
            }
            ProtoInboxMarkAction::Snooze => {
                self.marks
                    .mark(PersistedMarkAction::Snooze, &identity)
                    .map_err(|err| {
                        Trailer::error(
                            StatusCode::Internal,
                            "",
                            format!("Failed to persist mark: {err}"),
                        )
                    })?;
            }
            ProtoInboxMarkAction::Mute => {
                self.marks
                    .mark(PersistedMarkAction::Mute, &identity)
                    .map_err(|err| {
                        Trailer::error(
                            StatusCode::Internal,
                            "",
                            format!("Failed to persist mark: {err}"),
                        )
                    })?;
            }
            ProtoInboxMarkAction::Unmute => {
                self.marks
                    .mark(PersistedMarkAction::Unmute, &identity)
                    .map_err(|err| {
                        Trailer::error(
                            StatusCode::Internal,
                            "",
                            format!("Failed to persist mark: {err}"),
                        )
                    })?;
            }
        }

        Ok(MarkInboxResponse { marked: true })
    }

    fn terminal_lock(&self, core_id: &str, address: &str) -> Arc<Mutex<()>> {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.seen_locks.lock().expect("seen_locks poisoned");
        Arc::clone(guard.entry(key).or_insert_with(|| Arc::new(Mutex::new(()))))
    }

    async fn find_core_session(
        &self,
        core_id: &str,
    ) -> Result<herdr_client::session::CoreSession, Trailer> {
        let cores = self.agents.streams().list_core_sessions().await;
        cores
            .into_iter()
            .find(|(cid, _, _)| cid == core_id)
            .map(|(_, _, session)| session)
            .ok_or_else(|| {
                Trailer::error(
                    StatusCode::Unavailable,
                    DOMAIN_CODE_CORE_UNAVAILABLE,
                    "Target herdr-core instance is unavailable.",
                )
            })
    }

    /// Sequentially verifies and writes `herdr.seen=<turn>` for a completed turn, matching
    /// `contexts/terminals/src/infrastructure/core-inbox.ts:markAgentSeen`.
    async fn mark_agent_seen(&self, identity: &InboxEntryIdentity) -> Result<(), Trailer> {
        let lock = self.terminal_lock(&identity.reference.core_id, &identity.reference.address);
        let _guard = lock.lock().await;

        let session = self.find_core_session(&identity.reference.core_id).await?;
        let terminal = tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_get(&identity.reference.address),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Timed out reading terminal from herdr-core.",
            )
        })?
        .map_err(|err| {
            if matches!(err, herdr_client::error::CoreError::Rpc(ref r) if r.is_not_found()) {
                return Trailer::ok();
            }
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Failed to read terminal from herdr-core: {err}"),
            )
        });
        let terminal = match terminal {
            Ok(t) => t,
            Err(trailer) if trailer.status_code() == StatusCode::Ok => return Ok(()),
            Err(trailer) => return Err(trailer),
        };

        if terminal.state != TerminalState::Live
            || (terminal.created_ms > 0).then_some(terminal.created_ms) != identity.created_at
            || terminal.turn != identity.turn
        {
            return Ok(());
        }
        let state = terminal
            .status
            .as_ref()
            .and_then(|s| AgentState::from_core_state(&s.state));
        let seen = parse_seen_turn(&terminal.labels);
        if inbox_group_of(state, terminal.turn, seen) != InboxGroup::Done
            || !should_write_seen(seen, terminal.turn)
        {
            return Ok(());
        }

        tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_label(&identity.reference.address, seen_label_patch(identity.turn)),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Timed out writing herdr.seen label.",
            )
        })?
        .map_err(|err| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Failed to write herdr.seen label: {err}"),
            )
        })?;
        Ok(())
    }

    async fn mark_agent_unread(&self, identity: &InboxEntryIdentity) -> Result<(), Trailer> {
        let Some(patch) = mark_unread_patch(identity.turn) else {
            return Ok(());
        };
        let lock = self.terminal_lock(&identity.reference.core_id, &identity.reference.address);
        let _guard = lock.lock().await;
        let session = self.find_core_session(&identity.reference.core_id).await?;
        let terminal = tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_get(&identity.reference.address),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Timed out reading terminal from herdr-core.",
            )
        })?
        .map_err(|err| {
            if matches!(err, herdr_client::error::CoreError::Rpc(ref r) if r.is_not_found()) {
                return Trailer::ok();
            }
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Failed to read terminal from herdr-core: {err}"),
            )
        });
        let terminal = match terminal {
            Ok(t) => t,
            Err(trailer) if trailer.status_code() == StatusCode::Ok => return Ok(()),
            Err(trailer) => return Err(trailer),
        };
        if terminal.state != TerminalState::Live
            || (terminal.created_ms > 0).then_some(terminal.created_ms) != identity.created_at
            || terminal.turn != identity.turn
        {
            return Ok(());
        }
        let state = terminal
            .status
            .as_ref()
            .and_then(|s| AgentState::from_core_state(&s.state));
        if !matches!(state, Some(AgentState::Done | AgentState::Idle)) {
            return Ok(());
        }
        let seen = parse_seen_turn(&terminal.labels);
        if inbox_group_of(state, terminal.turn, seen) != InboxGroup::Idle {
            return Ok(());
        }
        tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_label(&identity.reference.address, patch),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Timed out writing herdr.seen label.",
            )
        })?
        .map_err(|err| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Failed to write herdr.seen label: {err}"),
            )
        })?;
        Ok(())
    }

    async fn write_pin_label(
        &self,
        identity: &InboxEntryIdentity,
        pinned: bool,
    ) -> Result<(), Trailer> {
        let lock = self.terminal_lock(&identity.reference.core_id, &identity.reference.address);
        let _guard = lock.lock().await;
        let session = self.find_core_session(&identity.reference.core_id).await?;
        let terminal = tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_get(&identity.reference.address),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Timed out reading terminal from herdr-core.",
            )
        })?
        .map_err(|err| {
            if matches!(err, herdr_client::error::CoreError::Rpc(ref r) if r.is_not_found()) {
                return Trailer::ok();
            }
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Failed to read terminal from herdr-core: {err}"),
            )
        });
        let terminal = match terminal {
            Ok(t) => t,
            Err(trailer) if trailer.status_code() == StatusCode::Ok => return Ok(()),
            Err(trailer) => return Err(trailer),
        };
        if terminal.state != TerminalState::Live
            || (identity.created_at.is_some()
                && (terminal.created_ms > 0).then_some(terminal.created_ms) != identity.created_at)
        {
            return Ok(());
        }
        if is_pinned(&terminal.labels) == pinned {
            return Ok(());
        }
        tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_label(&identity.reference.address, pin_label_patch(pinned)),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Timed out writing herdr.pinned label.",
            )
        })?
        .map_err(|err| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Failed to write herdr.pinned label: {err}"),
            )
        })?;
        Ok(())
    }

    fn build_frames(
        &self,
        before: Option<&TerminalInbox>,
        next: &TerminalInbox,
        enable_resume: bool,
        reconnect: bool,
    ) -> Vec<StreamInboxResponse> {
        let cursor = if enable_resume {
            Some(self.replay.lock().expect("replay lock").checkpoint(next))
        } else {
            None
        };
        let Some(prev) = before else {
            return vec![StreamInboxResponse {
                cursor,
                event: Some(stream_inbox_response::Event::Snapshot(inbox_to_proto(next))),
            }];
        };
        let diffs = diff_inbox(prev, next);
        if diffs.is_empty() {
            if reconnect && let Some(c) = cursor {
                return vec![StreamInboxResponse {
                    cursor: Some(c),
                    event: Some(stream_inbox_response::Event::Resumed(InboxResumed {})),
                }];
            }
            return Vec::new();
        }
        let last_idx = diffs.len() - 1;
        diffs
            .into_iter()
            .enumerate()
            .map(|(idx, diff)| {
                let frame_cursor = if idx == last_idx {
                    cursor.clone()
                } else {
                    None
                };
                let event = match diff {
                    InboxDiff::Snapshot(snap) => {
                        stream_inbox_response::Event::Snapshot(inbox_to_proto(&snap))
                    }
                    InboxDiff::Entry(entry) => {
                        stream_inbox_response::Event::Entry(inbox_entry_to_proto(&entry))
                    }
                    InboxDiff::Removed(reference) => {
                        stream_inbox_response::Event::Removed(InboxRemoved {
                            reference: Some(ref_to_proto(&reference)),
                        })
                    }
                };
                StreamInboxResponse {
                    cursor: frame_cursor,
                    event: Some(event),
                }
            })
            .collect()
    }

    /// Handles client-initiated `InboxService/StreamInbox` server-streaming RPC.
    pub async fn stream_inbox(
        &self,
        req: StreamInboxRequest,
        writer: RpcResponseWriter,
        ctx: RpcContext,
        mut revocation_rx: Option<watch::Receiver<bool>>,
    ) -> Result<(), Trailer> {
        let enable_resume = req.enable_resume || req.resume_cursor.is_some();
        let checkpoint = req
            .resume_cursor
            .as_ref()
            .and_then(|c| self.replay.lock().expect("replay lock").find(c));

        let mut proj_rx = self.agents.subscribe_version();
        let mut marks_rx = self.marks.subscribe();
        let mut handoff_rx = self.subscribe_handoff();
        let mut approvals_rx = self.subscribe_approvals();

        let Some(mut previous) = self.ensure_decorated().await else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };
        self.enrich_screen_permissions(&mut previous).await;

        if revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            return Ok(());
        }

        let initial_frames = self.build_frames(checkpoint.as_ref(), &previous, enable_resume, true);
        for frame in initial_frames {
            if frame.encoded_len() > MAX_INBOX_FRAME_BYTES {
                return Err(Trailer::error(
                    StatusCode::Internal,
                    "",
                    "Inbox stream frame exceeded limit.",
                ));
            }
            if writer.send(&frame).await.is_err() {
                return Ok(());
            }
        }

        let mut saw_outage = false;
        loop {
            let retry_screen = self.has_unresolved_screen_permission(&previous);
            tokio::select! {
                _ = ctx.cancelled() => return Ok(()),
                _ = async {
                    if let Some(ref mut rx) = revocation_rx {
                        let _ = rx.wait_for(|&revoked| revoked).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                }, if revocation_rx.is_some() => return Ok(()),
                _ = tokio::time::sleep(SCREEN_PERMISSION_RETRY_INTERVAL), if retry_screen => {}
                res = proj_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = marks_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = async {
                    if let Some(ref mut rx) = handoff_rx {
                        rx.changed().await
                    } else {
                        std::future::pending().await
                    }
                }, if handoff_rx.is_some() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = async {
                    if let Some(ref mut rx) = approvals_rx {
                        rx.changed().await
                    } else {
                        std::future::pending().await
                    }
                }, if approvals_rx.is_some() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
            }

            let Some(mut next) = self.current_decorated() else {
                // Keep stream open across transient core restarts / stop-start outages;
                // emit a full resync snapshot once core reconnects.
                saw_outage = true;
                continue;
            };
            self.enrich_screen_permissions(&mut next).await;
            let before = if saw_outage {
                saw_outage = false;
                None
            } else {
                Some(&previous)
            };
            let frames = self.build_frames(before, &next, enable_resume, false);
            for frame in frames {
                if frame.encoded_len() > MAX_INBOX_FRAME_BYTES {
                    return Err(Trailer::error(
                        StatusCode::Internal,
                        "",
                        "Inbox stream frame exceeded limit.",
                    ));
                }
                if writer.send(&frame).await.is_err() {
                    return Ok(());
                }
            }
            previous = next;
        }
    }

    fn handler_since(
        &self,
        core_id: &str,
        address: &str,
        blocked_at: u64,
    ) -> Option<InboxHandlerInfo> {
        let key = format!("{core_id}\0{address}");
        self.handlers
            .lock()
            .expect("handlers lock")
            .get(&key)
            .filter(|rec| rec.at >= blocked_at)
            .map(handler_to_proto)
    }

    fn record_handler(
        &self,
        core_id: &str,
        address: &str,
        record: InboxHandlerRecord,
    ) -> Option<InboxHandlerRecord> {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.handlers.lock().expect("handlers lock");
        if guard.len() >= MAX_HANDLER_RECORDS
            && !guard.contains_key(&key)
            && let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, rec)| rec.at)
                .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest_key);
        }
        guard.insert(key, record)
    }

    pub(crate) fn restore_handler(
        &self,
        core_id: &str,
        address: &str,
        previous: Option<InboxHandlerRecord>,
    ) {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.handlers.lock().expect("handlers lock");
        match previous {
            Some(rec) => {
                guard.insert(key, rec);
            }
            None => {
                guard.remove(&key);
            }
        }
    }

    /// Atomically verifies no Sigo input has touched `(core_id, address)` since `since_ms`
    /// and claims the handler slot before pressing answer keys (decision 0131).
    pub(crate) fn try_claim_answer_handler(
        &self,
        core_id: &str,
        address: &str,
        holder: ControlHolder,
        since_ms: Option<u64>,
    ) -> Result<Option<InboxHandlerRecord>, ()> {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.handlers.lock().expect("handlers lock");
        if let Some(since) = since_ms
            && guard.get(&key).is_some_and(|rec| rec.at >= since)
        {
            return Err(());
        }
        if guard.len() >= MAX_HANDLER_RECORDS
            && !guard.contains_key(&key)
            && let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, rec)| rec.at)
                .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest_key);
        }
        let previous = guard.insert(
            key,
            InboxHandlerRecord {
                holder,
                at: now_unix_ms(),
                input: None,
            },
        );
        Ok(previous)
    }

    /// Credits Chat input so subsequent stale checks know `holder` interacted with this terminal.
    pub(crate) fn credit_chat_handler(&self, core_id: &str, address: &str, holder: ControlHolder) {
        let _ = self.record_handler(
            core_id,
            address,
            InboxHandlerRecord {
                holder,
                at: now_unix_ms(),
                input: None,
            },
        );
    }

    /// Marks `(core_id, address, turn, blocked_at)` as already answered so subsequent or
    /// concurrent `ReplyInbox` calls lose the race and send zero keys (first answer wins).
    pub(crate) fn record_answered_request(
        &self,
        core_id: &str,
        address: &str,
        turn: u64,
        blocked_at: u64,
        holder: ControlHolder,
        input: Option<InboxQuickReplyInput>,
    ) {
        let key = format!("{core_id}\0{address}");
        let mut guard = self
            .answered_requests
            .lock()
            .expect("answered_requests lock");
        if guard.len() >= MAX_HANDLER_RECORDS
            && !guard.contains_key(&key)
            && let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, rec)| rec.handler.at)
                .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest_key);
        }
        guard.insert(
            key,
            AnsweredRequestRecord {
                turn,
                blocked_at,
                handler: InboxHandlerRecord {
                    holder,
                    at: now_unix_ms(),
                    input,
                },
            },
        );
    }

    fn answered_request_handler(
        &self,
        core_id: &str,
        address: &str,
        turn: u64,
        blocked_at: u64,
    ) -> Option<InboxHandlerInfo> {
        let key = format!("{core_id}\0{address}");
        self.answered_requests
            .lock()
            .expect("answered_requests lock")
            .get(&key)
            .filter(|rec| rec.turn == turn && rec.blocked_at == blocked_at)
            .map(|rec| handler_to_proto(&rec.handler))
    }

    /// Handles `InboxService/PreviewInbox` (ADR-0007 quick reply verification + trailing lines).
    pub async fn preview_inbox(
        &self,
        req: PreviewInboxRequest,
    ) -> Result<PreviewInboxResponse, Trailer> {
        let Some(proto_request) = req.request else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "Missing Inbox request.",
            ));
        };
        let Some(request) = request_from_proto(proto_request) else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "Invalid Inbox request.",
            ));
        };
        if request.reference.environment_id != self.agents.local_environment_id() {
            return Ok(PreviewInboxResponse {
                status: InboxRequestStatus::TerminalUnavailable as i32,
                tail: Vec::new(),
                agent: None,
                handler: None,
                permission: None,
            });
        }

        let Some((projected, sessions)) =
            tokio::time::timeout(QUICK_REPLY_TIMEOUT, self.agents.read_inbox_fresh())
                .await
                .map_err(|_| {
                    Trailer::error(
                        StatusCode::Unavailable,
                        DOMAIN_CODE_CORE_UNAVAILABLE,
                        "Timed out reading Inbox from herdr-core.",
                    )
                })?
        else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };

        let resolution = projected.resolve_request(&request);
        if resolution == InboxResolution::CoreUnavailable {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Target herdr-core instance is unavailable.",
            ));
        }
        if let Some(stale_status) = resolution_to_stale_status(&resolution) {
            return Ok(PreviewInboxResponse {
                status: stale_status as i32,
                tail: Vec::new(),
                agent: agent_summary_of(&projected, &request.reference),
                handler: self.handler_since(
                    &request.reference.core_id,
                    &request.reference.address,
                    request.blocked_at,
                ),
                permission: None,
            });
        }

        let adapters = self.chat_adapters();
        let screen_only_adapter = projected
            .inbox
            .entries
            .iter()
            .find(|entry| entry.reference == request.reference)
            .and_then(|entry| entry.agent.as_deref())
            .and_then(|app| adapters.get(app))
            .filter(|adapter| adapter.screen_only_permissions());

        let (tail, permission) = if let Some(session) = sessions.get(&request.reference.core_id) {
            match tokio::time::timeout(
                QUICK_REPLY_TIMEOUT,
                session.terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: request.reference.address.clone(),
                }),
            )
            .await
            {
                Ok(Ok(res)) => {
                    let parsed_permission = screen_only_adapter.as_ref().and_then(|adapter| {
                        match adapter.detect_screen(&res.text) {
                            ScreenState::PendingPermission(perm) => {
                                Some(permission_prompt_to_proto(
                                    &screen_permission_to_inbox_prompt(&perm),
                                ))
                            }
                            _ => None,
                        }
                    });
                    let mut lines: Vec<String> = res
                        .text
                        .split('\n')
                        .map(|line| line.trim_end().to_owned())
                        .filter(|line| !line.is_empty())
                        .collect();
                    if lines.len() > QUICK_REPLY_TAIL_LINES {
                        lines.drain(0..lines.len() - QUICK_REPLY_TAIL_LINES);
                    }
                    (lines, parsed_permission)
                }
                _ => (Vec::new(), None),
            }
        } else {
            (Vec::new(), None)
        };

        Ok(PreviewInboxResponse {
            status: InboxRequestStatus::Current as i32,
            tail,
            agent: agent_summary_of(&projected, &request.reference),
            handler: None,
            permission,
        })
    }

    /// Handles `InboxService/ReplyInbox` (ADR-0007 verified quick reply delivery).
    pub async fn reply_inbox(
        &self,
        req: ReplyInboxRequest,
        holder: ControlHolder,
        caller: &SessionCaller,
        access: &AccessManager,
        chat_adapters: &ChatAdapterRegistry,
    ) -> Result<ReplyInboxResponse, Trailer> {
        let Some(proto_request) = req.request else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "Missing Inbox request.",
            ));
        };
        let Some(request) = request_from_proto(proto_request) else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "Invalid Inbox request.",
            ));
        };
        let Some(input) = req.input else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "Missing quick reply input.",
            ));
        };
        let input_kind = InboxQuickReplyInputKind::try_from(input.kind)
            .unwrap_or(InboxQuickReplyInputKind::Unspecified);
        match input_kind {
            InboxQuickReplyInputKind::Key => {
                if !is_valid_quick_reply_key(&input.value) {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Key is not in quick reply allowlist.",
                    ));
                }
            }
            InboxQuickReplyInputKind::Text => {
                if !is_valid_quick_reply_text(&input.value) {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Text failed quick reply validation.",
                    ));
                }
            }
            InboxQuickReplyInputKind::Keys => {
                if !is_valid_quick_reply_keys(&input.keys) {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Key sequence failed quick reply validation.",
                    ));
                }
            }
            InboxQuickReplyInputKind::Unspecified => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    DOMAIN_CODE_INVALID_REQUEST,
                    "Unknown quick reply input kind.",
                ));
            }
        }

        if request.reference.environment_id != self.agents.local_environment_id() {
            return Ok(ReplyInboxResponse {
                status: InboxRequestStatus::TerminalUnavailable as i32,
                agent: None,
                handler: None,
            });
        }

        if !caller.is_authorized_workbench_caller(access) {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                DOMAIN_CODE_SESSION_REQUIRED,
                "Trusted device session required.",
            ));
        }

        // Serialize concurrent replies targeting the same terminal so the first answer wins and
        // any losing racer sees the request already handled without sending duplicate keys.
        let reply_lock = self.terminal_lock(&request.reference.core_id, &request.reference.address);
        let _reply_guard = reply_lock.lock().await;

        // Record that this device is replying before sending input so the push loop will not send
        // "Handled elsewhere" back to the replying device when the request transitions to handled.
        if let SessionCaller::Relay(ctx) = caller {
            let notif = self
                .notifications
                .lock()
                .expect("inbox notifications lock")
                .clone();
            if let Some(notifications) = notif {
                notifications.record_replied(&ctx.device_id, &request);
            }
        }

        let Some((projected, sessions)) =
            tokio::time::timeout(QUICK_REPLY_TIMEOUT, self.agents.read_inbox_fresh())
                .await
                .map_err(|_| {
                    Trailer::error(
                        StatusCode::Unavailable,
                        DOMAIN_CODE_CORE_UNAVAILABLE,
                        "Timed out reading Inbox from herdr-core.",
                    )
                })?
        else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };

        let resolution = projected.resolve_request(&request);
        if resolution == InboxResolution::CoreUnavailable {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Target herdr-core instance is unavailable.",
            ));
        }
        if let Some(stale_status) = resolution_to_stale_status(&resolution) {
            return Ok(ReplyInboxResponse {
                status: stale_status as i32,
                agent: agent_summary_of(&projected, &request.reference),
                handler: self.handler_since(
                    &request.reference.core_id,
                    &request.reference.address,
                    request.blocked_at,
                ),
            });
        }

        if !caller.is_authorized_workbench_caller(access) {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                DOMAIN_CODE_SESSION_REQUIRED,
                "Trusted device session required.",
            ));
        }

        let Some(session) = sessions.get(&request.reference.core_id) else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Target herdr-core instance is unavailable.",
            ));
        };

        // Blind-typing screen guard for ALL registered Chat adapters (ADR-0086, SIGO-1035, SIGO-1036):
        // re-read the terminal screen immediately before sending input so keys never land on an
        // update prompt, trust dialog, picker, sign-in flow, or closed screen-only permission box.
        let screen_adapter = projected
            .inbox
            .entries
            .iter()
            .find(|entry| entry.reference == request.reference)
            .and_then(|entry| entry.agent.as_deref())
            .and_then(|app| chat_adapters.get(app))
            .filter(|adapter| adapter.checks_screen_before_send());
        // Screen-verified adapters answer one prompt once; plain terminals may keep sending Quick replies
        // to the same current blocked request.
        if screen_adapter.is_some()
            && let Some(existing_handler) = self.answered_request_handler(
                &request.reference.core_id,
                &request.reference.address,
                request.turn,
                request.blocked_at,
            )
        {
            return Ok(ReplyInboxResponse {
                status: InboxRequestStatus::Handled as i32,
                agent: agent_summary_of(&projected, &request.reference),
                handler: Some(existing_handler),
            });
        }
        if let Some(adapter) = screen_adapter {
            let screen_text = match tokio::time::timeout(
                QUICK_REPLY_TIMEOUT,
                session.terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: request.reference.address.clone(),
                }),
            )
            .await
            {
                Ok(Ok(read)) => read.text,
                _ => {
                    return Err(Trailer::error(
                        StatusCode::Unavailable,
                        DOMAIN_CODE_CORE_UNAVAILABLE,
                        "Failed to read terminal screen from herdr-core.",
                    ));
                }
            };
            let reject_status = if adapter.screen_only_permissions() {
                match adapter.detect_screen(&screen_text) {
                    ScreenState::PendingPermission(live_perm) => {
                        let key_ok = match input_kind {
                            InboxQuickReplyInputKind::Key => {
                                permission_entry_allows_key(&live_perm, &input.value)
                            }
                            InboxQuickReplyInputKind::Keys => input
                                .keys
                                .iter()
                                .all(|key| permission_entry_allows_key(&live_perm, key)),
                            InboxQuickReplyInputKind::Text
                            | InboxQuickReplyInputKind::Unspecified => false,
                        };
                        if key_ok {
                            None
                        } else {
                            Some(InboxRequestStatus::Unverifiable)
                        }
                    }
                    ScreenState::Ready => Some(InboxRequestStatus::Handled),
                    ScreenState::RecognizedPrompt | ScreenState::NeedsTerminal { .. } => {
                        Some(InboxRequestStatus::Unverifiable)
                    }
                }
            } else if matches!(
                adapter.detect_screen(&screen_text),
                ScreenState::NeedsTerminal { .. }
            ) {
                Some(InboxRequestStatus::Unverifiable)
            } else {
                None
            };
            if let Some(status) = reject_status {
                return Ok(ReplyInboxResponse {
                    status: status as i32,
                    agent: agent_summary_of(&projected, &request.reference),
                    handler: self.handler_since(
                        &request.reference.core_id,
                        &request.reference.address,
                        request.blocked_at,
                    ),
                });
            }
        }

        let recorded_input = if input_kind == InboxQuickReplyInputKind::Keys {
            None
        } else {
            Some(input.clone())
        };
        let previous_handler = self.record_handler(
            &request.reference.core_id,
            &request.reference.address,
            InboxHandlerRecord {
                holder: holder.clone(),
                at: now_unix_ms(),
                input: recorded_input.clone(),
            },
        );

        let input_opts = CoreRpcCallOptions {
            timeout: Some(CORE_INPUT_TIMEOUT),
            write: true,
        };
        let pressed = AtomicUsize::new(0);
        let send_timeout = if input_kind == InboxQuickReplyInputKind::Keys {
            QUICK_REPLY_TIMEOUT
                + Duration::from_millis(ANSWER_KEY_PAUSE_MS * input.keys.len() as u64)
        } else {
            QUICK_REPLY_TIMEOUT
        };
        let send_fut = async {
            match input_kind {
                InboxQuickReplyInputKind::Key => session
                    .call_typed::<_, KeysResult>(
                        METHOD_TERMINAL_KEYS,
                        &TerminalKeysParams {
                            caller: None,
                            keys: vec![input.value.clone()],
                            terminal: request.reference.address.clone(),
                        },
                        input_opts,
                    )
                    .await
                    .map(|_| ()),
                InboxQuickReplyInputKind::Text => session
                    .call_typed::<_, SendResult>(
                        METHOD_TERMINAL_SEND,
                        &TerminalSendParams {
                            caller: None,
                            force: Some(true),
                            condition: None,
                            terminal: request.reference.address.clone(),
                            text: input.value.clone(),
                            timeout: None,
                            wait: Some(false),
                        },
                        input_opts,
                    )
                    .await
                    .map(|_| ()),
                InboxQuickReplyInputKind::Keys => {
                    for (idx, key) in input.keys.iter().enumerate() {
                        if idx > 0 {
                            tokio::time::sleep(Duration::from_millis(ANSWER_KEY_PAUSE_MS)).await;
                        }
                        session
                            .call_typed::<_, KeysResult>(
                                METHOD_TERMINAL_KEYS,
                                &TerminalKeysParams {
                                    caller: None,
                                    keys: vec![key.clone()],
                                    terminal: request.reference.address.clone(),
                                },
                                input_opts.clone(),
                            )
                            .await?;
                        pressed.fetch_add(1, Ordering::Relaxed);
                    }
                    Ok(())
                }
                InboxQuickReplyInputKind::Unspecified => {
                    unreachable!()
                }
            }
        };

        let send_res = tokio::time::timeout(send_timeout, send_fut).await;
        match send_res {
            Err(_) => {
                return Err(Trailer::error(
                    StatusCode::DeadlineExceeded,
                    DOMAIN_CODE_OUTCOME_UNKNOWN,
                    "Quick reply send timed out; outcome unknown.",
                ));
            }
            Ok(Err(err))
                if err.is_write_outcome_unknown() || pressed.load(Ordering::Relaxed) > 0 =>
            {
                return Err(Trailer::error(
                    StatusCode::DeadlineExceeded,
                    DOMAIN_CODE_OUTCOME_UNKNOWN,
                    "Quick reply write outcome is unknown.",
                ));
            }
            Ok(Err(_)) => {
                self.restore_handler(
                    &request.reference.core_id,
                    &request.reference.address,
                    previous_handler,
                );
                if let Ok(Some((after, _))) =
                    tokio::time::timeout(QUICK_REPLY_TIMEOUT, self.agents.read_inbox_fresh()).await
                    && let Some(stale_status) =
                        resolution_to_stale_status(&after.resolve_request(&request))
                {
                    return Ok(ReplyInboxResponse {
                        status: stale_status as i32,
                        agent: agent_summary_of(&after, &request.reference),
                        handler: self.handler_since(
                            &request.reference.core_id,
                            &request.reference.address,
                            request.blocked_at,
                        ),
                    });
                }
                return Err(Trailer::error(
                    StatusCode::Unavailable,
                    DOMAIN_CODE_CORE_UNAVAILABLE,
                    "Failed to send quick reply to herdr-core.",
                ));
            }
            Ok(Ok(())) => {
                self.record_answered_request(
                    &request.reference.core_id,
                    &request.reference.address,
                    request.turn,
                    request.blocked_at,
                    holder,
                    recorded_input,
                );
            }
        }

        if !caller.is_authorized_workbench_caller(access) {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                DOMAIN_CODE_SESSION_ENDED,
                "Session ended after quick reply was sent.",
            ));
        }

        let after_agent = tokio::time::timeout(QUICK_REPLY_TIMEOUT, self.agents.read_inbox_fresh())
            .await
            .ok()
            .flatten()
            .and_then(|(after, _)| agent_summary_of(&after, &request.reference));

        Ok(ReplyInboxResponse {
            status: InboxRequestStatus::Sent as i32,
            agent: after_agent,
            handler: None,
        })
    }

    /// Handles `InboxService/StreamInboxDisplay` server-streaming RPC for the bounded display topic.
    pub async fn stream_inbox_display(
        &self,
        req: StreamInboxDisplayRequest,
        writer: RpcResponseWriter,
        ctx: RpcContext,
        mut revocation_rx: Option<watch::Receiver<bool>>,
    ) -> Result<(), Trailer> {
        let saved = req.resume_cursor.as_ref().and_then(|c| {
            self.display_replay
                .lock()
                .expect("display replay lock")
                .find(c)
        });

        let mut proj_rx = self.agents.subscribe_version();
        let mut marks_rx = self.marks.subscribe();

        let Some(initial_inbox) = self.ensure_decorated().await else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };

        if revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            return Ok(());
        }

        let mut previous = build_display_snapshot(&initial_inbox);
        let initial_cursor = self
            .display_replay
            .lock()
            .expect("display replay lock")
            .checkpoint(&previous);
        let initial_frame = if saved.as_ref() == Some(&previous) {
            StreamInboxDisplayResponse {
                cursor: Some(initial_cursor),
                event: Some(stream_inbox_display_response::Event::Resumed(
                    InboxResumed {},
                )),
            }
        } else {
            StreamInboxDisplayResponse {
                cursor: Some(initial_cursor),
                event: Some(stream_inbox_display_response::Event::Snapshot(
                    previous.clone(),
                )),
            }
        };
        if writer.send(&initial_frame).await.is_err() {
            return Ok(());
        }

        let mut saw_outage = false;
        loop {
            tokio::select! {
                _ = ctx.cancelled() => return Ok(()),
                _ = async {
                    if let Some(ref mut rx) = revocation_rx {
                        let _ = rx.wait_for(|&revoked| revoked).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                }, if revocation_rx.is_some() => return Ok(()),
                res = proj_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = marks_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
            }

            let Some(next_inbox) = self.current_decorated() else {
                saw_outage = true;
                continue;
            };
            let next = build_display_snapshot(&next_inbox);
            if !saw_outage && next == previous {
                continue;
            }
            saw_outage = false;
            let cursor = self
                .display_replay
                .lock()
                .expect("display replay lock")
                .checkpoint(&next);
            let frame = StreamInboxDisplayResponse {
                cursor: Some(cursor),
                event: Some(stream_inbox_display_response::Event::Snapshot(next.clone())),
            };
            if writer.send(&frame).await.is_err() {
                return Ok(());
            }
            previous = next;
        }
    }

    /// Spawns a server-initiated early-subscribe push stream (even stream ID, ADR-0066 / ADR-0072)
    /// pushing the current decorated Inbox snapshot and subsequent deltas immediately upon mux open.
    pub fn spawn_early_subscribe(
        &self,
        server: &RpcServer,
        close_rx: watch::Receiver<bool>,
    ) -> Option<tokio::task::JoinHandle<()>> {
        self.spawn_early_subscribe_with_cursor(server, None, close_rx, false, false)
    }

    /// Spawns a server-initiated early-subscribe push stream with optional Flight 1 resume cursor
    /// and compression flag (used by Relay responder for 1-RTT Inbox delivery on even stream ID 2).
    pub fn spawn_early_subscribe_with_cursor(
        &self,
        server: &RpcServer,
        resume_cursor: Option<InboxCursor>,
        mut close_rx: watch::Receiver<bool>,
        compressible: bool,
        fail_if_no_core: bool,
    ) -> Option<tokio::task::JoinHandle<()>> {
        let push = server
            .open_server_stream(
                METHOD_INBOX_STREAM,
                "early-subscribe",
                StreamPriority::Metadata,
                compressible,
            )
            .ok()?;
        let service = self.clone();
        Some(tokio::spawn(async move {
            service
                .run_early_push_stream(push, resume_cursor, &mut close_rx, fail_if_no_core)
                .await;
        }))
    }

    async fn run_early_push_stream(
        &self,
        push: ServerPushStream,
        resume_cursor: Option<InboxCursor>,
        close_rx: &mut watch::Receiver<bool>,
        fail_if_no_core: bool,
    ) {
        let checkpoint = resume_cursor
            .as_ref()
            .and_then(|c| self.replay.lock().expect("replay lock").find(c));
        let mut proj_rx = self.agents.subscribe_version();
        let mut marks_rx = self.marks.subscribe();
        let mut handoff_rx = self.subscribe_handoff();
        let mut approvals_rx = self.subscribe_approvals();

        // Wait for the first available snapshot (immediate if core is already connected).
        let mut previous = if let Some(current) = self.current_decorated() {
            current
        } else if fail_if_no_core {
            let ensure = tokio::select! {
                _ = push.cancelled() => return,
                _ = close_rx.wait_for(|&v| v) => {
                    push.reset();
                    return;
                }
                res = self.ensure_decorated() => res,
            };
            match ensure {
                Some(current) => current,
                None => {
                    let _ = push
                        .finish_error(Trailer::error(
                            StatusCode::Unavailable,
                            DOMAIN_CODE_CORE_UNAVAILABLE,
                            "No reachable herdr-core instance.",
                        ))
                        .await;
                    return;
                }
            }
        } else {
            loop {
                if let Some(current) = self.current_decorated() {
                    break current;
                }
                let wait_outcome = tokio::select! {
                    _ = push.cancelled() => 0u8,
                    _ = close_rx.wait_for(|&v| v) => 1u8,
                    res = proj_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                    res = async {
                        if let Some(ref mut rx) = approvals_rx {
                            rx.changed().await
                        } else {
                            std::future::pending().await
                        }
                    }, if approvals_rx.is_some() => if res.is_err() { 1u8 } else { 2u8 },
                };
                match wait_outcome {
                    0 => return,
                    1 => {
                        let _ = push.finish_ok().await;
                        return;
                    }
                    _ => {}
                }
            }
        };

        self.enrich_screen_permissions(&mut previous).await;

        if *close_rx.borrow() {
            push.reset();
            return;
        }

        let initial_frames = self.build_frames(checkpoint.as_ref(), &previous, true, true);
        for frame in initial_frames {
            if frame.encoded_len() > MAX_INBOX_FRAME_BYTES || push.send(&frame).await.is_err() {
                push.reset();
                return;
            }
        }

        let mut saw_outage = false;
        loop {
            let retry_screen = self.has_unresolved_screen_permission(&previous);
            let wait_outcome = tokio::select! {
                _ = push.cancelled() => 0u8,
                _ = close_rx.wait_for(|&v| v) => 1u8,
                _ = tokio::time::sleep(SCREEN_PERMISSION_RETRY_INTERVAL), if retry_screen => 2u8,
                res = proj_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                res = marks_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                res = async {
                    if let Some(ref mut rx) = handoff_rx {
                        rx.changed().await
                    } else {
                        std::future::pending().await
                    }
                }, if handoff_rx.is_some() => if res.is_err() { 1u8 } else { 2u8 },
                res = async {
                    if let Some(ref mut rx) = approvals_rx {
                        rx.changed().await
                    } else {
                        std::future::pending().await
                    }
                }, if approvals_rx.is_some() => if res.is_err() { 1u8 } else { 2u8 },
            };
            match wait_outcome {
                0 => return,
                1 => {
                    push.reset();
                    return;
                }
                _ => {}
            }

            let Some(mut next) = self.current_decorated() else {
                saw_outage = true;
                continue;
            };
            self.enrich_screen_permissions(&mut next).await;
            let before = if saw_outage {
                saw_outage = false;
                None
            } else {
                Some(&previous)
            };
            let frames = self.build_frames(before, &next, true, false);
            for frame in frames {
                if frame.encoded_len() > MAX_INBOX_FRAME_BYTES || push.send(&frame).await.is_err() {
                    push.reset();
                    return;
                }
            }
            previous = next;
        }
    }
}

/// Registers `sigo.terminals.v1.InboxService` handlers (`GetInbox`, `StreamInbox`, `MarkInbox`)
/// onto an `RpcServer` for a Local owner peer.
pub fn register_inbox_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    register_inbox_handlers_for_caller(server, state, SessionCaller::Local(peer));
}

/// Registers `sigo.terminals.v1.InboxService` handlers (`GetInbox`, `StreamInbox`, `MarkInbox`)
/// onto an `RpcServer` for either a Local owner or a Trusted Relay device caller.
pub fn register_inbox_handlers_for_caller(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_INBOX_GET, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let _req = GetInboxRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid GetInboxRequest: {err}"),
                    )
                })?;
                let resp = state.inbox.get_inbox().await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle(
            METHOD_INBOX_STREAM,
            Arc::new(
                move |req: RpcRequestReader, resp: RpcResponseWriter, ctx: RpcContext| {
                    let state = Arc::clone(&state);
                    let caller = caller.clone();
                    Box::pin(async move {
                        caller.require_workbench_access(&state.access)?;
                        let revocation_rx = caller
                            .relay_context()
                            .and_then(|relay| relay.revocation_receiver());
                        let Some(first) = req.recv_bytes().await.map_err(|err| {
                            Trailer::error(StatusCode::Internal, "", err.to_string())
                        })?
                        else {
                            return Err(Trailer::error(
                                StatusCode::InvalidArgument,
                                DOMAIN_CODE_INVALID_REQUEST,
                                "Missing StreamInboxRequest message.",
                            ));
                        };
                        let parsed =
                            StreamInboxRequest::decode(first.as_slice()).map_err(|err| {
                                Trailer::error(
                                    StatusCode::InvalidArgument,
                                    DOMAIN_CODE_INVALID_REQUEST,
                                    format!("Invalid StreamInboxRequest: {err}"),
                                )
                            })?;
                        state
                            .inbox
                            .stream_inbox(parsed, resp, ctx, revocation_rx)
                            .await
                    })
                },
            ),
        );
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_INBOX_MARK, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = MarkInboxRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid MarkInboxRequest: {err}"),
                    )
                })?;
                let resp = state.inbox.mark_inbox(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_INBOX_PREVIEW, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = PreviewInboxRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid PreviewInboxRequest: {err}"),
                    )
                })?;
                let resp = state.inbox.preview_inbox(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_INBOX_REPLY, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                if !caller.is_local_owner() && !state.allow_remote_writes {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_CONTROL_DENIED,
                        "This device can view this terminal but not type into it.",
                    ));
                }
                let req = ReplyInboxRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid ReplyInboxRequest: {err}"),
                    )
                })?;
                let holder = resolve_caller_holder(&caller, &state.access);
                let resp = state
                    .inbox
                    .reply_inbox(req, holder, &caller, &state.access, &state.chat_adapters)
                    .await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_INBOX_DECIDE_OPERATION_APPROVAL, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req =
                    DecideOperationApprovalRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid DecideOperationApprovalRequest: {err}"),
                        )
                    })?;
                if Uuid::parse_str(&req.request_id).is_err() {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Invalid approval request ID.",
                    ));
                }
                let decision = match ProtoOperationApprovalDecision::try_from(req.decision) {
                    Ok(ProtoOperationApprovalDecision::Approve) => {
                        OperationApprovalDecision::Approve
                    }
                    Ok(ProtoOperationApprovalDecision::Decline) => {
                        OperationApprovalDecision::Decline
                    }
                    _ => {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Decision must be approve or decline.",
                        ));
                    }
                };
                let authority = match &caller {
                    SessionCaller::Local(_) => ApprovalAuthority::local_owner(),
                    SessionCaller::Relay(ctx) => {
                        let holder = resolve_caller_holder(&caller, &state.access);
                        let label = match holder {
                            ControlHolder::Device { name: Some(name) } if !name.is_empty() => name,
                            _ => "Trusted device".to_owned(),
                        };
                        let ctx_check = Arc::clone(ctx);
                        let access_check = state.access.clone();
                        ApprovalAuthority {
                            label,
                            revocation_rx: ctx.revocation_receiver(),
                            is_active: Box::new(move || ctx_check.is_active_trusted(&access_check)),
                        }
                    }
                };
                let Some(approval) = state
                    .operation_approvals
                    .decide(&req.request_id, decision, authority)
                    .await
                else {
                    return Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_REQUEST_UNAVAILABLE,
                        "Operation approval request is unavailable.",
                    ));
                };
                Ok(DecideOperationApprovalResponse {
                    approval: Some(operation_approval_to_proto(&approval)),
                }
                .encode_to_vec())
            }
        });
    }

    {
        server.handle(
            METHOD_INBOX_STREAM_DISPLAY,
            Arc::new(
                move |req: RpcRequestReader, resp: RpcResponseWriter, ctx: RpcContext| {
                    let state = Arc::clone(&state);
                    let caller = caller.clone();
                    Box::pin(async move {
                        caller.require_workbench_access(&state.access)?;
                        let revocation_rx = caller
                            .relay_context()
                            .and_then(|relay| relay.revocation_receiver());
                        let Some(first) = req.recv_bytes().await.map_err(|err| {
                            Trailer::error(StatusCode::Internal, "", err.to_string())
                        })?
                        else {
                            return Err(Trailer::error(
                                StatusCode::InvalidArgument,
                                DOMAIN_CODE_INVALID_REQUEST,
                                "Missing StreamInboxDisplayRequest message.",
                            ));
                        };
                        let parsed =
                            StreamInboxDisplayRequest::decode(first.as_slice()).map_err(|err| {
                                Trailer::error(
                                    StatusCode::InvalidArgument,
                                    DOMAIN_CODE_INVALID_REQUEST,
                                    format!("Invalid StreamInboxDisplayRequest: {err}"),
                                )
                            })?;
                        state
                            .inbox
                            .stream_inbox_display(parsed, resp, ctx, revocation_rx)
                            .await
                    })
                },
            ),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::inbox::{InboxMark, InboxTerminal};

    fn sample_entry(address: &str, state: AgentState, read: bool) -> InboxEntry {
        InboxEntry {
            reference: TerminalReference {
                environment_id: "env-1".to_owned(),
                core_id: "core-1".to_owned(),
                address: address.to_owned(),
            },
            created_at: Some(100),
            group: if state == AgentState::Blocked {
                InboxGroup::Attention
            } else {
                InboxGroup::Active
            },
            state: Some(state),
            title: address.to_owned(),
            agent: Some("claude".to_owned()),
            kind: None,
            message: None,
            progress: None,
            since: Some(1000),
            turn: 1,
            parent: None,
            detached: false,
            cwd: None,
            request: None,
            mark: InboxMark {
                read,
                snoozed_until: None,
                reminded_at: None,
                muted: false,
                pinned: false,
            },
            permission: None,
        }
    }

    #[test]
    fn diff_inbox_emits_entry_and_removed_deltas_and_snapshots_on_fallback_change() {
        let fallback = TerminalInbox {
            entries: vec![],
            fallback: Some(vec![InboxTerminal {
                reference: TerminalReference {
                    environment_id: "env-1".to_owned(),
                    core_id: "core-1".to_owned(),
                    address: "t1".to_owned(),
                },
                title: "plain".to_owned(),
            }]),
            handoff: None,
            approvals: Vec::new(),
        };
        assert!(diff_inbox(&fallback, &fallback).is_empty());

        let one = TerminalInbox {
            entries: vec![sample_entry("t1", AgentState::Blocked, false)],
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        };
        assert_eq!(
            diff_inbox(&fallback, &one),
            vec![InboxDiff::Snapshot(one.clone())]
        );

        let updated = TerminalInbox {
            entries: vec![
                sample_entry("t1", AgentState::Blocked, true),
                sample_entry("t2", AgentState::Working, false),
            ],
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        };
        let diffs = diff_inbox(&one, &updated);
        assert_eq!(diffs.len(), 2);
        assert!(
            matches!(diffs[0], InboxDiff::Entry(ref e) if e.reference.address == "t1" && e.mark.read)
        );
        assert!(matches!(diffs[1], InboxDiff::Entry(ref e) if e.reference.address == "t2"));

        let removed = TerminalInbox {
            entries: vec![sample_entry("t2", AgentState::Working, false)],
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        };
        let rem_diffs = diff_inbox(&updated, &removed);
        assert_eq!(rem_diffs.len(), 1);
        assert!(matches!(rem_diffs[0], InboxDiff::Removed(ref r) if r.address == "t1"));
    }

    #[test]
    fn replay_ring_deduplicates_and_evicts_by_count() {
        let mut replay = InboxReplay::new();
        let snap1 = TerminalInbox {
            entries: vec![sample_entry("t1", AgentState::Blocked, false)],
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        };
        let c1 = replay.checkpoint(&snap1);
        let c1_again = replay.checkpoint(&snap1);
        assert_eq!(c1, c1_again);
        assert_eq!(replay.find(&c1), Some(snap1));

        for i in 0..70u64 {
            let mut e = sample_entry(&format!("t{i}"), AgentState::Working, false);
            e.turn = i;
            let snap = TerminalInbox {
                entries: vec![e],
                fallback: None,
                handoff: None,
                approvals: Vec::new(),
            };
            let _ = replay.checkpoint(&snap);
        }
        assert!(replay.checkpoints.len() <= CHECKPOINT_COUNT);
        assert_eq!(replay.find(&c1), None);
    }

    #[test]
    fn display_snapshot_sanitizes_fields_truncates_and_evicts_idle_oldest_first() {
        let mut entry = sample_entry("t1", AgentState::Blocked, false);
        entry.title = "a".repeat(150);
        entry.agent = Some("b".repeat(150));
        entry.kind = Some("question".to_owned());
        entry.message = Some("secret prompt body".to_owned());
        entry.cwd = Some("/Users/dev/repos/my-project/".to_owned());
        entry.mark.pinned = true;

        let inbox = TerminalInbox {
            entries: vec![entry],
            fallback: Some(vec![InboxTerminal {
                reference: TerminalReference {
                    environment_id: "env-1".to_owned(),
                    core_id: "core-1".to_owned(),
                    address: "t1".to_owned(),
                },
                title: "fallback".to_owned(),
            }]),
            handoff: None,
            approvals: Vec::new(),
        };

        let snap = build_display_snapshot(&inbox);
        assert_eq!(snap.saved_at, 0);
        assert_eq!(snap.entries.len(), 1);
        let d = &snap.entries[0];
        assert_eq!(d.title.chars().count(), MAX_DISPLAY_LABEL_CHARS);
        assert_eq!(d.agent.chars().count(), MAX_DISPLAY_LABEL_CHARS);
        assert_eq!(d.cwd, "my-project");
        assert!(!d.mark.as_ref().unwrap().pinned);

        // Verify eviction prioritizes oldest Idle entries before Active/Attention entries.
        let mut many = Vec::new();
        for i in 0..55u64 {
            let mut e = sample_entry(&format!("t{i}"), AgentState::Working, false);
            e.group = if i < 10 {
                InboxGroup::Idle
            } else {
                InboxGroup::Attention
            };
            e.since = Some(100 + i);
            many.push(e);
        }
        let bounded = build_display_snapshot(&TerminalInbox {
            entries: many,
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        });
        assert_eq!(bounded.entries.len(), MAX_DISPLAY_ENTRIES);
        // Oldest 5 idle entries (`t0`..`t4`) evicted; `t5`..`t54` remain in original order.
        assert_eq!(bounded.entries[0].reference.as_ref().unwrap().address, "t5");
        assert_eq!(
            bounded.entries[49].reference.as_ref().unwrap().address,
            "t54"
        );
    }

    #[test]
    fn display_replay_deduplicates_identical_snapshots() {
        let mut replay = InboxDisplayReplay::new();
        let snap = build_display_snapshot(&TerminalInbox {
            entries: vec![sample_entry("t1", AgentState::Blocked, false)],
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        });
        let c1 = replay.checkpoint(&snap);
        let c2 = replay.checkpoint(&snap);
        assert_eq!(c1, c2);
        assert_eq!(replay.find(&c1), Some(snap));
    }
}
