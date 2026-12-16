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
use std::pin::Pin;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sigo_channel::rpc::{StatusCode, Trailer};
use sigo_protocol::{
    DOMAIN_CODE_APPROVAL_REQUIRED, DOMAIN_CODE_APPROVAL_UNAVAILABLE,
    DOMAIN_CODE_CALLER_IDENTITY_UNAVAILABLE,
};
use tokio::sync::watch;
use uuid::Uuid;

use crate::account_link::resolve_environment_name;
use crate::agent_context::{AgentContext, classify_native_caller};
use crate::agents::inbox::TerminalReference;
use crate::peer::PeerCredentials;
use crate::relay_link::read_environment_snapshot;
use crate::streams::TerminalStreamManager;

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
    pub id: String,
    pub origin: String,
    pub agent: String,
    pub terminal: TerminalReference,
    pub action: String,
    pub target: String,
    pub created_at: u64,
    pub expires_at: u64,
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
    ApprovalRequired { request_id: String },
    CallerIdentityUnavailable,
    ApprovalUnavailable,
}

impl OperationAdmissionError {
    /// Converts this admission rejection into a structured Protobuf RPC `Trailer`.
    pub fn into_trailer(self) -> Trailer {
        match self {
            Self::ApprovalRequired { request_id } => {
                let mut details = HashMap::new();
                details.insert("request_id".to_owned(), request_id);
                Trailer::error(
                    StatusCode::FailedPrecondition,
                    DOMAIN_CODE_APPROVAL_REQUIRED,
                    "The operation requires approval in Inbox.",
                )
                .with_details(details)
            }
            Self::CallerIdentityUnavailable => Trailer::error(
                StatusCode::FailedPrecondition,
                DOMAIN_CODE_CALLER_IDENTITY_UNAVAILABLE,
                "The Computer service could not verify the calling process.",
            ),
            Self::ApprovalUnavailable => Trailer::error(
                StatusCode::FailedPrecondition,
                DOMAIN_CODE_APPROVAL_UNAVAILABLE,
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
    pub is_active: Box<dyn Fn() -> bool + Send + Sync>,
}

impl ApprovalAuthority {
    pub fn local_owner() -> Self {
        Self {
            label: "This computer".to_owned(),
            revocation_rx: None,
            is_active: Box::new(|| true),
        }
    }

    pub fn active(&self) -> bool {
        if self.revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            return false;
        }
        (self.is_active)()
    }
}

type BoxExecFuture = Pin<Box<dyn Future<Output = ApprovalExecutionOutcome> + Send>>;
type ExecuteFn = Box<dyn FnOnce() -> BoxExecFuture + Send>;
type ClassifierFn = Arc<
    dyn Fn(PeerCredentials) -> Pin<Box<dyn Future<Output = AgentContext> + Send>> + Send + Sync,
>;
type ScopeFn = Arc<dyn Fn() -> String + Send + Sync>;
type OriginFn = Arc<dyn Fn() -> String + Send + Sync>;

struct PendingEntry {
    view: OperationApproval,
    execute: Option<ExecuteFn>,
    scope: String,
    timer: Option<tokio::task::JoinHandle<()>>,
}

struct ApprovalsInner {
    /// Records in insertion order; `snapshot()` returns reversed (newest first).
    order: Vec<String>,
    records: HashMap<String, PendingEntry>,
    shutdown: bool,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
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
pub fn account_link_scope(state_dir: &Path) -> String {
    match read_environment_snapshot(state_dir).ok().flatten() {
        Some(snap) => format!(
            "{}\0{}\0{}\0{:?}",
            snap.service_origin, snap.account_id, snap.linked_at, snap.unlinked_at
        ),
        None => String::new(),
    }
}

/// Shared daemon-side Operation Approval registry and admission gate.
#[derive(Clone)]
pub struct OperationApprovals {
    inner: Arc<StdMutex<ApprovalsInner>>,
    version_tx: Arc<watch::Sender<u64>>,
    origin: OriginFn,
    classifier: ClassifierFn,
    scope: ScopeFn,
    shutdown_rx: watch::Receiver<bool>,
    request_lifetime: Duration,
    settled_lifetime: Duration,
    max_execution: Duration,
}

impl OperationApprovals {
    /// Creates a production `OperationApprovals` wired to live `herdr-core` attribution and
    /// account-link scope fencing.
    pub fn new(
        state_dir: PathBuf,
        streams: TerminalStreamManager,
        shutdown_rx: watch::Receiver<bool>,
    ) -> Self {
        let env_state_dir = state_dir.clone();
        let classifier_streams = streams;
        let classifier: ClassifierFn = Arc::new(move |peer: PeerCredentials| {
            let streams = classifier_streams.clone();
            let dir = env_state_dir.clone();
            Box::pin(async move {
                let env_id = read_environment_snapshot(&dir)
                    .ok()
                    .flatten()
                    .map(|s| s.environment_id)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| streams.local_environment_id());
                classify_native_caller(&peer, &streams, &env_id).await
            })
        });
        let scope_dir = state_dir;
        let scope: ScopeFn = Arc::new(move || account_link_scope(&scope_dir));
        let origin: OriginFn = Arc::new(resolve_environment_name);
        Self::with_hooks(
            origin,
            classifier,
            scope,
            shutdown_rx,
            Duration::from_millis(APPROVAL_REQUEST_LIFETIME_MS),
            Duration::from_millis(APPROVAL_SETTLED_LIFETIME_MS),
            Duration::from_millis(APPROVAL_MAX_EXECUTION_MS),
        )
    }

    /// Creates an `OperationApprovals` with injectable classifier/scope/timings for deterministic testing.
    pub fn with_hooks(
        origin: OriginFn,
        classifier: ClassifierFn,
        scope: ScopeFn,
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
            origin,
            classifier,
            scope,
            shutdown_rx: shutdown_rx.clone(),
            request_lifetime,
            settled_lifetime,
            max_execution,
        };
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let mgr = approvals.clone();
            let mut rx = shutdown_rx;
            handle.spawn(async move {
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
    }

    fn shutdown_clear(&self) {
        {
            let mut guard = self.inner.lock().expect("operation approvals lock");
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
        let guard = self.inner.lock().expect("operation approvals lock");
        guard
            .order
            .iter()
            .rev()
            .filter_map(|id| guard.records.get(id).map(|entry| entry.view.clone()))
            .collect()
    }

    fn settle_locked(
        &self,
        guard: &mut ApprovalsInner,
        id: &str,
        state: OperationApprovalState,
        decided_by: Option<String>,
    ) -> Option<OperationApproval> {
        let entry = guard.records.get_mut(id)?;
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
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            entry.timer = Some(handle.spawn(async move {
                tokio::time::sleep(settled_lifetime).await;
                mgr.remove_record(&remove_id);
            }));
        }
        Some(view)
    }

    fn remove_record(&self, id: &str) {
        let removed = {
            let mut guard = self.inner.lock().expect("operation approvals lock");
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

    fn expire_if_pending(&self, id: &str) {
        let changed = {
            let mut guard = self.inner.lock().expect("operation approvals lock");
            if guard
                .records
                .get(id)
                .is_some_and(|e| e.view.state == OperationApprovalState::Pending)
            {
                self.settle_locked(&mut guard, id, OperationApprovalState::Expired, None);
                true
            } else {
                false
            }
        };
        if changed {
            self.bump_version();
        }
    }

    /// Gates a protected operation for `peer`:
    /// - Cookie-authenticated Local workbench sessions execute immediately.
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
        if peer.is_loopback_workbench() {
            return Ok(immediate().await);
        }
        if *self.shutdown_rx.borrow() {
            return Err(OperationAdmissionError::ApprovalUnavailable);
        }

        let captured_scope = (self.scope)();
        let context = (self.classifier)(peer.clone()).await;
        self.admit_classified(context, captured_scope, facts, None, immediate, deferred)
            .await
    }

    pub(crate) async fn admit_classified<T, FI, FutI, FD, FutD>(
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
        if *self.shutdown_rx.borrow() || captured_scope != (self.scope)() {
            return Err(OperationAdmissionError::ApprovalUnavailable);
        }
        match context {
            AgentContext::Unknown | AgentContext::Bot => {
                Err(OperationAdmissionError::CallerIdentityUnavailable)
            }
            AgentContext::Ordinary => Ok(immediate().await),
            AgentContext::Agent(pane) => {
                let id = Uuid::new_v4().to_string();
                let created_at = now_unix_ms();
                let lifetime_ms =
                    self.request_lifetime.as_millis().min(u128::from(u64::MAX)) as u64;
                let view = OperationApproval {
                    id: id.clone(),
                    origin: sanitize_display(&(self.origin)(), "This computer"),
                    agent: sanitize_display(pane.agent.as_deref().unwrap_or(""), "Coding agent"),
                    terminal: pane.terminal,
                    action: sanitize_display(&facts.action, "Operation"),
                    target: sanitize_display(&facts.target, "Target unavailable"),
                    created_at,
                    expires_at: created_at.saturating_add(lifetime_ms),
                    state: OperationApprovalState::Pending,
                    decided_by: None,
                    explainer,
                };
                let execute: ExecuteFn = Box::new(move || Box::pin(deferred()));

                {
                    let mut guard = self.inner.lock().expect("operation approvals lock");
                    if guard.shutdown || guard.records.len() >= MAX_APPROVAL_REQUESTS {
                        return Err(OperationAdmissionError::ApprovalUnavailable);
                    }
                    let mgr = self.clone();
                    let expire_id = id.clone();
                    let request_lifetime = self.request_lifetime;
                    let timer = tokio::runtime::Handle::try_current().ok().map(|handle| {
                        handle.spawn(async move {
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
        id: &str,
        decision: OperationApprovalDecision,
        authority: ApprovalAuthority,
    ) -> Option<OperationApproval> {
        if !authority.active() || *self.shutdown_rx.borrow() {
            return None;
        }
        let actor = sanitize_display(&authority.label, "Trusted device");
        let now = now_unix_ms();

        enum Claimed {
            Immediate(Box<OperationApproval>),
            Missing,
            Execute {
                exec: ExecuteFn,
                expected_scope: String,
            },
        }

        let claimed = {
            let mut guard = self.inner.lock().expect("operation approvals lock");
            if guard.shutdown {
                return None;
            }
            let entry = guard.records.get_mut(id)?;
            if entry.view.state != OperationApprovalState::Pending {
                Claimed::Immediate(Box::new(entry.view.clone()))
            } else if entry.view.expires_at <= now {
                let view = self
                    .settle_locked(&mut guard, id, OperationApprovalState::Expired, None)
                    .expect("entry exists");
                Claimed::Immediate(Box::new(view))
            } else if decision == OperationApprovalDecision::Decline {
                let view = self
                    .settle_locked(
                        &mut guard,
                        id,
                        OperationApprovalState::Declined,
                        Some(actor.clone()),
                    )
                    .expect("entry exists");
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

                let final_state = if !authority.active()
                    || *shutdown_rx.borrow()
                    || (self.scope)() != expected_scope
                {
                    OperationApprovalState::Unavailable
                } else {
                    let fut = exec();
                    tokio::select! {
                        outcome = tokio::time::timeout(max_execution, fut) => {
                            match outcome {
                                Ok(ApprovalExecutionOutcome::Succeeded) => OperationApprovalState::Approved,
                                Ok(ApprovalExecutionOutcome::Unavailable) => OperationApprovalState::Unavailable,
                                Ok(ApprovalExecutionOutcome::OutcomeUnknown) => OperationApprovalState::OutcomeUnknown,
                                Err(_) => OperationApprovalState::OutcomeUnknown,
                            }
                        }
                        _ = shutdown_rx.wait_for(|&v| v) => OperationApprovalState::Unavailable,
                        _ = async {
                            if let Some(ref mut rx) = rev_rx {
                                let _ = rx.wait_for(|&revoked| revoked).await;
                            } else {
                                std::future::pending::<()>().await;
                            }
                        }, if rev_rx.is_some() => OperationApprovalState::Unavailable,
                    }
                };

                let settled = {
                    let mut guard = self.inner.lock().expect("operation approvals lock");
                    self.settle_locked(&mut guard, id, final_state, Some(actor))
                };
                self.bump_version();
                settled
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::agent_context::CallerPane;
    use crate::peer::PeerOrigin;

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
            terminal: TerminalReference {
                environment_id: "env-1".to_owned(),
                core_id: "core-1".to_owned(),
                address: "t1".to_owned(),
            },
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
        scope: ScopeFn,
        lifetime: Duration,
        settled: Duration,
    ) -> (OperationApprovals, watch::Sender<bool>) {
        let (tx, rx) = watch::channel(false);
        let classifier: ClassifierFn = Arc::new(move |_| {
            let ctx = context.clone();
            Box::pin(async move { ctx })
        });
        let origin: OriginFn = Arc::new(|| "My Mac".to_owned());
        let approvals = OperationApprovals::with_hooks(
            origin,
            classifier,
            scope,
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
            Arc::new(|| "scope-1".to_owned()),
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
        assert!(approvals.snapshot().is_empty());
    }

    #[tokio::test]
    async fn agent_context_queues_request_and_consumes_one_time_on_approve() {
        let (approvals, _tx) = make_approvals(
            AgentContext::Agent(sample_pane()),
            Arc::new(|| "scope-1".to_owned()),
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

        // Approve executes exactly once.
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

        // Second decision (decline) returns settled view without re-executing or changing state.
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
        let scope_val = Arc::new(StdMutex::new("scope-a".to_owned()));
        let scope_reader = Arc::clone(&scope_val);
        let (approvals, _tx) = make_approvals(
            AgentContext::Agent(sample_pane()),
            Arc::new(move || scope_reader.lock().unwrap().clone()),
            Duration::from_millis(80),
            Duration::from_millis(80),
        );

        // Scope changes before approval -> settles as Unavailable without running.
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
        *scope_val.lock().unwrap() = "scope-b".to_owned();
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

        // Expiry timer transitions pending -> expired -> evicted.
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
