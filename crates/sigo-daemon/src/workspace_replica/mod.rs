//! Resident Workspace replica manager inside `sigo-daemon` (ADR-0072, SIGO-837).
//!
//! Coordinates lazy SQLite WAL storage (`sigo-store`), HTTP pull catch-up, hibernating
//! WebSocket live subscriptions (`sigo-workspace-sync.v1`), idle subscription pausing
//! (`SIGO_WORKSPACE_REPLICA_IDLE_MS`), and persistent HTTP outbox replay.

pub mod projects;
pub mod sender;
pub mod sort_key;
pub mod store;
pub mod sync;
pub mod types;

use crate::paths::sha256_hex;
use sigo_types::secret::SecretString;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

use sigo_protocol::workspaces::v1::{
    CatalogRequest, CatalogResponse, ForgetRequest, ForgetResponse, GetDocumentRequest,
    GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest, GetTaskResponse,
    ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest, ListProjectsResponse,
    ListTasksRequest, ListTasksResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_ACCOUNT_MISMATCH, DOMAIN_CODE_FAILED, DOMAIN_CODE_SIGN_IN_REQUIRED,
    DOMAIN_CODE_SYNC_PENDING, DOMAIN_CODE_USAGE,
};
use sigo_service_client::pat::parse_personal_access_token;
use sigo_service_client::workspaces::WorkspaceQueryInput;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::open_query_only_existing;
use tokio::sync::{Notify, watch};

use self::projects::{project_progress_to_proto, project_to_proto};
use self::sender::run_workspace_outbox;
use self::store::now_unix_ms;
pub use self::store::{
    EnqueueResult, ReadContentError, SyncResult, WorkspaceReplicaStore,
    forget_stopped_workspace_replica, pending_services_if_exists,
};
use self::sync::{PullOutcome, ReplicaCredential, pull_workspace_replica, sync_workspace_replica};
use self::types::{
    CREATE_DOCUMENT_MUTATION, CacheInfo, GET_DOCUMENT_QUERY, MutationOutcome, ReplicaMutation,
    TaskFilters, TaskPriority, WorkspaceDocument, WorkspaceReplicaScope, cache_to_proto,
    comment_to_proto, document_list_item_to_proto, document_to_proto, project_context_to_proto,
    status_to_proto, task_to_proto, validate_replica_mutation, workspace_scope_key,
    workspace_to_proto,
};

const DEFAULT_IDLE_TIMEOUT_MS: u64 = 15_000;
const MIN_IDLE_TIMEOUT_MS: u64 = 50;
const MAX_IDLE_TIMEOUT_MS: u64 = 3_600_000;
const DEFAULT_REFRESH_INTERVAL_MS: u64 = 15_000;
const DEFAULT_SERVICE_DEADLINE_MS: u64 = 2_500;
const MUTATION_WAIT_MS: u64 = 2_000;
const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";

/// Stored account credential returned by the CLI credential store callback.
#[derive(Debug, Clone)]
pub struct StoredReplicaCredential {
    pub bearer: SecretString,
    pub account_id: String,
    pub receipt_id: String,
}

/// Callback injected by the `sigo` binary so `sigo-daemon` can read stored account credentials
/// lazily without duplicating keychain/file-fallback logic.
pub type ReplicaCredentialReader =
    Arc<dyn Fn(&str) -> Option<StoredReplicaCredential> + Send + Sync>;

/// Structured domain error returned by Workspace replica RPC handlers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplicaError {
    pub domain_code: &'static str,
    pub message: String,
}

impl ReplicaError {
    pub fn sign_in_required() -> Self {
        Self {
            domain_code: DOMAIN_CODE_SIGN_IN_REQUIRED,
            message: "Sign in to synchronize your Workspaces.".to_owned(),
        }
    }

    pub fn account_mismatch() -> Self {
        Self {
            domain_code: DOMAIN_CODE_ACCOUNT_MISMATCH,
            message: "This Computer is linked to a different account or Service.".to_owned(),
        }
    }

    pub fn unavailable_workspace() -> Self {
        Self {
            domain_code: DOMAIN_CODE_USAGE,
            message: "That Workspace is unavailable in the replica.".to_owned(),
        }
    }

    pub fn sync_pending() -> Self {
        Self {
            domain_code: DOMAIN_CODE_SYNC_PENDING,
            message: "The Workspace replica is waiting for its first synchronization.".to_owned(),
        }
    }

    pub fn usage(msg: impl Into<String>) -> Self {
        Self {
            domain_code: DOMAIN_CODE_USAGE,
            message: msg.into(),
        }
    }

