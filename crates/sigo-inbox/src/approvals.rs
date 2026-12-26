//! In-memory Operation Approval state machine for Agent-context protected writes (ADR-0063, ADR-0072).
//!
//! Mirrors `apps/host-daemon/src/operation-approvals.ts`:
//! - Up to 64 concurrent requests, 120s expiry, 30s settled retention, 30s execution budget.
//! - One-time atomic consumption on approval (executor closure is taken synchronously under lock
//!   before the first `.await`).
//! - Account-link scope fencing so unlinking/re-linking invalidates pending requests.
//! - Fail-closed admission: `Unknown` caller context returns `CallerIdentityUnavailable` without
//!   executing the operation.

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use sigo_environment_store::EnvironmentStore;
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::BoxFuture;
use sigo_types::error::codes;
use sigo_types::id::ApprovalRequestId;
use sigo_types::peer::PeerCredentials;
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;
use tokio::sync::watch;
use uuid::Uuid;

use crate::agent_context::AgentContext;
use crate::config::{Config, InboxEvent};
use crate::inbox::TerminalReference;
use crate::ports::CallerClassifierPort;

pub const MAX_APPROVAL_REQUESTS: usize = 64;
pub const APPROVAL_REQUEST_LIFETIME_MS: u64 = 120_000;
pub const APPROVAL_SETTLED_LIFETIME_MS: u64 = 30_000;
pub const APPROVAL_MAX_EXECUTION_MS: u64 = 30_000;

/// Lifecycle state of an Operation Approval surfaced in Inbox.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OperationApprovalState {
    Pending,
    Executing,
    Approved,
    Declined,
    Expired,
    Unavailable,
    OutcomeUnknown,
}

impl OperationApprovalState {
    pub const fn to_proto(self) -> i32 {
        use sigo_protocol::terminals::v1::OperationApprovalState as ProtoState;
        match self {
            Self::Pending => ProtoState::Pending as i32,
            Self::Executing => ProtoState::Executing as i32,
            Self::Approved => ProtoState::Approved as i32,
            Self::Declined => ProtoState::Declined as i32,
            Self::Expired => ProtoState::Expired as i32,
            Self::Unavailable => ProtoState::Unavailable as i32,
            Self::OutcomeUnknown => ProtoState::OutcomeUnknown as i32,
        }
    }
}

/// Human decision submitted via `InboxService/DecideOperationApproval`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OperationApprovalDecision {
    Approve,
    Decline,
}

/// User-facing approval card surfaced in `InboxSnapshot.approvals`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OperationApproval {
    pub id: ApprovalRequestId,
    pub origin: String,
    pub agent: String,
    pub terminal: TerminalReference,
    pub action: String,
    pub target: String,
    pub created_at: UnixMs,
    pub expires_at: UnixMs,
    pub state: OperationApprovalState,
    pub decided_by: Option<String>,
    pub explainer: Option<ExplainerApprovalTarget>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplainerApprovalTarget {
    pub id: String,
    pub version: u32,
    pub thumbnail: bool,
    pub workspace_name: Option<String>,
    pub member_count: Option<u32>,
}

/// Action/target display facts describing the guarded operation.
#[derive(Debug, Clone)]
pub struct OperationApprovalFacts {
    pub action: String,
    pub target: String,
}

/// Admission error returned when a guarded operation does not run immediately.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OperationAdmissionError {
    ApprovalRequired { request_id: ApprovalRequestId },
    CallerIdentityUnavailable,
    ApprovalUnavailable,
}

impl OperationAdmissionError {
    /// Converts this admission rejection into a structured Protobuf RPC `Trailer`.
    pub fn into_trailer(self) -> Trailer {
        match self {
            Self::ApprovalRequired { request_id } => {
                let mut details = HashMap::new();
                details.insert("request_id".to_owned(), request_id.into_inner());
                Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::APPROVAL_REQUIRED,
                    "The operation requires approval in Inbox.",
                )
                .with_details(details)
            }
            Self::CallerIdentityUnavailable => Trailer::error(
                StatusCode::FailedPrecondition,
                codes::CALLER_IDENTITY_UNAVAILABLE,
                "The Computer service could not verify the calling process.",
            ),
            Self::ApprovalUnavailable => Trailer::error(
                StatusCode::FailedPrecondition,
                codes::APPROVAL_UNAVAILABLE,
                "The Computer service could not create an approval Request.",
            ),
        }
    }
}

