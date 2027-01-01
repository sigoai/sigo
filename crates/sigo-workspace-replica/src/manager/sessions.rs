//! Live catalog refresh, workspace stream, outbox and freshness coordination.

use crate::types::WorkspaceScopeKey;
use sigo_types::id::WorkspaceId;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::sync::MutexExt;
use tokio::sync::{Notify, watch};

use crate::error::ReplicaError;
use crate::manager::{
    ActiveScope, CatalogRefreshOutcome, LiveSession, LiveStreamEntry, OutboxEntryState, ScopeGuard,
    WorkspaceReplicaManager,
};
use crate::report_files::ReportFiles;
use crate::sender::run_workspace_outbox;
use crate::store::WorkspaceReplicaStore;
use crate::sync::{
    PullOutcome, ReplicaCredential, StreamProgress, pull_workspace_replica, sync_workspace_replica,
};

/// When a request asks the Service before it reads the replica.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AskService {
    /// The live stream keeps the replica up to date while it is connected.
    UnlessLive,
    /// The caller decides from the rows. A stream whose connection died can look connected.
    Always,
}

impl WorkspaceReplicaManager {
    pub(crate) async fn ensure_live(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
    ) -> bool {
        if self.inner.shutdown.is_cancelled()
            || !self.link_matches(&credential.scope).await
            || store
                .receipt_revoked(&credential.scope)
                .await
                .unwrap_or(true)
        {
            return false;
        }
        let key = credential.scope.scope_key();
        let mut guard = self.inner.state.lock_unpoisoned();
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
            && !live.cancel_tx.is_cancelled()
        {
            live.idle_reset.notify_one();
            return true;
        }

        let cancel_tx = self.inner.shutdown.child_token();
        let cancel_rx = cancel_tx.clone();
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
        let idle_cancel = cancel_rx.clone();
        let idle_timeout = self.inner.idle_timeout;
        let tasks = self.inner.tasks.clone();
        tasks.spawn(async move {
            let mut received = None;
            loop {
                tokio::select! {
                    () = tokio::time::sleep(idle_timeout) => {
                        let mut guard = mgr_idle.inner.state.lock_unpoisoned();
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
                        // A large Workspace takes longer to arrive than the pause after a command. Stopping it
                        // halfway would start it again with the next command and never finish.
                        let progress = scope.live.as_ref().and_then(LiveSession::catching_up);
                        if progress.is_some() && progress != received {
                            received = progress;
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
                    () = idle_reset.notified() => {}
                    () = idle_cancel.cancelled() => return,
                }
            }
        });

        // Spawn periodic catalog refresh task while live session is active.
        let mgr_refresh = self.clone();
        let store_refresh = store.clone();
        let cred_refresh = credential.clone();
        let refresh_cancel = cancel_rx;
        let refresh_interval = self.inner.refresh_interval;
        let tasks = self.inner.tasks.clone();
        tasks.spawn(async move {
            loop {
                tokio::select! {
                    () = tokio::time::sleep(refresh_interval) => {}
                    () = refresh_cancel.cancelled() => return,
                }
                let _ = mgr_refresh
                    .refresh_catalog_once(&store_refresh, &cred_refresh)
                    .await;
            }
        });

        true
    }

    pub(crate) async fn ensure_workspace_stream(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
        workspace_id: &WorkspaceId,
    ) {
        if self.contract_mismatch(&credential.scope.service).is_some()
            || !self.ensure_live(store, credential).await
        {
            return;
        }
        let key = credential.scope.scope_key();
        let (stream_cancel_rx, progress, roster_revision) = {
            let mut guard = self.inner.state.lock_unpoisoned();
            let Some(scope) = guard.scopes.get_mut(&key) else {
                return;
            };
            let Some(ref mut live) = scope.live else {
                return;
            };
            if live.streams.contains_key(workspace_id) {
                return;
            }
            let tx = live.cancel_tx.child_token();
            let rx = tx.clone();
            let progress = Arc::new(StreamProgress::default());
            let roster_rev = Arc::clone(&live.roster_revision);
            live.streams.insert(
                workspace_id.to_owned(),
                LiveStreamEntry {
                    cancel_tx: tx,
                    progress: Arc::clone(&progress),
                },
            );
            (rx, progress, roster_rev)
        };

        let mgr = self.clone();
        let store_clone = store.clone();
        let cred_clone = credential.clone();
        let ws_id = workspace_id.to_owned();
        let key_clone = key;

        let tasks = self.inner.tasks.clone();
        tasks.spawn(async move {
            let roster_ref = Arc::clone(&roster_revision);
            let mgr_revoked = mgr.clone();
            let store_revoked = store_clone.clone();
            let cred_revoked = cred_clone.clone();
            let ws_revoked = ws_id.clone();
            let key_revoked = key_clone.clone();
            let roster_revoked = Arc::clone(&roster_revision);

            let ended = sync_workspace_replica(
                store_clone.clone(),
                cred_clone.clone(),
                ws_id.clone(),
                stream_cancel_rx,
                &progress,
                move || {
                    roster_ref.fetch_add(1, Ordering::Relaxed);
                },
                async move || {
                    roster_revoked.fetch_add(1, Ordering::Relaxed);
                    {
                        let mut guard = mgr_revoked.inner.state.lock_unpoisoned();
                        if let Some(scope) = guard.scopes.get_mut(&key_revoked)
                            && let Some(ref mut live) = scope.live
                            && let Some(entry) = live.streams.remove(&ws_revoked)
                        {
                            entry.cancel_tx.cancel();
                        }
                    }
                    let _ = store_revoked
                        .remove_workspace(&cred_revoked.scope, &ws_revoked)
                        .await;
                },
            )
            .await;
            if let Err(mismatch) = ended {
                mgr.set_contract_mismatch(&cred_clone.scope.service, Some(mismatch));
            }

            // Remove finished stream entry if still ours.
            let mut guard = mgr.inner.state.lock_unpoisoned();
            if let Some(scope) = guard.scopes.get_mut(&key_clone)
                && let Some(ref mut live) = scope.live
                && live
                    .streams
                    .get(&ws_id)
                    .is_some_and(|e| Arc::ptr_eq(&e.progress, &progress))
            {
                live.streams.remove(&ws_id);
            }
        });
    }

    pub(crate) fn ensure_outbox<'a>(
        &'a self,
        store: &'a WorkspaceReplicaStore,
        credential: &'a ReplicaCredential,
    ) -> sigo_types::BoxFuture<'a, Option<super::OutboxWait>> {
        Box::pin(async move {
            if self.inner.shutdown.is_cancelled()
                || !self.link_matches(&credential.scope).await
                || store
                    .receipt_revoked(&credential.scope)
                    .await
                    .unwrap_or(true)
            {
                return None;
            }
            store
                .next_mutation(&credential.scope)
                .await
                .ok()
                .flatten()?;

            let key = credential.scope.scope_key();
            let (wait, wake) = {
                let mut guard = self.inner.state.lock_unpoisoned();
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
                    && !outbox.cancel_tx.is_cancelled()
                {
                    outbox.wake.notify_one();
                    return Some(super::OutboxWait {
                        cancel: outbox.cancel_tx.clone(),
                        finished: outbox.finished.subscribe(),
                    });
                }
                let cancel = self.inner.shutdown.child_token();
                let (finished, rx) = watch::channel(());
                let wake = Arc::new(Notify::new());
                scope.outbox = Some(OutboxEntryState {
                    cancel_tx: cancel.clone(),
                    finished,
                    wake: Arc::clone(&wake),
                });
                (
                    super::OutboxWait {
                        cancel,
                        finished: rx,
                    },
                    wake,
                )
            };

            let mgr = self.clone();
            let store_clone = store.clone();
            let cred_clone = credential.clone();
            let cancel_rx = wait.cancel.clone();
            let key_clone = key;

            let tasks = self.inner.tasks.clone();
            tasks.spawn(async move {
                let mgr_can = mgr.clone();
                let store_can = store_clone.clone();
                let scope_can = cred_clone.scope.clone();
                let drained = run_workspace_outbox(
                    store_clone.clone(),
                    cred_clone.clone(),
                    cancel_rx.clone(),
                    Arc::clone(&wake),
                    ReportFiles::new(&mgr.inner.state_dir),
                    async move || {
                        !mgr_can.inner.shutdown.is_cancelled()
                            && mgr_can.link_matches(&scope_can).await
                            && !store_can.receipt_revoked(&scope_can).await.unwrap_or(true)
                    },
                )
                .await;
                if let Err(mismatch) = drained {
                    mgr.set_contract_mismatch(&cred_clone.scope.service, Some(mismatch));
                }

                let mut restart_cred: Option<ReplicaCredential> = None;
                {
                    let mut guard = mgr.inner.state.lock_unpoisoned();
                    if let Some(scope) = guard.scopes.get_mut(&key_clone) {
                        let is_same = scope
                            .outbox
                            .as_ref()
                            .is_some_and(|o| Arc::ptr_eq(&o.wake, &wake));
                        if is_same {
                            scope.outbox = None;
                            // A refused contract version stays refused, so restarting would only spin.
                            if drained.is_ok()
                                && !mgr.inner.shutdown.is_cancelled()
                                && !cancel_rx.is_cancelled()
                            {
                                restart_cred = Some(scope.credential.clone());
                            } else if scope.in_flight == 0 && scope.live.is_none() {
                                guard.scopes.remove(&key_clone);
                            }
                        }
                    }
                }
                if let Some(cred) = restart_cred {
                    let restarted = mgr.ensure_outbox(&store_clone, &cred).await;
                    if restarted.is_none() {
                        let mut guard = mgr.inner.state.lock_unpoisoned();
                        if guard.scopes.get(&key_clone).is_some_and(|scope| {
                            scope.in_flight == 0 && scope.live.is_none() && scope.outbox.is_none()
                        }) {
                            guard.scopes.remove(&key_clone);
                        }
                    }
                }
            });

            Some(wait)
        })
    }