    pub fn failed(msg: impl Into<String>) -> Self {
        Self {
            domain_code: DOMAIN_CODE_FAILED,
            message: msg.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CatalogRefreshOutcome {
    Synced,
    Unauthorized,
    Offline,
}

struct LiveStreamEntry {
    cancel_tx: watch::Sender<bool>,
    caught_up: Arc<AtomicBool>,
}

struct LiveSession {
    cancel_tx: watch::Sender<bool>,
    streams: HashMap<String, LiveStreamEntry>,
    catalog_synced: bool,
    roster_revision: Arc<AtomicU64>,
    idle_reset: Arc<Notify>,
}

impl LiveSession {
    fn abort_all(&mut self) {
        let _ = self.cancel_tx.send(true);
        for (_, stream) in self.streams.drain() {
            let _ = stream.cancel_tx.send(true);
        }
    }
}

struct OutboxEntryState {
    cancel_tx: watch::Sender<bool>,
    wake: Arc<Notify>,
}

struct ActiveScope {
    credential: ReplicaCredential,
    in_flight: usize,
    live: Option<LiveSession>,
    outbox: Option<OutboxEntryState>,
}

struct CachedToken {
    scope_key: String,
    account_id: String,
}

struct ManagerState {
    store: Option<WorkspaceReplicaStore>,
    scopes: HashMap<String, ActiveScope>,
    /// Keyed by the SHA-256 digest of `[service, token]`.
    tokens: HashMap<String, CachedToken>,
    generations: HashMap<String, u64>,
}

/// Resident Workspace replica coordinator owned by `sigo-daemon`.
#[derive(Clone)]
pub struct WorkspaceReplicaManager {
    inner: Arc<ManagerInner>,
}

struct ManagerInner {
    state_dir: PathBuf,
    credential_reader: Option<ReplicaCredentialReader>,
    idle_timeout: Duration,
    refresh_interval: Duration,
    service_deadline: Duration,
    shutdown_tx: watch::Sender<bool>,
    shutdown_rx: watch::Receiver<bool>,
    state: Mutex<ManagerState>,
}

fn resolve_idle_timeout() -> Duration {
    let ms = std::env::var("SIGO_WORKSPACE_REPLICA_IDLE_MS")
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|&v| (MIN_IDLE_TIMEOUT_MS..=MAX_IDLE_TIMEOUT_MS).contains(&v))
        .unwrap_or(DEFAULT_IDLE_TIMEOUT_MS);
    Duration::from_millis(ms)
}

impl WorkspaceReplicaManager {
    pub fn new(state_dir: PathBuf, credential_reader: Option<ReplicaCredentialReader>) -> Self {
        Self::with_timeouts(
            state_dir,
            credential_reader,
            resolve_idle_timeout(),
            Duration::from_millis(DEFAULT_REFRESH_INTERVAL_MS),
            Duration::from_millis(DEFAULT_SERVICE_DEADLINE_MS),
        )
    }

    pub fn with_timeouts(
        state_dir: PathBuf,
        credential_reader: Option<ReplicaCredentialReader>,
        idle_timeout: Duration,
        refresh_interval: Duration,
        service_deadline: Duration,
    ) -> Self {
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        Self {
            inner: Arc::new(ManagerInner {
                state_dir,
                credential_reader,
                idle_timeout,
                refresh_interval,
                service_deadline,
                shutdown_tx,
                shutdown_rx,
                state: Mutex::new(ManagerState {
                    store: None,
                    scopes: HashMap::new(),
                    tokens: HashMap::new(),
                    generations: HashMap::new(),
                }),
            }),
        }
    }

    /// Starts outbox senders at daemon boot ONLY if `workspace-replica.sqlite` already exists
    /// and contains pending outbox mutations; otherwise stays completely idle with zero DB handles.
    pub fn resume_pending_outboxes_at_boot(&self) {
        let services = pending_services_if_exists(&self.inner.state_dir);
        if services.is_empty() {
            return;
        }
        let Some(reader) = self.inner.credential_reader.clone() else {
            return;
        };
        let manager = self.clone();
        tokio::spawn(async move {
            for service in services {
                if *manager.inner.shutdown_rx.borrow() {
                    return;
                }
                let Ok(origin) = ServiceOrigin::parse(&service) else {
                    continue;
                };
                let origin_str = origin.as_str().to_owned();
                let reader_clone = Arc::clone(&reader);
                let saved = tokio::task::spawn_blocking(move || reader_clone(&origin_str))
                    .await
                    .ok()
                    .flatten();
                if let Some(saved) = saved
                    && !*manager.inner.shutdown_rx.borrow()
                {
                    let cred = ReplicaCredential {
                        scope: WorkspaceReplicaScope {
                            service: origin.as_str().to_owned(),
                            account_id: saved.account_id,
                            receipt_id: Some(saved.receipt_id),
                        },
                        bearer: saved.bearer,
                    };
                    if let Ok(store) = manager.ensure_store() {
                        manager.ensure_outbox(&store, &cred);
                    }
                }
            }
        });
    }

    /// Stops all active live subscriptions, outbox senders, and closes `workspace-replica.sqlite`.
    pub async fn shutdown(&self) {
        let _ = self.inner.shutdown_tx.send(true);
        let store = {
            let mut guard = self.inner.state.lock().expect("replica manager lock");
            for (_, mut scope) in guard.scopes.drain() {
                if let Some(mut live) = scope.live.take() {
                    live.abort_all();
                }
                if let Some(outbox) = scope.outbox.take() {
                    let _ = outbox.cancel_tx.send(true);
                }
            }
            guard.tokens.clear();
            guard.store.take()
        };
        // Give WS tasks a brief beat to emit abort/close frames (bounded by 100 ms in `close()`).
        tokio::time::sleep(Duration::from_millis(25)).await;
        if let Some(store) = store {
            let _ = tokio::task::spawn_blocking(move || store.close()).await;
        }
    }

    fn ensure_store(&self) -> Result<WorkspaceReplicaStore, ReplicaError> {
        let mut guard = self.inner.state.lock().expect("replica manager lock");
        if let Some(ref store) = guard.store {
            return Ok(store.clone());
        }
        let store = WorkspaceReplicaStore::open(&self.inner.state_dir)
            .map_err(|err| ReplicaError::failed(format!("Workspace replica store error: {err}")))?;
        guard.store = Some(store.clone());
        Ok(store)
    }

    fn generation_of(&self, scope_key: &str) -> u64 {
        let guard = self.inner.state.lock().expect("replica manager lock");
        guard.generations.get(scope_key).copied().unwrap_or(0)
    }

    fn link_matches(&self, scope: &WorkspaceReplicaScope) -> bool {
        let Some(link) = read_active_account_link(&self.inner.state_dir) else {
            return true;
        };
        link.service == scope.service && link.account_id == scope.account_id
    }

    async fn resolve_credential(
        &self,
        service_raw: &str,
        token_raw: &str,
    ) -> Result<ReplicaCredential, ReplicaError> {
        let origin = ServiceOrigin::parse(service_raw)
            .map_err(|_| ReplicaError::usage("Invalid Service origin."))?;
        let service = origin.as_str().to_owned();

        if token_raw.is_empty() {
            let Some(reader) = self.inner.credential_reader.clone() else {
                return Err(ReplicaError::sign_in_required());
            };
            let service_for_read = service.clone();
            let saved = tokio::task::spawn_blocking(move || reader(&service_for_read))
                .await
                .ok()
                .flatten();
            let Some(saved) = saved else {
                return Err(ReplicaError::sign_in_required());
            };
            return Ok(ReplicaCredential {
                scope: WorkspaceReplicaScope {
                    service,
                    account_id: saved.account_id,
                    receipt_id: Some(saved.receipt_id),
                },
                bearer: saved.bearer,
            });
        }

        if parse_personal_access_token(token_raw).is_err() {
            return Err(ReplicaError::sign_in_required());
        }

        let token_key = sha256_hex(
            Zeroizing::new(serde_json::to_string(&[&service, token_raw]).unwrap_or_default())
                .as_bytes(),
        );
        if let Some(account_id) = {
            let guard = self.inner.state.lock().expect("replica manager lock");
            guard.tokens.get(&token_key).map(|c| c.account_id.clone())
        } {
            return Ok(ReplicaCredential {
                scope: WorkspaceReplicaScope {
                    service,
                    account_id,
                    receipt_id: None,
                },
                bearer: SecretString::new(token_raw.to_owned()),
            });
        }

        let client = ServiceClient::with_timeout(origin, self.inner.service_deadline)
            .map_err(|_| ReplicaError::sign_in_required())?;
        let mut shutdown = self.inner.shutdown_rx.clone();
        let session = tokio::select! {
            res = client.get_session(token_raw) => res,
            _ = shutdown.wait_for(|&v| v) => return Err(ReplicaError::sign_in_required()),
        };
        let Ok(Some(session)) = session else {
            return Err(ReplicaError::sign_in_required());
        };
        let scope = WorkspaceReplicaScope {
            service,
            account_id: session.user.id,
            receipt_id: None,
        };
        if self.link_matches(&scope) {
            let mut guard = self.inner.state.lock().expect("replica manager lock");
            guard.tokens.insert(
                token_key,
                CachedToken {
                    scope_key: scope.scope_key(),
                    account_id: scope.account_id.clone(),
                },
            );
        }
        Ok(ReplicaCredential {
            scope,
            bearer: SecretString::new(token_raw.to_owned()),
        })
    }

    fn begin_scope_request(&self, credential: &ReplicaCredential) -> String {
        let key = credential.scope.scope_key();
        let mut guard = self.inner.state.lock().expect("replica manager lock");
        if let Some(existing) = guard.scopes.get_mut(&key) {
            if existing.credential.bearer.expose_secret() != credential.bearer.expose_secret()
                || existing.credential.scope.receipt_id != credential.scope.receipt_id
            {
                if let Some(mut live) = existing.live.take() {
                    live.abort_all();
                }
                if let Some(outbox) = existing.outbox.take() {
                    let _ = outbox.cancel_tx.send(true);
                }
                existing.credential = credential.clone();
            }
            existing.in_flight += 1;
        } else {
            guard.scopes.insert(
                key.clone(),
                ActiveScope {
                    credential: credential.clone(),
                    in_flight: 1,
                    live: None,
                    outbox: None,
                },
            );
        }
        key
    }

    fn end_scope_request(&self, key: &str) {
        let mut guard = self.inner.state.lock().expect("replica manager lock");
        if let Some(scope) = guard.scopes.get_mut(key) {
            scope.in_flight = scope.in_flight.saturating_sub(1);
            if let Some(ref live) = scope.live {
                live.idle_reset.notify_one();
            }
            if scope.in_flight == 0 && scope.live.is_none() && scope.outbox.is_none() {
                guard.scopes.remove(key);
            }
        }
    }

    fn forget_scope(&self, store: &WorkspaceReplicaStore, scope: &WorkspaceReplicaScope) {
        let key = scope.scope_key();
        {
            let mut guard = self.inner.state.lock().expect("replica manager lock");
            let next_gen = guard.generations.get(&key).copied().unwrap_or(0) + 1;
            guard.generations.insert(key.clone(), next_gen);
            if let Some(mut existing) = guard.scopes.remove(&key) {
                if let Some(mut live) = existing.live.take() {
                    live.abort_all();
                }
                if let Some(outbox) = existing.outbox.take() {
                    let _ = outbox.cancel_tx.send(true);
                }
            }
            guard.tokens.retain(|_, v| v.scope_key != key);
        }
        let _ = store.forget(scope);
    }

    fn ensure_live(&self, store: &WorkspaceReplicaStore, credential: &ReplicaCredential) -> bool {
        if *self.inner.shutdown_rx.borrow()
            || !self.link_matches(&credential.scope)
            || store.receipt_revoked(&credential.scope).unwrap_or(true)
        {
            return false;
        }
        let key = credential.scope.scope_key();
        let mut guard = self.inner.state.lock().expect("replica manager lock");
        let scope = guard
            .scopes
            .entry(key.clone())
            .or_insert_with(|| ActiveScope {
                credential: credential.clone(),
                in_flight: 0,
                live: None,
                outbox: None,
            });
        if let Some(ref live) = scope.live
            && !*live.cancel_tx.borrow()
        {
            live.idle_reset.notify_one();
            return true;
        }

        let (cancel_tx, cancel_rx) = watch::channel(false);
        let idle_reset = Arc::new(Notify::new());
        let roster_revision = Arc::new(AtomicU64::new(0));
        scope.live = Some(LiveSession {
            cancel_tx,
            streams: HashMap::new(),
            catalog_synced: false,
            roster_revision,
            idle_reset: Arc::clone(&idle_reset),
        });
        drop(guard);

        // Spawn idle-pause timer task.
        let mgr_idle = self.clone();
        let key_idle = key;
        let mut idle_cancel = cancel_rx.clone();
        let mut shutdown_idle = self.inner.shutdown_rx.clone();
        let idle_timeout = self.inner.idle_timeout;
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(idle_timeout) => {
                        let mut guard = mgr_idle.inner.state.lock().expect("replica manager lock");
                        let Some(scope) = guard.scopes.get_mut(&key_idle) else {
                            return;
                        };
                        let same_live = scope
                            .live
                            .as_ref()
                            .is_some_and(|l| Arc::ptr_eq(&l.idle_reset, &idle_reset));
                        if !same_live {
                            return;
                        }
                        if scope.in_flight > 0 {
                            continue;
                        }
                        if let Some(mut live) = scope.live.take() {
                            live.abort_all();
                        }
                        if scope.in_flight == 0 && scope.outbox.is_none() {
                            guard.scopes.remove(&key_idle);
                        }
                        return;
                    }
                    _ = idle_reset.notified() => {
                        continue;
                    }
                    _ = idle_cancel.wait_for(|&v| v) => return,
                    _ = shutdown_idle.wait_for(|&v| v) => return,
                }
            }
        });

        // Spawn periodic catalog refresh task while live session is active.
        let mgr_refresh = self.clone();
        let store_refresh = store.clone();
        let cred_refresh = credential.clone();
        let mut refresh_cancel = cancel_rx;
        let mut shutdown_refresh = self.inner.shutdown_rx.clone();
        let refresh_interval = self.inner.refresh_interval;
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(refresh_interval) => {}
                    _ = refresh_cancel.wait_for(|&v| v) => return,
                    _ = shutdown_refresh.wait_for(|&v| v) => return,
                }
                let _ = mgr_refresh
                    .refresh_catalog_once(&store_refresh, &cred_refresh)
                    .await;
            }
        });

        true
    }

    fn ensure_workspace_stream(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
        workspace_id: &str,
    ) {
        if !self.ensure_live(store, credential) {
            return;
        }
        let key = credential.scope.scope_key();
        let (stream_cancel_rx, caught_up, roster_revision) = {
            let mut guard = self.inner.state.lock().expect("replica manager lock");
            let Some(scope) = guard.scopes.get_mut(&key) else {
                return;
            };
            let Some(ref mut live) = scope.live else {
                return;
            };
            if live.streams.contains_key(workspace_id) {
                return;
            }
            let (tx, rx) = watch::channel(false);
            let caught_up = Arc::new(AtomicBool::new(false));
            let roster_rev = Arc::clone(&live.roster_revision);
            live.streams.insert(
                workspace_id.to_owned(),
                LiveStreamEntry {
                    cancel_tx: tx,
                    caught_up: Arc::clone(&caught_up),
                },
            );
            (rx, caught_up, roster_rev)
        };

        let mgr = self.clone();
        let store_clone = store.clone();
        let cred_clone = credential.clone();
        let ws_id = workspace_id.to_owned();
        let key_clone = key;

        tokio::spawn(async move {
            let roster_ref = Arc::clone(&roster_revision);
            let caught_ref = Arc::clone(&caught_up);
            let mgr_revoked = mgr.clone();
            let store_revoked = store_clone.clone();
            let cred_revoked = cred_clone.clone();
            let ws_revoked = ws_id.clone();
            let key_revoked = key_clone.clone();
            let roster_revoked = Arc::clone(&roster_revision);

            sync_workspace_replica(
                store_clone.clone(),
                cred_clone.clone(),
                ws_id.clone(),
                stream_cancel_rx,
                move || {
                    roster_ref.fetch_add(1, Ordering::Relaxed);
                },
                move || {
                    caught_ref.store(true, Ordering::Release);
                },
                move || {
                    roster_revoked.fetch_add(1, Ordering::Relaxed);
                    {
                        let mut guard = mgr_revoked.inner.state.lock().expect("replica lock");
                        if let Some(scope) = guard.scopes.get_mut(&key_revoked)
                            && let Some(ref mut live) = scope.live
                            && let Some(entry) = live.streams.remove(&ws_revoked)
                        {
                            let _ = entry.cancel_tx.send(true);
                        }
                    }
                    let _ = store_revoked.remove_workspace(&cred_revoked.scope, &ws_revoked);
                },
            )
            .await;

            // Remove finished stream entry if still ours.
            let mut guard = mgr.inner.state.lock().expect("replica manager lock");
            if let Some(scope) = guard.scopes.get_mut(&key_clone)
                && let Some(ref mut live) = scope.live
                && live
                    .streams
                    .get(&ws_id)
                    .is_some_and(|e| Arc::ptr_eq(&e.caught_up, &caught_up))
            {
                live.streams.remove(&ws_id);
            }
        });
    }

    fn ensure_outbox(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
    ) -> Option<watch::Receiver<bool>> {
        if *self.inner.shutdown_rx.borrow()
            || !self.link_matches(&credential.scope)
            || store.receipt_revoked(&credential.scope).unwrap_or(true)
        {
            return None;
        }
        store.next_mutation(&credential.scope).ok().flatten()?;

        let key = credential.scope.scope_key();
        let (cancel_rx, wake) = {
            let mut guard = self.inner.state.lock().expect("replica manager lock");
            let scope = guard
                .scopes
                .entry(key.clone())
                .or_insert_with(|| ActiveScope {
                    credential: credential.clone(),
                    in_flight: 0,
                    live: None,
                    outbox: None,
                });
            if let Some(ref outbox) = scope.outbox
                && !*outbox.cancel_tx.borrow()
            {
                outbox.wake.notify_one();
                return Some(outbox.cancel_tx.subscribe());
            }
            let (tx, rx) = watch::channel(false);
            let wake = Arc::new(Notify::new());
            scope.outbox = Some(OutboxEntryState {
                cancel_tx: tx,
                wake: Arc::clone(&wake),
            });
            (rx, wake)
        };

        let mgr = self.clone();
        let store_clone = store.clone();
        let cred_clone = credential.clone();
        let rx_for_caller = cancel_rx.clone();
        let key_clone = key;

        tokio::spawn(async move {
            let mgr_can = mgr.clone();
            let store_can = store_clone.clone();
            let scope_can = cred_clone.scope.clone();
            run_workspace_outbox(
                store_clone.clone(),
                cred_clone.clone(),
                cancel_rx.clone(),
                Arc::clone(&wake),
                move || {
                    !*mgr_can.inner.shutdown_rx.borrow()
                        && mgr_can.link_matches(&scope_can)
                        && !store_can.receipt_revoked(&scope_can).unwrap_or(true)
                },
            )
            .await;

            let mut restart_cred: Option<ReplicaCredential> = None;
            {
                let mut guard = mgr.inner.state.lock().expect("replica manager lock");
                if let Some(scope) = guard.scopes.get_mut(&key_clone) {
                    let is_same = scope
                        .outbox
                        .as_ref()
                        .is_some_and(|o| Arc::ptr_eq(&o.wake, &wake));
                    if is_same {
                        scope.outbox = None;
                        if !*mgr.inner.shutdown_rx.borrow()
                            && !*cancel_rx.borrow()
                            && mgr.link_matches(&scope.credential.scope)
                            && !store_clone
                                .receipt_revoked(&scope.credential.scope)
                                .unwrap_or(true)
                            && store_clone
                                .next_mutation(&scope.credential.scope)
                                .ok()
                                .flatten()
                                .is_some()
                        {
                            restart_cred = Some(scope.credential.clone());
                        } else if scope.in_flight == 0 && scope.live.is_none() {
                            guard.scopes.remove(&key_clone);
                        }
                    }
                }
            }
            if let Some(cred) = restart_cred {
                mgr.ensure_outbox(&store_clone, &cred);
            }
        });

        Some(rx_for_caller)
    }

    async fn refresh_catalog_once(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
    ) -> CatalogRefreshOutcome {
        let key = credential.scope.scope_key();
        let generation = self.generation_of(&key);
        if *self.inner.shutdown_rx.borrow()
            || !self.link_matches(&credential.scope)
            || store.receipt_revoked(&credential.scope).unwrap_or(true)
        {
            return CatalogRefreshOutcome::Unauthorized;
        }
        let roster_before = {
            let guard = self.inner.state.lock().expect("replica manager lock");
            guard
                .scopes
                .get(&key)
                .and_then(|s| s.live.as_ref())
                .map(|l| {
                    (
                        Arc::clone(&l.roster_revision),
                        l.roster_revision.load(Ordering::Relaxed),
                    )
                })
        };

        let Ok(origin) = ServiceOrigin::parse(&credential.scope.service) else {
            return CatalogRefreshOutcome::Offline;
        };
        let Ok(client) = ServiceClient::with_timeout(origin, self.inner.service_deadline) else {
            return CatalogRefreshOutcome::Offline;
        };
        let mut shutdown = self.inner.shutdown_rx.clone();
        let resp = tokio::select! {
            res = client.list_workspaces(credential.bearer.expose_secret()) => res,
            _ = shutdown.wait_for(|&v| v) => return CatalogRefreshOutcome::Offline,
        };
        if *self.inner.shutdown_rx.borrow() || generation != self.generation_of(&key) {
            return CatalogRefreshOutcome::Offline;
        }
        let rows = match resp {
            Ok(rows) => rows,
            Err(ServiceError::Unauthorized) => {
                self.forget_scope(store, &credential.scope);
                return CatalogRefreshOutcome::Unauthorized;
            }
            Err(_) => return CatalogRefreshOutcome::Offline,
        };
        if *self.inner.shutdown_rx.borrow() || generation != self.generation_of(&key) {
            return CatalogRefreshOutcome::Offline;
        }
        if let Some((ref arc_before, rev_before)) = roster_before {
            let guard = self.inner.state.lock().expect("replica manager lock");
            if let Some(live_after) = guard.scopes.get(&key).and_then(|s| s.live.as_ref())
                && Arc::ptr_eq(&live_after.roster_revision, arc_before)
                && live_after.roster_revision.load(Ordering::Relaxed) != rev_before
            {
                return CatalogRefreshOutcome::Synced;
            }
        }

        let retained: HashSet<String> = rows.iter().map(|r| r.id.clone()).collect();
        match store.save_catalog(&credential.scope, rows) {
            Ok(true) => {}
            Ok(false) => return CatalogRefreshOutcome::Unauthorized,
            Err(_) => return CatalogRefreshOutcome::Offline,
        }

        {
            let mut guard = self.inner.state.lock().expect("replica manager lock");
            if let Some(scope) = guard.scopes.get_mut(&key)
                && let Some(ref mut live) = scope.live
            {
                let stale_ids: Vec<String> = live
                    .streams
                    .keys()
                    .filter(|id| !retained.contains(*id))
                    .cloned()
                    .collect();
                for id in stale_ids {
                    if let Some(entry) = live.streams.remove(&id) {
                        let _ = entry.cancel_tx.send(true);
                    }
                }
                live.catalog_synced = true;
            }
        }
        CatalogRefreshOutcome::Synced
    }

    async fn prepare_request(
        &self,
        service: &str,
        token: &str,
    ) -> Result<(WorkspaceReplicaStore, ReplicaCredential, ScopeGuard), ReplicaError> {
        let store = self.ensure_store()?;
        let credential = self.resolve_credential(service, token).await?;
        if *self.inner.shutdown_rx.borrow() {
            return Err(ReplicaError::sign_in_required());
        }
        if !self.link_matches(&credential.scope) {
            return Err(ReplicaError::account_mismatch());
        }
        if store.receipt_revoked(&credential.scope).unwrap_or(true) {
            return Err(ReplicaError::sign_in_required());
        }
        let key = self.begin_scope_request(&credential);
        if store
            .next_mutation(&credential.scope)
            .ok()
            .flatten()
            .is_some()
        {
            self.ensure_outbox(&store, &credential);
        }
        Ok((
            store,
            credential,
            ScopeGuard {
                manager: self.clone(),
                key,
            },
        ))
    }

    async fn ensure_catalog_fresh(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
        scope_key: &str,
    ) -> Result<(), ReplicaError> {
        let already_synced = {
            let guard = self.inner.state.lock().expect("replica manager lock");
            guard
                .scopes
                .get(scope_key)
                .and_then(|s| s.live.as_ref())
                .is_some_and(|l| l.catalog_synced)
        };
        if !already_synced {
            match self.refresh_catalog_once(store, credential).await {
                CatalogRefreshOutcome::Unauthorized => return Err(ReplicaError::sign_in_required()),
                CatalogRefreshOutcome::Synced => {
                    if self.ensure_live(store, credential) {
                        let mut guard = self.inner.state.lock().expect("replica manager lock");
                        if let Some(live) = guard
                            .scopes
                            .get_mut(scope_key)
                            .and_then(|s| s.live.as_mut())
                        {
                            live.catalog_synced = true;
                        }
                    }
                }
                CatalogRefreshOutcome::Offline => {}
            }
        }
        if *self.inner.shutdown_rx.borrow()
            || store.receipt_revoked(&credential.scope).unwrap_or(true)
        {
            return Err(ReplicaError::sign_in_required());
        }
        Ok(())
    }

    async fn ensure_workspace_fresh(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
        scope_key: &str,
        workspace_id: &str,
    ) -> Result<(), ReplicaError> {
        let stream_caught_up = {
            let guard = self.inner.state.lock().expect("replica manager lock");
            guard
                .scopes
                .get(scope_key)
                .and_then(|s| s.live.as_ref())
                .and_then(|l| l.streams.get(workspace_id))
                .is_some_and(|e| e.caught_up.load(Ordering::Acquire))
        };
        if !stream_caught_up {
            let gen_before = self.generation_of(scope_key);
            let mut pulled = pull_workspace_replica(
                store,
                credential,
                workspace_id,
                self.inner.service_deadline,
                self.inner.shutdown_rx.clone(),
            )
            .await;
            if *self.inner.shutdown_rx.borrow() || gen_before != self.generation_of(scope_key) {
                pulled = PullOutcome::Offline;
            }
            if pulled == PullOutcome::Unavailable {
                match self.refresh_catalog_once(store, credential).await {
                    CatalogRefreshOutcome::Unauthorized => {
                        return Err(ReplicaError::sign_in_required());
                    }
                    CatalogRefreshOutcome::Synced => {
                        pulled = pull_workspace_replica(
                            store,
                            credential,
                            workspace_id,
                            self.inner.service_deadline,
                            self.inner.shutdown_rx.clone(),
                        )
                        .await;
                    }
                    CatalogRefreshOutcome::Offline => {}
                }
            }
            match pulled {
                PullOutcome::Unauthorized => {
                    self.forget_scope(store, &credential.scope);
                    return Err(ReplicaError::sign_in_required());
                }
                PullOutcome::Revoked => {
                    let _ = store.remove_workspace(&credential.scope, workspace_id);
                    return Err(ReplicaError::unavailable_workspace());
                }
                PullOutcome::Synced { .. } => {
                    self.ensure_workspace_stream(store, credential, workspace_id);
                }
                PullOutcome::Unavailable | PullOutcome::Offline => {}
            }
        }
        if *self.inner.shutdown_rx.borrow()
            || store.receipt_revoked(&credential.scope).unwrap_or(true)
        {
            return Err(ReplicaError::sign_in_required());
        }
        Ok(())
    }

    // ---- RPC Handlers ----

    pub async fn handle_catalog(
        &self,
        req: CatalogRequest,
    ) -> Result<CatalogResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_catalog_fresh(&store, &credential, &guard.key)
            .await?;
        let snapshot = store
            .catalog(&credential.scope)
            .map_err(|err| ReplicaError::failed(err.to_string()))?
            .ok_or_else(ReplicaError::sync_pending)?;
        Ok(CatalogResponse {
            workspaces: snapshot.workspaces.iter().map(workspace_to_proto).collect(),
            has_default_id: snapshot.default_id.is_some(),
            default_id: snapshot.default_id.unwrap_or_default(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub async fn handle_select_workspace(
        &self,
        req: SelectWorkspaceRequest,
    ) -> Result<SelectWorkspaceResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_catalog_fresh(&store, &credential, &guard.key)
            .await?;
        let selected = store
            .select(&credential.scope, &req.workspace_id)
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        if !selected {
            return Err(ReplicaError::unavailable_workspace());
        }
        Ok(SelectWorkspaceResponse {})
    }

    pub async fn handle_list_tasks(
        &self,
        req: ListTasksRequest,
    ) -> Result<ListTasksResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &req.workspace_id)
            .await?;
        let proto_filters = req.filters.unwrap_or_default();
        let priority = if proto_filters.priority.is_empty() {
            None
        } else {
            Some(
                TaskPriority::parse(&proto_filters.priority)
                    .ok_or_else(|| ReplicaError::usage("Invalid priority filter."))?,
            )
        };
        let filters = TaskFilters {
            status: (!proto_filters.status.is_empty()).then_some(proto_filters.status),
            priority,
            owner: (!proto_filters.owner.is_empty()).then_some(proto_filters.owner),
            search: (!proto_filters.search.is_empty()).then_some(proto_filters.search),
        };
        let read = store
            .read_task_list(&credential.scope, &req.workspace_id, &filters)
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(map_read_content_error)?;
        Ok(ListTasksResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            tasks: snapshot.tasks.iter().map(task_to_proto).collect(),
            statuses: snapshot.statuses.iter().map(status_to_proto).collect(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub async fn handle_get_task(
        &self,
        req: GetTaskRequest,
    ) -> Result<GetTaskResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &req.workspace_id)
            .await?;
        let number = req.has_number.then_some(req.number);
        let task_id = (!req.task_id.is_empty()).then_some(req.task_id.as_str());
        if number.is_some() == task_id.is_some() {
            return Err(ReplicaError::usage(
                "Specify either a Task number or a Task ID.",
            ));
        }
        let read = store
            .read_task_view(&credential.scope, &req.workspace_id, number, task_id)
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(map_read_content_error)?;
        Ok(GetTaskResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            task: Some(task_to_proto(&snapshot.task)),
            status: snapshot.status.as_ref().map(status_to_proto),
            comments: snapshot.comments.iter().map(comment_to_proto).collect(),
            project: snapshot.project.as_ref().map(project_context_to_proto),
            content_trust: snapshot.content_trust,
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub async fn handle_list_documents(
        &self,
        req: ListDocumentsRequest,
    ) -> Result<ListDocumentsResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &req.workspace_id)
            .await?;
        let read = store
            .read_document_list(&credential.scope, &req.workspace_id)
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(map_read_content_error)?;
        Ok(ListDocumentsResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            documents: snapshot
                .documents
                .iter()
                .map(document_list_item_to_proto)
                .collect(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub async fn handle_get_document(
        &self,
        req: GetDocumentRequest,
    ) -> Result<GetDocumentResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        if uuid::Uuid::parse_str(&req.document_id).is_err() {
            return Err(ReplicaError::usage("No Document matches that reference."));
        }
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &req.workspace_id)
            .await?;
        let read = store
            .read_document_view(&credential.scope, &req.workspace_id, &req.document_id)
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let mut snapshot = read.map_err(map_read_content_error)?;
        // Replica stores metadata-only Documents (ADR-0069); fetch live content when online
        // and fall back to local metadata with empty content on offline/transient failures.
        if let Ok(origin) = ServiceOrigin::parse(&credential.scope.service)
            && let Ok(client) = ServiceClient::with_timeout(origin, self.inner.service_deadline)
            && let Ok(output) = client
                .query_workspace(
                    credential.bearer.expose_secret(),
                    &req.workspace_id,
                    &WorkspaceQueryInput {
                        query_type: GET_DOCUMENT_QUERY.to_owned(),
                        payload: serde_json::Value::String(req.document_id.clone()),
                    },
                )
                .await
            && !output.result.is_null()
            && let Ok(live_doc) = serde_json::from_value::<WorkspaceDocument>(output.result)
        {
            snapshot.document = live_doc.with_defaults();
            snapshot.cache = CacheInfo {
                synced_at: now_unix_ms(),
                age_ms: 0,
            };
        }
        Ok(GetDocumentResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            document: Some(document_to_proto(&snapshot.document)),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub async fn handle_list_projects(
        &self,
        req: ListProjectsRequest,
    ) -> Result<ListProjectsResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &req.workspace_id)
            .await?;
        let read = store
            .read_project_list(&credential.scope, &req.workspace_id)
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(map_read_content_error)?;
        Ok(ListProjectsResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            projects: snapshot.projects.iter().map(project_to_proto).collect(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub async fn handle_get_project(
        &self,
        req: GetProjectRequest,
    ) -> Result<GetProjectResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        let reference = req.reference.trim();
        if reference.is_empty() || reference.chars().count() > 256 {
            return Err(ReplicaError::usage(
                "Enter a Project name, ID, or short reference.",
            ));
        }
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &req.workspace_id)
            .await?;
        let read = store
            .read_project_view(&credential.scope, &req.workspace_id, reference)
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(map_read_content_error)?;
        Ok(GetProjectResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            project: Some(project_to_proto(&snapshot.project)),
            progress: Some(project_progress_to_proto(snapshot.progress)),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub async fn handle_mutate(&self, req: MutateRequest) -> Result<MutateResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, _guard) = self.prepare_request(&cred.service, &cred.token).await?;
        let payload: serde_json::Value = serde_json::from_str(&req.payload_json)
            .map_err(|_| ReplicaError::usage("Invalid mutation payload JSON."))?;
        let mutation = ReplicaMutation {
            mutation_id: req.mutation_id.clone(),
            mutation_type: req.mutation_type,
            payload,
        };
        validate_replica_mutation(&mutation).map_err(|_| {
            if mutation.mutation_type == CREATE_DOCUMENT_MUTATION {
                ReplicaError::usage("A Document title must contain 1 to 256 characters.")
            } else if mutation.mutation_type.starts_with("projects.") {
                ReplicaError::usage("Check the Project name and metadata.")
            } else {
                ReplicaError::usage("Invalid Task fields. Check the supported values.")
            }
        })?;

        match store
            .enqueue(&credential.scope, &req.workspace_id, mutation)
            .map_err(|err| ReplicaError::failed(err.to_string()))?
        {
            EnqueueResult::Ok => {}
            EnqueueResult::Guest => {
                return Err(ReplicaError::usage("Guests can only view this Workspace."));
            }
            EnqueueResult::Unavailable => return Err(ReplicaError::unavailable_workspace()),
            EnqueueResult::Conflict => {
                return Err(ReplicaError::usage(
                    "Mutation ID is already queued for a different write.",
                ));
            }
        }

        let mut outbox_cancel = self.ensure_outbox(&store, &credential);
        let mut shutdown = self.inner.shutdown_rx.clone();

        if req.wait {
            let deadline = Instant::now() + Duration::from_millis(MUTATION_WAIT_MS);
            loop {
                let outcome = store
                    .outcome(&credential.scope, &req.workspace_id, &req.mutation_id)
                    .map_err(|err| ReplicaError::failed(err.to_string()))?;
                match outcome {
                    Some(MutationOutcome::Confirmed { result, .. }) => {
                        self.ensure_workspace_stream(&store, &credential, &req.workspace_id);
                        let result_json =
                            serde_json::to_string(&result).unwrap_or_else(|_| "null".to_owned());
                        return Ok(MutateResponse {
                            mutation_id: req.mutation_id,
                            queued: false,
                            result_json,
                        });
                    }
                    Some(MutationOutcome::Rejected { code, message }) => {
                        if code == "sign_in_required" {
                            return Err(ReplicaError::sign_in_required());
                        }
                        let msg = if code == "unconfirmed" {
                            "The previous write could not be confirmed safely. Check current data before retrying.".to_owned()
                        } else {
                            message.unwrap_or_else(|| {
                                "The Service rejected the Workspace write. Check the inputs and current data.".to_owned()
                            })
                        };
                        return Err(if code == "usage" {
                            ReplicaError::usage(msg)
                        } else {
                            ReplicaError::failed(msg)
                        });
                    }
                    None => return Err(ReplicaError::unavailable_workspace()),
                    Some(MutationOutcome::Pending) => {}
                }
                if *shutdown.borrow() {
                    return Err(ReplicaError::sign_in_required());
                }
                if outbox_cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
                    return Err(ReplicaError::sign_in_required());
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let step = remaining.min(Duration::from_millis(50));
                let mut outbox_finished = false;
                tokio::select! {
                    _ = tokio::time::sleep(step) => {}
                    _ = shutdown.wait_for(|&v| v) => return Err(ReplicaError::sign_in_required()),
                    res = async {
                        if let Some(ref mut rx) = outbox_cancel {
                            rx.wait_for(|&v| v).await
                        } else {
                            std::future::pending().await
                        }
                    } => {
                        match res {
                            Ok(_) => return Err(ReplicaError::sign_in_required()),
                            // Sender dropped on normal completion (queue drained): re-check store outcome immediately!
                            Err(_) => {
                                outbox_finished = true;
                            }
                        }
                    }
                }
                if outbox_finished {
                    outbox_cancel = None;
                }
            }
        }

        if *shutdown.borrow() || outbox_cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
            return Err(ReplicaError::sign_in_required());
        }
        Ok(MutateResponse {
            mutation_id: req.mutation_id,
            queued: true,
            result_json: String::new(),
        })
    }

    pub async fn handle_forget(&self, req: ForgetRequest) -> Result<ForgetResponse, ReplicaError> {
        let origin = ServiceOrigin::parse(&req.service)
            .map_err(|_| ReplicaError::usage("Invalid Service origin."))?;
        if req.account_id.is_empty() || req.receipt_id.is_empty() {
            return Err(ReplicaError::usage("Invalid forget scope."));
        }
        let scope = WorkspaceReplicaScope {
            service: origin.as_str().to_owned(),
            account_id: req.account_id,
            receipt_id: Some(req.receipt_id),
        };
        let db_exists = self
            .inner
            .state_dir
            .join(types::REPLICA_DATABASE_FILE)
            .exists();
        if db_exists {
            let store = self.ensure_store()?;
            self.forget_scope(&store, &scope);
        } else {
            // Still fence any in-memory tokens/generations even if DB wasn't created yet.
            let key = workspace_scope_key(&scope.service, &scope.account_id);
            let mut guard = self.inner.state.lock().expect("replica manager lock");
            let next_gen = guard.generations.get(&key).copied().unwrap_or(0) + 1;
            guard.generations.insert(key.clone(), next_gen);
            guard.tokens.retain(|_, v| v.scope_key != key);
        }
        Ok(ForgetResponse {})
    }
}

fn map_read_content_error(err: ReadContentError) -> ReplicaError {
    match err {
        ReadContentError::WorkspaceUnavailable => ReplicaError::unavailable_workspace(),
        ReadContentError::SyncPending => ReplicaError::sync_pending(),
        ReadContentError::TaskNotFound => ReplicaError::usage("No Task matches that reference."),
        ReadContentError::DocumentNotFound => {
            ReplicaError::usage("No Document matches that reference.")
        }
        ReadContentError::ProjectNotFound => ReplicaError::usage(
            "No unique Project matches that reference. Use a Project ID from the list.",
        ),
    }
}

struct ScopeGuard {
    manager: WorkspaceReplicaManager,
    key: String,
}

impl Drop for ScopeGuard {
    fn drop(&mut self) {
        self.manager.end_scope_request(&self.key);
    }
}

struct ActiveAccountLink {
    service: String,
    account_id: String,
}

fn read_active_account_link(state_dir: &Path) -> Option<ActiveAccountLink> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_secs(2)).ok()?;
    let has_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'account_link'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return None;
    }
    let (service, account_id, unlinked_at): (String, String, Option<i64>) = conn
        .query_row(
            "SELECT service, account_id, unlinked_at FROM account_link WHERE singleton = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok()?;
    if unlinked_at.is_some() {
        return None;
    }
    Some(ActiveAccountLink {
        service,
        account_id,
    })
}