/// Outcome of running a deferred operation after a human clicks Approve.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalExecutionOutcome {
    Succeeded,
    Unavailable,
    OutcomeUnknown,
}

/// Approver authority for `OperationApprovals::decide`.
pub struct ApprovalAuthority {
    pub label: String,
    pub revocation_rx: Option<watch::Receiver<bool>>,
    pub cancel_token: Option<tokio_util::sync::CancellationToken>,
    pub is_active: Box<dyn Fn() -> BoxFuture<'static, bool> + Send + Sync>,
}

impl ApprovalAuthority {
    pub fn local_owner() -> Self {
        Self {
            label: "This computer".to_owned(),
            revocation_rx: None,
            cancel_token: None,
            is_active: Box::new(|| Box::pin(std::future::ready(true))),
        }
    }

    pub async fn active(&self) -> bool {
        if !(self.is_active)().await {
            return false;
        }
        if self.revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            return false;
        }
        if self
            .cancel_token
            .as_ref()
            .is_some_and(tokio_util::sync::CancellationToken::is_cancelled)
        {
            return false;
        }
        true
    }
}

type ExecuteFn = Box<dyn FnOnce() -> BoxFuture<'static, ApprovalExecutionOutcome> + Send>;

struct PendingEntry {
    view: OperationApproval,
    execute: Option<ExecuteFn>,
    scope: String,
    timer: Option<tokio::task::JoinHandle<()>>,
}

struct ApprovalsInner {
    /// Records in insertion order; `snapshot()` returns reversed (newest first).
    order: Vec<ApprovalRequestId>,
    records: HashMap<ApprovalRequestId, PendingEntry>,
    shutdown: bool,
}

