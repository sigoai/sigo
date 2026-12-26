//! Resident Workspace replica manager: lazy SQLite store, credentials, and session bookkeeping.

use crate::types::WorkspaceScopeKey;
use sigo_types::id::WorkspaceId;
mod handlers;
mod sessions;

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sha2::{Digest, Sha256};
use sigo_service_client::pat::parse_personal_access_token;
use sigo_service_client::workspaces::WORKSPACE_SYNC_CONTRACT_VERSION;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::error::{ErrorKind, codes};
use sigo_types::id::AccountId;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::Clock;
use tokio::sync::{Notify, watch};
use tokio_util::task::TaskTracker;
use zeroize::Zeroizing;

use crate::config::{ActiveAccountLinkPort, Config, ReplicaCredentialPort};
use crate::error::{ReplicaError, SyncContractMismatch};
use crate::model::ReadContentError;
use crate::store::{WorkspaceReplicaStore, pending_services_if_exists};
use crate::sync::ReplicaCredential;
use crate::types::WorkspaceReplicaScope;

const MUTATION_WAIT_MS: u64 = 2_000;

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CatalogRefreshOutcome {
    Synced,
    Unauthorized,
    Offline,
}

pub(crate) struct LiveStreamEntry {
    cancel_tx: watch::Sender<bool>,
    caught_up: Arc<AtomicBool>,
}

pub(crate) struct LiveSession {
    cancel_tx: watch::Sender<bool>,
    streams: HashMap<WorkspaceId, LiveStreamEntry>,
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

pub(crate) struct OutboxEntryState {
    cancel_tx: watch::Sender<bool>,
    wake: Arc<Notify>,
}

pub(crate) struct ActiveScope {
    credential: ReplicaCredential,
    in_flight: usize,
    live: Option<LiveSession>,
    outbox: Option<OutboxEntryState>,
}

pub(crate) struct CachedToken {
    scope_key: WorkspaceScopeKey,
    account_id: AccountId,
}

pub(crate) struct ManagerState {
    scopes: HashMap<WorkspaceScopeKey, ActiveScope>,
    /// Keyed by the SHA-256 digest of `[service, token]`.
    tokens: HashMap<String, CachedToken>,
    generations: HashMap<WorkspaceScopeKey, u64>,
    /// Services that refused this build's contract version, until one of their pulls succeeds.
    contract_mismatches: HashMap<String, SyncContractMismatch>,
}

/// Resident Workspace replica coordinator owned by `sigo-daemon`.
#[derive(Clone)]
pub struct WorkspaceReplicaManager {
    inner: Arc<ManagerInner>,
}

pub(crate) struct ManagerInner {
    state_dir: PathBuf,
    credential_port: Option<Arc<dyn ReplicaCredentialPort>>,
    account_link_port: Arc<dyn ActiveAccountLinkPort>,
    tasks: TaskTracker,
    clock: Arc<dyn Clock>,
    idle_timeout: Duration,
    refresh_interval: Duration,
    service_deadline: Duration,
    shutdown_tx: watch::Sender<bool>,
    shutdown_rx: watch::Receiver<bool>,
    state: Mutex<ManagerState>,
    store: tokio::sync::Mutex<Option<WorkspaceReplicaStore>>,
}

impl WorkspaceReplicaManager {
    pub fn new(config: Config) -> Self {
        let Config {
            state_dir,
            tasks,
            clock,
            credential_port,
            account_link_port,
            idle_timeout,
            refresh_interval,
            service_deadline,
        } = config;
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        Self {
            inner: Arc::new(ManagerInner {
                state_dir,
                credential_port,
                account_link_port,
                tasks,
                clock,
                idle_timeout,
                refresh_interval,
                service_deadline,
                shutdown_tx,
                shutdown_rx,
                store: tokio::sync::Mutex::new(None),
                state: Mutex::new(ManagerState {
                    scopes: HashMap::new(),
                    tokens: HashMap::new(),
                    generations: HashMap::new(),
                    contract_mismatches: HashMap::new(),
                }),
            }),
        }
    }

    /// Starts outbox senders at daemon boot ONLY if `workspace-replica.sqlite` already exists
    /// and contains pending outbox mutations; otherwise stays completely idle with zero DB handles.
    pub fn resume_pending_outboxes_at_boot(&self) {
        let Some(port) = self.inner.credential_port.clone() else {
            return;
        };
        let manager = self.clone();
        let tasks = self.inner.tasks.clone();
        tasks.spawn(async move {
            for service in pending_services_if_exists(&manager.inner.state_dir).await {
                if *manager.inner.shutdown_rx.borrow() {
                    return;
                }
                let Ok(origin) = ServiceOrigin::parse(&service) else {
                    continue;
                };
                let origin_str = origin.as_str().to_owned();
                let saved = port.read(&origin_str).await;
                if let Some(saved) = saved
                    && !*manager.inner.shutdown_rx.borrow()
                {
                    let (Ok(account_id), Ok(receipt_id)) = (
                        AccountId::try_from(saved.account_id),
                        saved.receipt_id.parse(),
                    ) else {
                        continue;
                    };
                    let cred = ReplicaCredential {
                        scope: WorkspaceReplicaScope {
                            service: origin.as_str().to_owned(),
                            account_id,
                            receipt_id: Some(receipt_id),
                        },
                        bearer: saved.bearer,
                    };
                    if let Ok(store) = manager.ensure_store().await {
                        manager.ensure_outbox(&store, &cred).await;
                    }
                }
            }
        });
    }

