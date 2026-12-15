//! `InboxService` Protobuf RPC handlers (`GetInbox`, `StreamInbox`, `MarkInbox`), replay cursor
//! ring, entry diffing, `herdr.seen`/`herdr.pinned` core label updates, and local early-subscribe
//! server push streams (ADR-0014, ADR-0066, ADR-0072).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::labels::{
    is_pinned, mark_unread_patch, parse_seen_turn, pin_label_patch, seen_label_patch,
    should_write_seen,
};
use herdr_client::types::TerminalState;
use prost::Message;
use sigo_channel::mux_frames::StreamPriority;
use sigo_channel::rpc::{
    RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, ServerPushStream, StatusCode,
    Trailer,
};
use sigo_protocol::terminals::v1::{
    AgentRequest, AgentTerminalRef, GetInboxRequest, GetInboxResponse, InboxCursor,
    InboxEntry as ProtoInboxEntry, InboxEntryIdentity as ProtoInboxEntryIdentity,
    InboxFallbackTerminal, InboxMark as ProtoInboxMark, InboxMarkAction as ProtoInboxMarkAction,
    InboxRemoved, InboxResumed, InboxSnapshot, MarkInboxRequest, MarkInboxResponse,
    StreamInboxRequest, StreamInboxResponse, stream_inbox_response,
};
use sigo_protocol::{
    DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_INVALID_REQUEST, METHOD_INBOX_GET, METHOD_INBOX_MARK,
    METHOD_INBOX_STREAM,
};
use tokio::sync::{Mutex, watch};
use uuid::Uuid;

use crate::access::SessionCaller;
use crate::agents::inbox::{
    AgentState, InboxEntry, InboxGroup, TerminalInbox, TerminalReference, inbox_group_of,
};
use crate::agents::inbox_store::{InboxEntryIdentity, InboxMarksStore, PersistedMarkAction};
use crate::agents::projection::AgentProjectionManager;
use crate::peer::PeerCredentials;
use crate::rpc_server::DaemonRpcState;

const CHECKPOINT_COUNT: usize = 64;
const CHECKPOINT_BYTES: usize = 2 * 1024 * 1024;
const MAX_INBOX_FRAME_BYTES: usize = 4 * 1024 * 1024;
const CORE_LABEL_TIMEOUT: Duration = Duration::from_secs(15);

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

/// Service owning local & Trusted-device `InboxService` operations, replay history, and sequential
/// `herdr.seen` / `herdr.pinned` core label writes.
#[derive(Clone)]
pub struct InboxService {
    agents: AgentProjectionManager,
    marks: InboxMarksStore,
    replay: Arc<StdMutex<InboxReplay>>,
    seen_locks: Arc<StdMutex<HashMap<String, Arc<Mutex<()>>>>>,
}

impl InboxService {
    pub fn new(agents: AgentProjectionManager, marks: InboxMarksStore) -> Self {
        Self {
            agents,
            marks,
            replay: Arc::new(StdMutex::new(InboxReplay::new())),
            seen_locks: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    pub fn marks(&self) -> &InboxMarksStore {
        &self.marks
    }

    /// Returns the latest marks-decorated `TerminalInbox`, or `None` if no core is connected.
    pub fn current_decorated(&self) -> Option<TerminalInbox> {
        let projected = self.agents.current()?;
        Some(self.marks.decorate(&projected.inbox))
    }

    /// Waits briefly for initial projection (or reads fresh from core) and applies marks.
    pub async fn ensure_decorated(&self) -> Option<TerminalInbox> {
        let projected = self.agents.ensure_projected().await?;
        Some(self.marks.decorate(&projected.inbox))
    }

    /// Handles `InboxService/GetInbox`.
    pub async fn get_inbox(&self) -> Result<GetInboxResponse, Trailer> {
        let Some(inbox) = self.ensure_decorated().await else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };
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
            || Some(terminal.created_ms) != identity.created_at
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
            || Some(terminal.created_ms) != identity.created_at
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
            || (identity.created_at.is_some() && Some(terminal.created_ms) != identity.created_at)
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

        let Some(mut previous) = self.ensure_decorated().await else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };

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

            let Some(next) = self.current_decorated() else {
                // Keep stream open across transient core restarts / stop-start outages;
                // emit a full resync snapshot once core reconnects.
                saw_outage = true;
                continue;
            };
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

    /// Spawns a server-initiated early-subscribe push stream (even stream ID, ADR-0066 / ADR-0072)
    /// pushing the current decorated Inbox snapshot and subsequent deltas immediately upon mux open.
    pub fn spawn_early_subscribe(
        &self,
        server: &RpcServer,
        mut close_rx: watch::Receiver<bool>,
    ) -> Option<tokio::task::JoinHandle<()>> {
        let push = server
            .open_server_stream(
                METHOD_INBOX_STREAM,
                "early-subscribe",
                StreamPriority::Metadata,
                false,
            )
            .ok()?;
        let service = self.clone();
        Some(tokio::spawn(async move {
            service.run_early_push_stream(push, &mut close_rx).await;
        }))
    }

    async fn run_early_push_stream(
        &self,
        push: ServerPushStream,
        close_rx: &mut watch::Receiver<bool>,
    ) {
        let mut proj_rx = self.agents.subscribe_version();
        let mut marks_rx = self.marks.subscribe();

        // Wait for the first available snapshot (immediate if core is already connected).
        let mut previous = loop {
            if let Some(current) = self.current_decorated() {
                break current;
            }
            let wait_outcome = tokio::select! {
                _ = push.cancelled() => 0u8,
                _ = close_rx.wait_for(|&v| v) => 1u8,
                res = proj_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
            };
            match wait_outcome {
                0 => return,
                1 => {
                    let _ = push.finish_ok().await;
                    return;
                }
                _ => {}
            }
        };

        let initial_frames = self.build_frames(None, &previous, true, true);
        for frame in initial_frames {
            if frame.encoded_len() > MAX_INBOX_FRAME_BYTES || push.send(&frame).await.is_err() {
                push.reset();
                return;
            }
        }

        let mut saw_outage = false;
        loop {
            let wait_outcome = tokio::select! {
                _ = push.cancelled() => 0u8,
                _ = close_rx.wait_for(|&v| v) => 1u8,
                res = proj_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                res = marks_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
            };
            match wait_outcome {
                0 => return,
                1 => {
                    let _ = push.finish_ok().await;
                    return;
                }
                _ => {}
            }

            let Some(next) = self.current_decorated() else {
                saw_outage = true;
                continue;
            };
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
        };
        assert!(diff_inbox(&fallback, &fallback).is_empty());

        let one = TerminalInbox {
            entries: vec![sample_entry("t1", AgentState::Blocked, false)],
            fallback: None,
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
            };
            let _ = replay.checkpoint(&snap);
        }
        assert!(replay.checkpoints.len() <= CHECKPOINT_COUNT);
        assert_eq!(replay.find(&c1), None);
    }
}