/// Strips control sequences and Unicode bidi overrides while keeping localized names intact.
pub fn sanitize_display(value: &str, fallback: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|ch| {
            if ch.is_control()
                || ('\u{202a}'..='\u{202e}').contains(&ch)
                || ('\u{2066}'..='\u{2069}').contains(&ch)
            {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let trimmed: String = cleaned.trim().chars().take(160).collect();
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed
    }
}

/// Computes the account-link scope string used to fence pending Operation Approvals across
/// unlink/re-link transitions (mirrors `daemon-workbench-services.ts`).
pub async fn account_link_scope(state_dir: &Path) -> String {
    match EnvironmentStore::new(state_dir).read_link_snapshot().await {
        Ok(Some(snap)) => format!(
            "{}\0{}\0{}\0{:?}",
            snap.service_origin,
            snap.account_id,
            snap.linked_at,
            snap.ended.map(|ended| ended.at)
        ),
        _ => String::new(),
    }
}

/// The authorization fence sampled before and after classification and before execution.
#[derive(Clone)]
pub enum ApprovalScope {
    /// The CLI can update the link in another process. Read the durable value at every guard.
    AccountLink(PathBuf),
    Watched(watch::Receiver<String>),
}

impl ApprovalScope {
    async fn current(&self) -> String {
        match self {
            Self::AccountLink(state_dir) => account_link_scope(state_dir).await,
            Self::Watched(scope) => scope.borrow().clone(),
        }
    }
}

/// Shared Operation Approval registry and admission gate.
#[derive(Clone)]
pub struct OperationApprovals {
    inner: Arc<StdMutex<ApprovalsInner>>,
    version_tx: Arc<watch::Sender<u64>>,
    config: Config,
    origin: String,
    classifier: Arc<dyn CallerClassifierPort>,
    scope: ApprovalScope,
    shutdown_rx: watch::Receiver<bool>,
    request_lifetime: Duration,
    settled_lifetime: Duration,
    max_execution: Duration,
}

impl OperationApprovals {
    /// Creates a production `OperationApprovals` wired to live `herdr-core` attribution and
    /// account-link scope fencing.
    pub fn new(
        config: Config,
        classifier: Arc<dyn CallerClassifierPort>,
        origin: String,
        scope: ApprovalScope,
        shutdown_rx: watch::Receiver<bool>,
    ) -> Self {
        Self::with_timings(
            config,
            classifier,
            origin,
            scope,
            shutdown_rx,
            Duration::from_millis(APPROVAL_REQUEST_LIFETIME_MS),
            Duration::from_millis(APPROVAL_SETTLED_LIFETIME_MS),
            Duration::from_millis(APPROVAL_MAX_EXECUTION_MS),
        )
    }

    /// Creates an `OperationApprovals` with injectable ports and timings for deterministic testing.
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub fn with_timings(
        config: Config,
        classifier: Arc<dyn CallerClassifierPort>,
        origin: String,
        scope: ApprovalScope,
        shutdown_rx: watch::Receiver<bool>,
        request_lifetime: Duration,
        settled_lifetime: Duration,
        max_execution: Duration,
    ) -> Self {
        let (version_tx, _) = watch::channel(0u64);
        let approvals = Self {
            inner: Arc::new(StdMutex::new(ApprovalsInner {
                order: Vec::new(),
                records: HashMap::new(),
                shutdown: *shutdown_rx.borrow(),
            })),
            version_tx: Arc::new(version_tx),
            config,
            origin,
            classifier,
            scope,
            shutdown_rx: shutdown_rx.clone(),
            request_lifetime,
            settled_lifetime,
            max_execution,
        };
        if tokio::runtime::Handle::try_current().is_ok() {
            let mgr = approvals.clone();
            let mut rx = shutdown_rx;
            approvals.config.tasks.spawn(async move {
                if rx.wait_for(|&v| v).await.is_ok() {
                    mgr.shutdown_clear();
                }
            });
        }
        approvals
    }

    fn bump_version(&self) {
        let next = self.version_tx.borrow().wrapping_add(1);
        let _ = self.version_tx.send(next);
        self.config.publish_event(InboxEvent::ApprovalsChanged);
    }

    fn shutdown_clear(&self) {
        {
            let mut guard = self.inner.lock_unpoisoned();
            guard.shutdown = true;
            for (_, mut entry) in guard.records.drain() {
                if let Some(timer) = entry.timer.take() {
                    timer.abort();
                }
                entry.execute = None;
            }
            guard.order.clear();
        }
        self.bump_version();
    }

    /// Subscribes to monotonic change ticks whenever approvals are created, settled, or evicted.
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.version_tx.subscribe()
    }

    /// Returns all active and recently settled approvals, newest first.
    pub fn snapshot(&self) -> Vec<OperationApproval> {
        let guard = self.inner.lock_unpoisoned();
        guard
            .order
            .iter()
            .rev()
            .filter_map(|id| guard.records.get(id).map(|entry| entry.view.clone()))
            .collect()
    }

    fn settle_entry(
        &self,
        entry: &mut PendingEntry,
        id: &ApprovalRequestId,
        state: OperationApprovalState,
        decided_by: Option<String>,
    ) -> OperationApproval {
        if let Some(timer) = entry.timer.take() {
            timer.abort();
        }
        entry.execute = None;
        entry.view.state = state;
        if let Some(actor) = decided_by {
            entry.view.decided_by = Some(actor);
        }
        let view = entry.view.clone();
        let mgr = self.clone();
        let remove_id = id.to_owned();
        let settled_lifetime = self.settled_lifetime;
        if tokio::runtime::Handle::try_current().is_ok() {
            entry.timer = Some(self.config.tasks.spawn(async move {
                tokio::time::sleep(settled_lifetime).await;
                mgr.remove_record(&remove_id);
            }));
        }
        view
    }

    fn remove_record(&self, id: &ApprovalRequestId) {
        let removed = {
            let mut guard = self.inner.lock_unpoisoned();
            if let Some(mut entry) = guard.records.remove(id) {
                if let Some(timer) = entry.timer.take() {
                    timer.abort();
                }
                guard.order.retain(|existing| existing != id);
                true
            } else {
                false
            }
        };
        if removed {
            self.bump_version();
        }
    }

    fn expire_if_pending(&self, id: &ApprovalRequestId) {
        let changed = {
            let mut guard = self.inner.lock_unpoisoned();
            match guard.records.get_mut(id) {
                Some(entry) if entry.view.state == OperationApprovalState::Pending => {
                    self.settle_entry(entry, id, OperationApprovalState::Expired, None);
                    true
                }
                _ => false,
            }
        };
        if changed {
            self.bump_version();
        }
    }

    /// Classifies a local Unix caller against live `herdr-core` panes (fail-closed).
    pub async fn classify(&self, peer: PeerCredentials) -> AgentContext {
        self.classifier.classify(peer).await
    }

    /// Gates a protected operation for `peer`:
    /// - Native Unix socket peers are classified fail-closed via `classify_native_caller`:
    ///   - `Ordinary` -> runs `immediate()` now and returns `Ok(T)`.
    ///   - `Unknown` -> returns `Err(CallerIdentityUnavailable)` without running anything.
    ///   - `Agent(pane)` -> creates a pending Inbox Request wrapping `deferred`, returns
    ///     `Err(ApprovalRequired { request_id })` without running the operation yet.
    pub async fn admit<T, FI, FutI, FD, FutD>(
        &self,
        peer: &PeerCredentials,
        facts: OperationApprovalFacts,
        immediate: FI,
        deferred: FD,
    ) -> Result<T, OperationAdmissionError>
    where
        FI: FnOnce() -> FutI,
        FutI: Future<Output = T>,
        FD: FnOnce() -> FutD + Send + 'static,
        FutD: Future<Output = ApprovalExecutionOutcome> + Send + 'static,
    {
        if *self.shutdown_rx.borrow() {
            return Err(OperationAdmissionError::ApprovalUnavailable);
        }

        let captured_scope = self.scope.current().await;
        let context = self.classifier.classify(peer.clone()).await;
        // Boxed: this future holds `immediate`'s future a second time.
        Box::pin(self.admit_classified(context, captured_scope, facts, None, immediate, deferred))
            .await
    }

    pub async fn admit_classified<T, FI, FutI, FD, FutD>(
        &self,
        context: AgentContext,
        captured_scope: String,
        facts: OperationApprovalFacts,
        explainer: Option<ExplainerApprovalTarget>,
        immediate: FI,
        deferred: FD,
    ) -> Result<T, OperationAdmissionError>
    where
        FI: FnOnce() -> FutI,
        FutI: Future<Output = T>,
        FD: FnOnce() -> FutD + Send + 'static,
        FutD: Future<Output = ApprovalExecutionOutcome> + Send + 'static,
    {
        if captured_scope != self.scope.current().await || *self.shutdown_rx.borrow() {
            return Err(OperationAdmissionError::ApprovalUnavailable);
        }
        match context {
            AgentContext::Unknown | AgentContext::Bot => {
                Err(OperationAdmissionError::CallerIdentityUnavailable)
            }
            AgentContext::Ordinary => Ok(immediate().await),
            AgentContext::Agent(pane) => {
                let id = Uuid::new_v4()
                    .to_string()
                    .parse::<ApprovalRequestId>()
                    .map_err(|_| OperationAdmissionError::ApprovalUnavailable)?;
                let created_at = UnixMs(self.config.clock.now().0);
                let lifetime_ms =
                    u64::try_from(self.request_lifetime.as_millis()).unwrap_or(u64::MAX);
                let view = OperationApproval {
                    id: id.clone(),
                    origin: sanitize_display(&self.origin, "This computer"),
                    agent: sanitize_display(pane.agent.as_deref().unwrap_or(""), "Coding agent"),
                    terminal: pane.terminal,
                    action: sanitize_display(&facts.action, "Operation"),
                    target: sanitize_display(&facts.target, "Target unavailable"),
                    created_at,
                    expires_at: created_at.saturating_add(Duration::from_millis(lifetime_ms)),
                    state: OperationApprovalState::Pending,
                    decided_by: None,
                    explainer,
                };
                let execute: ExecuteFn = Box::new(move || Box::pin(deferred()));

                {
                    let mut guard = self.inner.lock_unpoisoned();
                    if guard.shutdown || guard.records.len() >= MAX_APPROVAL_REQUESTS {
                        return Err(OperationAdmissionError::ApprovalUnavailable);
                    }
                    let mgr = self.clone();
                    let expire_id = id.clone();
                    let request_lifetime = self.request_lifetime;
                    let timer = tokio::runtime::Handle::try_current().ok().map(|_| {
                        self.config.tasks.spawn(async move {
                            tokio::time::sleep(request_lifetime).await;
                            mgr.expire_if_pending(&expire_id);
                        })
                    });
                    guard.order.push(id.clone());
                    guard.records.insert(
                        id.clone(),
                        PendingEntry {
                            view,
                            execute: Some(execute),
                            scope: captured_scope,
                            timer,
                        },
                    );
                }
                self.bump_version();
                Err(OperationAdmissionError::ApprovalRequired { request_id: id })
            }
        }
    }

    /// Decides a pending Operation Approval (`approve` or `decline`).
    ///
    /// Returns `None` if `id` does not exist, the authority is no longer active, or the daemon is
    /// shutting down. Repeated calls on an already-settled or executing request return its current
    /// view without executing again (strict one-time consumption).
    pub async fn decide(
        &self,
        id: &ApprovalRequestId,
        decision: OperationApprovalDecision,
        authority: ApprovalAuthority,
    ) -> Option<OperationApproval> {
        enum Claimed {
            Immediate(Box<OperationApproval>),
            Missing,
            Execute {
                exec: ExecuteFn,
                expected_scope: String,
            },
        }

        if !authority.active().await || *self.shutdown_rx.borrow() {
            return None;
        }
        let actor = sanitize_display(&authority.label, "Trusted device");
        let now = self.config.clock.now();

        let claimed = {
            let mut guard = self.inner.lock_unpoisoned();
            if guard.shutdown {
                return None;
            }
            let entry = guard.records.get_mut(id)?;
            if entry.view.state != OperationApprovalState::Pending {
                Claimed::Immediate(Box::new(entry.view.clone()))
            } else if entry.view.expires_at <= now {
                let view = self.settle_entry(entry, id, OperationApprovalState::Expired, None);
                Claimed::Immediate(Box::new(view))
            } else if decision == OperationApprovalDecision::Decline {
                let view = self.settle_entry(
                    entry,
                    id,
                    OperationApprovalState::Declined,
                    Some(actor.clone()),
                );
                Claimed::Immediate(Box::new(view))
            } else if let Some(exec) = entry.execute.take() {
                // Claim synchronously before the first await and discard the executable closure.
                if let Some(timer) = entry.timer.take() {
                    timer.abort();
                }
                entry.view.state = OperationApprovalState::Executing;
                entry.view.decided_by = Some(actor.clone());
                Claimed::Execute {
                    exec,
                    expected_scope: entry.scope.clone(),
                }
            } else {
                Claimed::Missing
            }
        };

        match claimed {
            Claimed::Missing => None,
            Claimed::Immediate(view) => {
                self.bump_version();
                Some(*view)
            }
            Claimed::Execute {
                exec,
                expected_scope,
            } => {
                self.bump_version();

                let mut shutdown_rx = self.shutdown_rx.clone();
                let mut rev_rx = authority.revocation_rx.clone();
                let max_execution = self.max_execution;

                let final_state = if self.scope.current().await != expected_scope
                    || !authority.active().await
                    || *shutdown_rx.borrow()
                {
                    OperationApprovalState::Unavailable
                } else {
                    let fut = exec();
                    tokio::select! {
                        outcome = tokio::time::timeout(max_execution, fut) => {
                            match outcome {
                                Ok(ApprovalExecutionOutcome::Succeeded) => OperationApprovalState::Approved,
                                Ok(ApprovalExecutionOutcome::Unavailable) => OperationApprovalState::Unavailable,
                                Ok(ApprovalExecutionOutcome::OutcomeUnknown) | Err(_) => OperationApprovalState::OutcomeUnknown,
                                }
                        }
                        _ = shutdown_rx.wait_for(|&v| v) => OperationApprovalState::Unavailable,
                        () = async {
                            if let Some(ref mut rx) = rev_rx {
                                let _ = rx.wait_for(|&revoked| revoked).await;
                            } else {
                                std::future::pending::<()>().await;
                            }
                        }, if rev_rx.is_some() => OperationApprovalState::Unavailable,
                        () = async {
                            if let Some(ref token) = authority.cancel_token {
                                token.cancelled().await;
                            } else {
                                std::future::pending::<()>().await;
                            }
                        }, if authority.cancel_token.is_some() => OperationApprovalState::Unavailable,
                    }
                };

                let settled = {
                    let mut guard = self.inner.lock_unpoisoned();
                    guard
                        .records
                        .get_mut(id)
                        .map(|entry| self.settle_entry(entry, id, final_state, Some(actor)))
                };
                self.bump_version();
                settled
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::agent_context::CallerPane;
    use sigo_types::peer::PeerOrigin;
    use tokio_util::task::TaskTracker;

    struct FakeClassifier(AgentContext);

    impl CallerClassifierPort for FakeClassifier {
        fn classify(&self, _peer: PeerCredentials) -> BoxFuture<'_, AgentContext> {
            let context = self.0.clone();
            Box::pin(async move { context })
        }
    }

    fn sample_peer() -> PeerCredentials {
        PeerCredentials {
            uid: 501,
            pid: 4242,
            start_time_us: 1_700_000_000_000_000,
            is_local_owner: true,
            origin: PeerOrigin::UnixSocket,
        }
    }

    fn sample_pane() -> CallerPane {
        CallerPane {
            terminal: TerminalReference::try_new(
                "env-1".to_owned(),
                "core-1".to_owned(),
                "t1".to_owned(),
            )
            .unwrap(),
            root_pid: 100,
            foreground_pid: Some(200),
            reported: true,
            bot_owned: false,
            parent_address: None,
            agent: Some("claude-code".to_owned()),
            created_at: Some(1_700_000_000_000),
        }
    }

    fn make_approvals(
        context: AgentContext,
        scope: watch::Receiver<String>,
        lifetime: Duration,
        settled: Duration,
    ) -> (OperationApprovals, watch::Sender<bool>) {
        let (tx, rx) = watch::channel(false);
        let config = Config::new("env-1".parse().unwrap(), "/tmp", TaskTracker::new());
        let approvals = OperationApprovals::with_timings(
            config,
            Arc::new(FakeClassifier(context)),
            "My Mac".to_owned(),
            ApprovalScope::Watched(scope),
            rx,
            lifetime,
            settled,
            Duration::from_secs(5),
        );
        (approvals, tx)
    }

    #[tokio::test]
    async fn unknown_caller_fails_closed_without_executing() {
        let (approvals, _tx) = make_approvals(
            AgentContext::Unknown,
            watch::channel("scope-1".to_owned()).1,
            Duration::from_secs(60),
            Duration::from_secs(30),
        );
        let ran = Arc::new(AtomicUsize::new(0));
        let ran_imm = Arc::clone(&ran);
        let ran_def = Arc::clone(&ran);
        let res = approvals
            .admit(
                &sample_peer(),
                OperationApprovalFacts {
                    action: "Allow new devices automatically".to_owned(),
                    target: "My Mac".to_owned(),
                },
                move || async move {
                    ran_imm.fetch_add(1, Ordering::SeqCst);
                },
                move || async move {
                    ran_def.fetch_add(1, Ordering::SeqCst);
                    ApprovalExecutionOutcome::Succeeded
                },
            )
            .await;
        assert_eq!(res, Err(OperationAdmissionError::CallerIdentityUnavailable));
        assert_eq!(ran.load(Ordering::SeqCst), 0);
        assert_eq!(approvals.snapshot(), Vec::<OperationApproval>::new());
    }

    #[tokio::test]
    async fn agent_context_queues_request_and_consumes_one_time_on_approve() {
        let (approvals, _tx) = make_approvals(
            AgentContext::Agent(sample_pane()),
            watch::channel("scope-1".to_owned()).1,
            Duration::from_secs(60),
            Duration::from_secs(30),
        );
        let executed = Arc::new(AtomicUsize::new(0));
        let exec_clone = Arc::clone(&executed);
        let res = approvals
            .admit(
                &sample_peer(),
                OperationApprovalFacts {
                    action: "Allow new devices automatically".to_owned(),
                    target: "My Mac".to_owned(),
                },
                || async {},
                move || async move {
                    exec_clone.fetch_add(1, Ordering::SeqCst);
                    ApprovalExecutionOutcome::Succeeded
                },
            )
            .await;
        let Err(OperationAdmissionError::ApprovalRequired { request_id }) = res else {
            panic!("expected ApprovalRequired");
        };
        assert_eq!(executed.load(Ordering::SeqCst), 0);
        let snap = approvals.snapshot();
        assert_eq!(snap.len(), 1);
        assert_eq!(snap[0].id, request_id);
        assert_eq!(snap[0].state, OperationApprovalState::Pending);
        assert_eq!(snap[0].agent, "claude-code");

        let approved = approvals
            .decide(
                &request_id,
                OperationApprovalDecision::Approve,
                ApprovalAuthority::local_owner(),
            )
            .await
            .expect("approved view");
        assert_eq!(approved.state, OperationApprovalState::Approved);
        assert_eq!(approved.decided_by.as_deref(), Some("This computer"));
        assert_eq!(executed.load(Ordering::SeqCst), 1);

        let repeated = approvals
            .decide(
                &request_id,
                OperationApprovalDecision::Decline,
                ApprovalAuthority::local_owner(),
            )
            .await
            .expect("settled view");
        assert_eq!(repeated.state, OperationApprovalState::Approved);
        assert_eq!(executed.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn scope_change_blocks_deferred_execution_and_expiry_settles() {
        let (scope_val, scope_rx) = watch::channel("scope-a".to_owned());
        let (approvals, _tx) = make_approvals(
            AgentContext::Agent(sample_pane()),
            scope_rx,
            Duration::from_millis(80),
            Duration::from_millis(80),
        );

        let ran = Arc::new(AtomicUsize::new(0));
        let ran_clone = Arc::clone(&ran);
        let Err(OperationAdmissionError::ApprovalRequired { request_id }) = approvals
            .admit(
                &sample_peer(),
                OperationApprovalFacts {
                    action: "Unlink Computer".to_owned(),
                    target: "env-1".to_owned(),
                },
                || async {},
                move || async move {
                    ran_clone.fetch_add(1, Ordering::SeqCst);
                    ApprovalExecutionOutcome::Succeeded
                },
            )
            .await
        else {
            panic!("expected ApprovalRequired");
        };
        scope_val.send_replace("scope-b".to_owned());
        let settled = approvals
            .decide(
                &request_id,
                OperationApprovalDecision::Approve,
                ApprovalAuthority::local_owner(),
            )
            .await
            .expect("settled view");
        assert_eq!(settled.state, OperationApprovalState::Unavailable);
        assert_eq!(ran.load(Ordering::SeqCst), 0);

        let Err(OperationAdmissionError::ApprovalRequired { request_id: exp_id }) = approvals
            .admit(
                &sample_peer(),
                OperationApprovalFacts {
                    action: "Approve new device".to_owned(),
                    target: "Phone".to_owned(),
                },
                || async {},
                || async { ApprovalExecutionOutcome::Succeeded },
            )
            .await
        else {
            panic!("expected ApprovalRequired");
        };
        tokio::time::sleep(Duration::from_millis(120)).await;
        let expired = approvals.snapshot();
        assert!(
            expired
                .iter()
                .any(|a| a.id == exp_id && a.state == OperationApprovalState::Expired)
        );
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(approvals.snapshot().iter().all(|a| a.id != exp_id));
    }

    #[test]
    fn sanitize_display_strips_control_and_bidi_chars() {
        assert_eq!(
            sanitize_display("\u{202e}evil\x1b[31m\n", "Fallback"),
            "evil [31m"
        );
        assert_eq!(sanitize_display("   \t\r\n  ", "Fallback"), "Fallback");
    }
}