    /// Stops all active live subscriptions, outbox senders, and closes `workspace-replica.sqlite`.
    pub async fn shutdown(&self) {
        let _ = self.inner.shutdown_tx.send(true);
        {
            let mut guard = self.inner.state.lock_unpoisoned();
            for (_, mut scope) in guard.scopes.drain() {
                if let Some(mut live) = scope.live.take() {
                    live.abort_all();
                }
                if let Some(outbox) = scope.outbox.take() {
                    let _ = outbox.cancel_tx.send(true);
                }
            }
            guard.tokens.clear();
        }
        self.inner.tasks.close();
        self.inner.tasks.wait().await;
        let store = self.inner.store.lock().await.take();
        if let Some(store) = store {
            store.close().await;
        }
    }

    async fn ensure_store(&self) -> Result<WorkspaceReplicaStore, ReplicaError> {
        let mut guard = self.inner.store.lock().await;
        if *self.inner.shutdown_rx.borrow() {
            return Err(ReplicaError::failed("Workspace replica is shutting down."));
        }
        if let Some(ref store) = *guard {
            return Ok(store.clone());
        }
        let store = WorkspaceReplicaStore::open_with_clock(
            &self.inner.state_dir,
            Arc::clone(&self.inner.clock),
        )
        .await
        .map_err(|err| match err.migration_drift() {
            Some(drift) => ReplicaError::new(
                ErrorKind::FailedPrecondition,
                codes::STORE_MIGRATION_DRIFT,
                drift.to_string(),
            ),
            None => ReplicaError::failed(format!("Workspace replica store error: {err}")),
        })?;
        *guard = Some(store.clone());
        Ok(store)
    }

    /// Why Workspace sync with `service` is stopped, when it refused this build's contract version.
    pub fn contract_mismatch(&self, service: &str) -> Option<SyncContractMismatch> {
        let guard = self.inner.state.lock_unpoisoned();
        guard.contract_mismatches.get(service).copied()
    }

    fn set_contract_mismatch(&self, service: &str, mismatch: Option<SyncContractMismatch>) {
        let mut guard = self.inner.state.lock_unpoisoned();
        let Some(mismatch) = mismatch else {
            guard.contract_mismatches.remove(service);
            return;
        };
        let known = guard
            .contract_mismatches
            .insert(service.to_owned(), mismatch);
        if known.is_none() {
            tracing::warn!(
                service,
                contract_version = WORKSPACE_SYNC_CONTRACT_VERSION,
                required_version = mismatch.required_version,
                "Workspace sync stopped: this Sigo build is out of date"
            );
        }
    }

    fn generation_of(&self, scope_key: &WorkspaceScopeKey) -> u64 {
        let guard = self.inner.state.lock_unpoisoned();
        guard.generations.get(scope_key).copied().unwrap_or(0)
    }

    async fn link_matches(&self, scope: &WorkspaceReplicaScope) -> bool {
        let Some(link) = self.inner.account_link_port.active_account_link().await else {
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
            let Some(port) = self.inner.credential_port.clone() else {
                return Err(ReplicaError::sign_in_required());
            };
            let saved = port.read(&service).await;
            let Some(saved) = saved else {
                return Err(ReplicaError::sign_in_required());
            };
            let account_id = AccountId::try_from(saved.account_id)
                .map_err(|_| ReplicaError::sign_in_required())?;
            return Ok(ReplicaCredential {
                scope: WorkspaceReplicaScope {
                    service,
                    account_id,
                    receipt_id: Some(
                        saved
                            .receipt_id
                            .parse()
                            .map_err(|_| ReplicaError::usage("Invalid credential receipt."))?,
                    ),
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
            let guard = self.inner.state.lock_unpoisoned();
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
        let account_id =
            AccountId::try_from(session.user.id).map_err(|_| ReplicaError::sign_in_required())?;
        let scope = WorkspaceReplicaScope {
            service,
            account_id,
            receipt_id: None,
        };
        if self.link_matches(&scope).await {
            let mut guard = self.inner.state.lock_unpoisoned();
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

    fn begin_scope_request(&self, credential: &ReplicaCredential) -> WorkspaceScopeKey {
        let key = credential.scope.scope_key();
        let mut guard = self.inner.state.lock_unpoisoned();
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

    fn end_scope_request(&self, key: &WorkspaceScopeKey) {
        let mut guard = self.inner.state.lock_unpoisoned();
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

    async fn forget_scope(&self, store: &WorkspaceReplicaStore, scope: &WorkspaceReplicaScope) {
        let key = scope.scope_key();
        {
            let mut guard = self.inner.state.lock_unpoisoned();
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
        let _ = store.forget(scope).await;
    }
}

fn map_read_content_error(err: &ReadContentError) -> ReplicaError {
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

pub(crate) struct ScopeGuard {
    manager: WorkspaceReplicaManager,
    pub(crate) key: WorkspaceScopeKey,
}

impl Drop for ScopeGuard {
    fn drop(&mut self) {
        self.manager.end_scope_request(&self.key);
    }
}
