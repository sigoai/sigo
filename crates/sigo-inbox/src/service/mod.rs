//! `InboxService` domain operations: GetInbox, MarkInbox, label writes, replay history,
//! quick reply handler attribution, display topic projection, and sequential `herdr.seen` /
//! `herdr.pinned` core label writes (ADR-0007, ADR-0014, ADR-0066, ADR-0072).

mod quick_reply;
mod rpc;
mod stream;

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::labels::{
    is_pinned, mark_unread_patch, parse_seen_turn, pin_label_patch, seen_label_patch,
    should_write_seen,
};
use herdr_client::types::{TerminalReadParams, TerminalState};
use sigo_protocol::terminals::v1::{
    GetInboxResponse, InboxHandlerInfo, InboxMarkAction as ProtoInboxMarkAction, MarkInboxRequest,
    MarkInboxResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::sync::MutexExt;
use tokio::sync::{Mutex, watch};

use crate::approvals::{OperationApproval, OperationApprovals};
use crate::config::Config;
use crate::handler::{HandlerHolder, InboxHandlerRecord};
use crate::handoff::DesktopHandoffTracker;
use crate::inbox::{AgentState, InboxGroup, TerminalInbox, inbox_group_of};
use crate::marks::{InboxEntryIdentity, InboxMarksStore, PersistedMarkAction};
use crate::ports::{AgentScreenPort, InboxAccessPort, InboxNotificationsPort, InboxScreen};
use crate::projection::AgentProjectionManager;
use crate::proto::{handler_to_proto, identity_from_proto, inbox_to_proto};
use crate::replay::{InboxDisplayReplay, InboxReplay};

pub use self::rpc::InboxRpcService;

const CORE_LABEL_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_HANDLER_RECORDS: usize = 512;
const SEEN_LOCK_STRIPES: usize = 64;
const SCREEN_PERMISSION_READ_TIMEOUT: Duration = Duration::from_secs(2);
const SCREEN_PERMISSION_RETRY_INTERVAL: Duration = Duration::from_millis(300);

/// The blocked request of a terminal that was answered last.
struct AnsweredRequest {
    turn: u64,
    blocked_at: u64,
    handler: InboxHandlerRecord,
}

/// Service owning local & Trusted-device `InboxService` operations with constructor-injected
/// immutable dependencies and bounded label-write lock stripes.
#[derive(Clone)]
pub struct InboxService {
    config: Config,
    agents: AgentProjectionManager,
    marks: InboxMarksStore,
    handoff: DesktopHandoffTracker,
    approvals: OperationApprovals,
    access: Arc<dyn InboxAccessPort>,
    notifications: Arc<dyn InboxNotificationsPort>,
    screen: Arc<dyn AgentScreenPort>,
    screen_read: Arc<watch::Sender<u64>>,
    replay: Arc<StdMutex<InboxReplay>>,
    display_replay: Arc<StdMutex<InboxDisplayReplay>>,
    handlers: Arc<StdMutex<HashMap<String, InboxHandlerRecord>>>,
    answered_requests: Arc<StdMutex<HashMap<String, AnsweredRequest>>>,
    seen_locks: Arc<[Mutex<()>]>,
}

impl InboxService {
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub fn new(
        config: Config,
        agents: AgentProjectionManager,
        marks: InboxMarksStore,
        handoff: DesktopHandoffTracker,
        approvals: OperationApprovals,
        access: Arc<dyn InboxAccessPort>,
        notifications: Arc<dyn InboxNotificationsPort>,
        screen: Arc<dyn AgentScreenPort>,
    ) -> Self {
        let seen_locks: Arc<[Mutex<()>]> = (0..SEEN_LOCK_STRIPES)
            .map(|_| Mutex::new(()))
            .collect::<Vec<_>>()
            .into();
        Self {
            config,
            agents,
            marks,
            handoff,
            approvals,
            access,
            notifications,
            screen,
            screen_read: Arc::new(watch::Sender::new(0)),
            replay: Arc::new(StdMutex::new(InboxReplay::new())),
            display_replay: Arc::new(StdMutex::new(InboxDisplayReplay::new())),
            handlers: Arc::new(StdMutex::new(HashMap::new())),
            answered_requests: Arc::new(StdMutex::new(HashMap::new())),
            seen_locks,
        }
    }

    fn subscribe_handoff(&self) -> watch::Receiver<u64> {
        self.handoff.subscribe()
    }

    fn subscribe_screen_read(&self) -> watch::Receiver<u64> {
        self.screen_read.subscribe()
    }

    /// Makes the streams read questions from the screen again. The core reports no change when an agent asks again
    /// within one request, so whoever finds another question tells everyone who may still show the earlier one.
    fn note_screen_read(&self) {
        self.screen_read
            .send_modify(|reads| *reads = reads.wrapping_add(1));
    }

    fn subscribe_approvals(&self) -> watch::Receiver<u64> {
        self.approvals.subscribe()
    }

    fn current_approvals(&self) -> Vec<OperationApproval> {
        self.approvals.snapshot()
    }

    fn decorate_with_handoff(&self, inbox: &TerminalInbox) -> TerminalInbox {
        let mut decorated = self.marks.decorate(inbox);
        decorated.handoff = self.handoff.current();
        decorated.approvals = self.current_approvals();
        decorated
    }

    pub fn marks(&self) -> &InboxMarksStore {
        &self.marks
    }

    /// Subscribes to broadcast Inbox domain events emitted by this service.
    pub fn subscribe_events(&self) -> tokio::sync::broadcast::Receiver<crate::config::InboxEvent> {
        self.config.subscribe_events()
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

    pub(crate) fn has_unresolved_screen_permission(&self, inbox: &TerminalInbox) -> bool {
        inbox.entries.iter().any(|entry| {
            entry.state == Some(AgentState::Blocked)
                && entry.permission.is_none()
                && !entry.reference.address.as_str().contains('/')
                && entry
                    .agent
                    .as_deref()
                    .is_some_and(|app| self.screen.asks_silently(app))
        })
    }

    /// Enriches blocked entries for screen-only permission adapters (ADR-0086, e.g. `agy`) with
    /// the parsed permission command and numbered options from the live terminal screen.
    pub(crate) async fn enrich_screen_permissions(&self, inbox: &mut TerminalInbox) {
        for entry in &mut inbox.entries {
            if entry.state != Some(AgentState::Blocked)
                || entry.permission.is_some()
                || entry.reference.address.as_str().contains('/')
            {
                continue;
            }
            let Some(app) = entry
                .agent
                .as_deref()
                .filter(|app| self.screen.asks_silently(app))
            else {
                continue;
            };
            let Ok(session) = self
                .find_core_session(entry.reference.core_id.as_ref())
                .await
            else {
                continue;
            };
            let Ok(Ok(read)) = tokio::time::timeout(
                SCREEN_PERMISSION_READ_TIMEOUT,
                session.terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: entry.reference.address.to_string(),
                }),
            )
            .await
            else {
                continue;
            };
            if let Some(InboxScreen::Asks(prompt)) = self.screen.read(app, &read.text) {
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

    /// Handles `InboxService/GetInbox`.
    pub async fn get_inbox(&self) -> Result<GetInboxResponse, Trailer> {
        let Some(mut inbox) = self.ensure_decorated().await else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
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
                codes::INVALID_REQUEST,
                "Missing Inbox entry identity.",
            ));
        };
        let Some(identity) = identity_from_proto(entry_proto) else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid Inbox entry identity.",
            ));
        };
        let local_env_id = self.agents.local_environment_id().await;
        if identity.reference.environment_id.to_string() != local_env_id {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Entry does not belong to this Environment.",
            ));
        }

        match action {
            ProtoInboxMarkAction::Unspecified => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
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
                self.persist_mark(PersistedMarkAction::Read, &identity)?;
            }
            ProtoInboxMarkAction::Unread => {
                self.persist_mark(PersistedMarkAction::Unread, &identity)?;
            }
            ProtoInboxMarkAction::Snooze => {
                self.persist_mark(PersistedMarkAction::Snooze, &identity)?;
            }
            ProtoInboxMarkAction::Unsnooze => {
                self.persist_mark(PersistedMarkAction::Unsnooze, &identity)?;
            }
            ProtoInboxMarkAction::Mute => {
                self.persist_mark(PersistedMarkAction::Mute, &identity)?;
            }
            ProtoInboxMarkAction::Unmute => {
                self.persist_mark(PersistedMarkAction::Unmute, &identity)?;
            }
        }

        Ok(MarkInboxResponse { marked: true })
    }

    fn persist_mark(
        &self,
        action: PersistedMarkAction,
        identity: &InboxEntryIdentity,
    ) -> Result<(), Trailer> {
        self.marks.mark(action, identity).map_err(|err| {
            Trailer::error(
                StatusCode::Internal,
                "",
                format!("Failed to persist mark: {err}"),
            )
        })
    }

    fn terminal_lock(&self, core_id: &str, address: &str) -> &Mutex<()> {
        let mut hash = 0u64;
        for byte in core_id.bytes().chain([0]).chain(address.bytes()) {
            hash = hash.wrapping_mul(31).wrapping_add(u64::from(byte));
        }
        #[expect(
            clippy::cast_possible_truncation,
            reason = "only the low bits of the hash pick a lock stripe"
        )]
        let index = (hash as usize) % self.seen_locks.len();
        #[expect(
            clippy::indexing_slicing,
            reason = "`index` is reduced modulo `seen_locks.len()`, which is the nonzero `SEEN_LOCK_STRIPES`"
        )]
        &self.seen_locks[index]
    }

    async fn find_core_session(
        &self,
        core_id: &str,
    ) -> Result<herdr_client::session::CoreSession, Trailer> {
        self.agents
            .core()
            .find_core_session(core_id)
            .await
            .map(|entry| entry.session)
            .ok_or_else(|| {
                Trailer::error(
                    StatusCode::Unavailable,
                    codes::CORE_UNAVAILABLE,
                    "Target herdr-core instance is unavailable.",
                )
            })
    }

    /// Sequentially verifies and writes `herdr.seen=<turn>` for a completed turn, matching
    /// `contexts/terminals/src/infrastructure/core-inbox.ts:markAgentSeen`.
    async fn mark_agent_seen(&self, identity: &InboxEntryIdentity) -> Result<(), Trailer> {
        let lock = self.terminal_lock(
            identity.reference.core_id.as_ref(),
            identity.reference.address.as_ref(),
        );
        let _guard = lock.lock().await;

        let session = self
            .find_core_session(identity.reference.core_id.as_ref())
            .await?;
        let terminal = tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_get(&identity.reference.address.to_string()),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Timed out reading terminal from herdr-core.",
            )
        })?
        .map_err(|err| {
            if matches!(err, herdr_client::error::CoreError::Rpc(ref r) if r.is_not_found()) {
                return Trailer::ok();
            }
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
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
            session.terminal_label(
                &identity.reference.address.to_string(),
                seen_label_patch(identity.turn),
            ),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Timed out writing herdr.seen label.",
            )
        })?
        .map_err(|err| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                format!("Failed to write herdr.seen label: {err}"),
            )
        })?;
        Ok(())
    }

    async fn mark_agent_unread(&self, identity: &InboxEntryIdentity) -> Result<(), Trailer> {
        let Some(patch) = mark_unread_patch(identity.turn) else {
            return Ok(());
        };
        let lock = self.terminal_lock(
            identity.reference.core_id.as_ref(),
            identity.reference.address.as_ref(),
        );
        let _guard = lock.lock().await;
        let session = self
            .find_core_session(identity.reference.core_id.as_ref())
            .await?;
        let terminal = tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_get(&identity.reference.address.to_string()),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Timed out reading terminal from herdr-core.",
            )
        })?
        .map_err(|err| {
            if matches!(err, herdr_client::error::CoreError::Rpc(ref r) if r.is_not_found()) {
                return Trailer::ok();
            }
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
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
            session.terminal_label(&identity.reference.address.to_string(), patch),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Timed out writing herdr.seen label.",
            )
        })?
        .map_err(|err| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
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
        let lock = self.terminal_lock(
            identity.reference.core_id.as_ref(),
            identity.reference.address.as_ref(),
        );
        let _guard = lock.lock().await;
        let session = self
            .find_core_session(identity.reference.core_id.as_ref())
            .await?;
        let terminal = tokio::time::timeout(
            CORE_LABEL_TIMEOUT,
            session.terminal_get(&identity.reference.address.to_string()),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Timed out reading terminal from herdr-core.",
            )
        })?
        .map_err(|err| {
            if matches!(err, herdr_client::error::CoreError::Rpc(ref r) if r.is_not_found()) {
                return Trailer::ok();
            }
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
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
            session.terminal_label(
                &identity.reference.address.to_string(),
                pin_label_patch(pinned),
            ),
        )
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Timed out writing herdr.pinned label.",
            )
        })?
        .map_err(|err| {
            Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                format!("Failed to write herdr.pinned label: {err}"),
            )
        })?;
        Ok(())
    }
    fn handler_since(
        &self,
        core_id: &str,
        address: &str,
        blocked_at: u64,
    ) -> Option<InboxHandlerInfo> {
        let key = format!("{core_id}\0{address}");
        self.handlers
            .lock_unpoisoned()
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
        let mut guard = self.handlers.lock_unpoisoned();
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

    fn restore_handler(&self, core_id: &str, address: &str, previous: Option<InboxHandlerRecord>) {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.handlers.lock_unpoisoned();
        match previous {
            Some(rec) => {
                guard.insert(key, rec);
            }
            None => {
                guard.remove(&key);
            }
        }
    }

    /// Remembers who answered the request, so that a second answer finds it handled.
    pub fn record_answered_request(
        &self,
        core_id: &str,
        address: &str,
        (turn, blocked_at): (u64, u64),
        holder: HandlerHolder,
        input: Option<sigo_protocol::terminals::v1::InboxQuickReplyInput>,
    ) {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.answered_requests.lock_unpoisoned();
        if guard.len() >= MAX_HANDLER_RECORDS
            && !guard.contains_key(&key)
            && let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, answered)| answered.handler.at)
                .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest_key);
        }
        guard.insert(
            key,
            AnsweredRequest {
                turn,
                blocked_at,
                handler: InboxHandlerRecord {
                    holder,
                    at: self.config.now_ms(),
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
            .lock_unpoisoned()
            .get(&key)
            .filter(|answered| (answered.turn, answered.blocked_at) == (turn, blocked_at))
            .map(|answered| handler_to_proto(&answered.handler))
    }

    /// This device answers the terminal's request in Chat: Quick replies wait until the guard is dropped, and the
    /// device is not told that somebody else handled the request.
    pub async fn hold_replies(
        &self,
        core_id: &str,
        address: &str,
        session_id: &str,
    ) -> tokio::sync::MutexGuard<'_, ()> {
        let guard = self.terminal_lock(core_id, address).lock().await;
        let request = self.agents.current().and_then(|projected| {
            projected
                .inbox
                .entries
                .iter()
                .find(|entry| {
                    entry.reference.core_id.as_str() == core_id
                        && entry.reference.address.as_str() == address
                })
                .and_then(|entry| entry.request.clone())
        });
        if let Some(request) = request {
            self.notifications.record_replied(session_id, &request);
        }
        guard
    }

    /// Credits Chat input so subsequent stale checks know `holder` interacted with this terminal.
    pub fn credit_chat_handler(&self, core_id: &str, address: &str, holder: HandlerHolder) {
        let _ = self.record_handler(
            core_id,
            address,
            InboxHandlerRecord {
                holder,
                at: self.config.now_ms(),
                input: None,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::display::{MAX_DISPLAY_ENTRIES, MAX_DISPLAY_LABEL_CHARS, build_display_snapshot};
    use crate::inbox::{InboxEntry, InboxMark, InboxTerminal, TerminalReference};
    use crate::replay::{CHECKPOINT_COUNT, InboxDiff, diff_inbox};

    fn sample_entry(address: &str, state: AgentState, read: bool) -> InboxEntry {
        InboxEntry {
            reference: TerminalReference::try_new(
                "env-1".to_owned(),
                "core-1".to_owned(),
                address.to_owned(),
            )
            .unwrap(),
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
                reference: TerminalReference::try_new(
                    "env-1".to_owned(),
                    "core-1".to_owned(),
                    "t1".to_owned(),
                )
                .unwrap(),
                title: "plain".to_owned(),
            }]),
            handoff: None,
            approvals: Vec::new(),
        };
        assert_eq!(diff_inbox(&fallback, &fallback), Vec::<InboxDiff>::new());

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
            matches!(diffs[0], InboxDiff::Entry(ref e) if e.reference.address.as_str() == "t1" && e.mark.read)
        );
        assert!(
            matches!(diffs[1], InboxDiff::Entry(ref e) if e.reference.address.as_str() == "t2")
        );

        let removed = TerminalInbox {
            entries: vec![sample_entry("t2", AgentState::Working, false)],
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        };
        let rem_diffs = diff_inbox(&updated, &removed);
        assert_eq!(rem_diffs.len(), 1);
        assert!(matches!(rem_diffs[0], InboxDiff::Removed(ref r) if r.address.as_str() == "t1"));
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
                reference: TerminalReference::try_new(
                    "env-1".to_owned(),
                    "core-1".to_owned(),
                    "t1".to_owned(),
                )
                .unwrap(),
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
        assert_eq!(
            bounded.entries[0].reference.as_ref().unwrap().terminal_id,
            "t5"
        );
        assert_eq!(
            bounded.entries[49].reference.as_ref().unwrap().terminal_id,
            "t54"
        );
    }

    #[test]
    fn display_budget_preserves_utf8_and_explicit_zero_values() {
        let mut entry = sample_entry("t1", AgentState::Blocked, false);
        entry.title = "界".to_owned();
        entry.created_at = Some(0);
        entry.since = None;
        entry.progress = Some(0);
        entry.mark.reminded_at = Some(0);
        let snapshot = build_display_snapshot(&TerminalInbox {
            entries: vec![entry],
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        });
        let json = serde_json::to_string(&crate::display::DisplaySnapshot::new(&snapshot.entries))
            .unwrap();
        assert_eq!(
            json,
            r#"{"savedAt":0,"entries":[{"reference":{"environmentId":"env-1","coreId":"core-1","terminalId":"t1"},"createdAt":0,"group":"attention","state":"blocked","title":"界","agent":"claude","kind":null,"cwd":null,"progress":0,"since":null,"turn":1,"parent":null,"mark":{"read":false,"snoozedUntil":null,"remindedAt":0,"muted":false}}]}"#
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