    pub(crate) async fn refresh_catalog_once(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
    ) -> CatalogRefreshOutcome {
        let key = credential.scope.scope_key();
        let generation = self.generation_of(&key);
        if self.inner.shutdown.is_cancelled()
            || !self.link_matches(&credential.scope).await
            || store
                .receipt_revoked(&credential.scope)
                .await
                .unwrap_or(true)
        {
            return CatalogRefreshOutcome::Unauthorized;
        }
        let roster_before = {
            let guard = self.inner.state.lock_unpoisoned();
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
        let shutdown = self.inner.shutdown.clone();
        let resp = tokio::select! {
            res = client.list_workspaces(credential.bearer.expose_secret()) => res,
            () = shutdown.cancelled() => return CatalogRefreshOutcome::Offline,
        };
        if self.inner.shutdown.is_cancelled() || generation != self.generation_of(&key) {
            return CatalogRefreshOutcome::Offline;
        }
        let rows = match resp {
            Ok(rows) => rows,
            Err(ServiceError::Unauthorized) => {
                self.forget_scope(store, &credential.scope).await;
                return CatalogRefreshOutcome::Unauthorized;
            }
            Err(_) => return CatalogRefreshOutcome::Offline,
        };
        if self.inner.shutdown.is_cancelled() || generation != self.generation_of(&key) {
            return CatalogRefreshOutcome::Offline;
        }
        if let Some((ref arc_before, rev_before)) = roster_before {
            let guard = self.inner.state.lock_unpoisoned();
            if let Some(live_after) = guard.scopes.get(&key).and_then(|s| s.live.as_ref())
                && Arc::ptr_eq(&live_after.roster_revision, arc_before)
                && live_after.roster_revision.load(Ordering::Relaxed) != rev_before
            {
                return CatalogRefreshOutcome::Synced;
            }
        }

        let retained: HashSet<WorkspaceId> = rows.iter().map(|r| r.id.clone()).collect();
        match store.save_catalog(&credential.scope, rows).await {
            Ok(true) => {}
            Ok(false) => return CatalogRefreshOutcome::Unauthorized,
            Err(_) => return CatalogRefreshOutcome::Offline,
        }

        {
            let mut guard = self.inner.state.lock_unpoisoned();
            if let Some(scope) = guard.scopes.get_mut(&key)
                && let Some(ref mut live) = scope.live
            {
                let stale_ids: Vec<WorkspaceId> = live
                    .streams
                    .keys()
                    .filter(|id| !retained.contains(id.as_str()))
                    .cloned()
                    .collect();
                for id in stale_ids {
                    if let Some(entry) = live.streams.remove(&id) {
                        entry.cancel_tx.cancel();
                    }
                }
                live.catalog_synced = true;
            }
        }
        CatalogRefreshOutcome::Synced
    }

    pub(crate) async fn prepare_request(
        &self,
        service: &str,
        token: &str,
    ) -> Result<(WorkspaceReplicaStore, ReplicaCredential, ScopeGuard), ReplicaError> {
        let store = self.ensure_store().await?;
        let credential = self.resolve_credential(service, token).await?;
        if self.inner.shutdown.is_cancelled() {
            return Err(ReplicaError::sign_in_required());
        }
        if !self.link_matches(&credential.scope).await {
            return Err(ReplicaError::account_mismatch());
        }
        if store
            .receipt_revoked(&credential.scope)
            .await
            .unwrap_or(true)
        {
            return Err(ReplicaError::sign_in_required());
        }
        // Every await after admission can be cancelled, including the pending outbox lookup.
        let guard = ScopeGuard {
            manager: self.clone(),
            key: self.begin_scope_request(&credential),
        };
        self.ensure_outbox(&store, &credential).await;
        Ok((store, credential, guard))
    }

    /// Reads the list of Workspaces once for a session, and says whether the Service gave it for this
    /// request (`CacheInfo::current`).
    pub(crate) async fn ensure_catalog_fresh(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
        scope_key: &WorkspaceScopeKey,
    ) -> Result<bool, ReplicaError> {
        let mut current = false;
        let already_synced = {
            let guard = self.inner.state.lock_unpoisoned();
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
                    current = true;
                    if self.ensure_live(store, credential).await {
                        let mut guard = self.inner.state.lock_unpoisoned();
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
        if self.inner.shutdown.is_cancelled()
            || store
                .receipt_revoked(&credential.scope)
                .await
                .unwrap_or(true)
        {
            return Err(ReplicaError::sign_in_required());
        }
        Ok(current)
    }

    /// Brings the replica up to date, and says whether the Service confirmed it for this request
    /// (`CacheInfo::current`). Without an answer the replica is read as it is.
    pub(crate) async fn ensure_workspace_fresh(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
        scope_key: &WorkspaceScopeKey,
        workspace_id: &WorkspaceId,
        ask: AskService,
    ) -> Result<bool, ReplicaError> {
        let mut current = ask == AskService::UnlessLive && {
            let guard = self.inner.state.lock_unpoisoned();
            guard
                .scopes
                .get(scope_key)
                .and_then(|s| s.live.as_ref())
                .and_then(|l| l.streams.get(workspace_id))
                .is_some_and(|stream| stream.progress.is_caught_up())
        };
        if !current {
            let gen_before = self.generation_of(scope_key);
            let mut pulled = pull_workspace_replica(
                store,
                credential,
                workspace_id,
                self.inner.service_deadline,
                self.inner.shutdown.clone(),
            )
            .await;
            if self.inner.shutdown.is_cancelled() || gen_before != self.generation_of(scope_key) {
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
                            self.inner.shutdown.clone(),
                        )
                        .await;
                    }
                    CatalogRefreshOutcome::Offline => {}
                }
            }
            match pulled {
                PullOutcome::Unauthorized => {
                    self.forget_scope(store, &credential.scope).await;
                    return Err(ReplicaError::sign_in_required());
                }
                PullOutcome::Revoked => {
                    let _ = store
                        .remove_workspace(&credential.scope, workspace_id)
                        .await;
                    return Err(ReplicaError::unavailable_workspace());
                }
                PullOutcome::ContractMismatch(mismatch) => {
                    self.set_contract_mismatch(&credential.scope.service, Some(mismatch));
                    return Err(mismatch.into());
                }
                PullOutcome::Synced { .. } => {
                    current = true;
                    self.set_contract_mismatch(&credential.scope.service, None);
                    self.ensure_workspace_stream(store, credential, workspace_id)
                        .await;
                }
                PullOutcome::InvalidRow => return Err(ReplicaError::unreadable_sync_data()),
                // The stream has no limit for the whole Workspace, only for each step. A Workspace that is too
                // large for one answer within the deadline arrives this way.
                PullOutcome::Offline => {
                    self.ensure_workspace_stream(store, credential, workspace_id)
                        .await;
                }
                PullOutcome::Unavailable => {}
            }
        }
        if self.inner.shutdown.is_cancelled()
            || store
                .receipt_revoked(&credential.scope)
                .await
                .unwrap_or(true)
        {
            return Err(ReplicaError::sign_in_required());
        }
        Ok(current)
    }

    /// Waits for the collections that a first view does without. A Task shown without its comments
    /// would look like one that nobody has commented on.
    pub(crate) async fn wait_for_whole_replica(
        &self,
        store: &WorkspaceReplicaStore,
        credential: &ReplicaCredential,
        scope_key: &WorkspaceScopeKey,
        workspace_id: &WorkspaceId,
    ) -> Result<(), ReplicaError> {
        const CHECK_INTERVAL: Duration = Duration::from_millis(20);
        let deadline = tokio::time::Instant::now() + self.inner.service_deadline;
        loop {
            let checkpoint = store
                .checkpoint(&credential.scope, workspace_id)
                .await
                .map_err(|err| ReplicaError::failed(err.to_string()))?;
            if checkpoint.is_some() {
                return Ok(());
            }
            let streaming = self
                .inner
                .state
                .lock_unpoisoned()
                .scopes
                .get(scope_key)
                .and_then(|scope| scope.live.as_ref())
                .is_some_and(|live| live.streams.contains_key(workspace_id));
            if !streaming || tokio::time::Instant::now() >= deadline {
                return Err(ReplicaError::sync_pending());
            }
            tokio::time::sleep(CHECK_INTERVAL).await;
        }
    }

    // ---- RPC Handlers ----
}
