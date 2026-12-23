//! HTTP pull (`pull_workspace_replica`) and hibernating WebSocket live sync (`sync_workspace_replica`)
//! built directly on `sigo_service_client::workspaces` with chunked staging for low peak memory.

#[cfg(test)]
mod tests;

use std::time::Duration;

use sigo_service_client::workspaces::{
    SnapshotItemError, StreamedPullHeader, WORKSPACE_SYNC_CONTRACT_VERSION, WorkspaceChangeOp,
    WorkspaceChangeRecord, WorkspaceSyncEvent,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::secret::SecretString;
use tokio::sync::watch;

use crate::error::SyncContractMismatch;
use crate::model::SyncResult;
use crate::mutations::{
    ReplicaChange, ReplicaEntity, ReplicaValidationError, WorkspaceSyncMetadata,
    parse_replica_entity,
};
use crate::store::WorkspaceReplicaStore;
use crate::types::{WorkspaceReplicaScope, is_replica_collection, is_valid_workspace_key};

const SNAPSHOT_CHUNK_BATCH: usize = 250;
const INITIAL_CAUGHT_UP_DEADLINE: Duration = Duration::from_secs(10);
const INITIAL_RETRY_MS: u64 = 250;
const MAX_RETRY_MS: u64 = 15_000;

#[derive(Debug, Clone)]
pub(crate) struct ReplicaCredential {
    pub scope: WorkspaceReplicaScope,
    pub bearer: SecretString,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PullOutcome {
    Synced {
        mode: &'static str,
        seq: i64,
    },
    Revoked,
    Unauthorized,
    Unavailable,
    Offline,
    /// The Service sent a row this build cannot read. The replica keeps its last valid rows.
    InvalidRow,
    ContractMismatch(SyncContractMismatch),
}

/// Logs a row that failed validation. Rows are never skipped or completed with defaults, because a
/// contract mismatch would then look like missing or wrong data (ADR-0090).
fn log_invalid_row(
    workspace_id: &str,
    collection: &str,
    entity_id: Option<&str>,
    error: &ReplicaValidationError,
) {
    tracing::error!(
        workspace_id,
        collection,
        entity_id,
        contract_version = WORKSPACE_SYNC_CONTRACT_VERSION,
        %error,
        "unreadable Workspace sync row"
    );
}

/// Parses one snapshot item, logging it when it does not match the contract.
fn parse_snapshot_item(
    workspace_id: &str,
    collection: &str,
    item: serde_json::Value,
) -> Result<Option<ReplicaEntity>, ReplicaValidationError> {
    let entity_id = item
        .get("id")
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned);
    parse_replica_entity(collection, item)
        .inspect_err(|error| log_invalid_row(workspace_id, collection, entity_id.as_deref(), error))
}

/// Projects one change into the replica, logging it when it does not match the contract.
fn project_change(
    workspace_id: &str,
    change: WorkspaceChangeRecord,
) -> Result<Option<ReplicaChange>, ReplicaValidationError> {
    let (collection, entity_id) = (change.collection.clone(), change.entity_id.clone());
    read_change(change)
        .inspect_err(|error| log_invalid_row(workspace_id, &collection, Some(&entity_id), error))
}

fn read_change(
    change: WorkspaceChangeRecord,
) -> Result<Option<ReplicaChange>, ReplicaValidationError> {
    if !is_replica_collection(&change.collection) {
        return Ok(None);
    }
    match change.op {
        WorkspaceChangeOp::Delete => Ok(Some(ReplicaChange::Delete {
            collection: change.collection,
            id: change.entity_id,
        })),
        WorkspaceChangeOp::Upsert => {
            let Some(entity) = parse_replica_entity(&change.collection, change.payload)? else {
                return Ok(None);
            };
            if entity.id != change.entity_id {
                return Err(ReplicaValidationError::Rule(
                    "Invalid Workspace change entity ID.",
                ));
            }
            Ok(Some(ReplicaChange::Upsert(entity)))
        }
    }
}

/// Pulls delta or snapshot for one Workspace over HTTP oRPC (`POST /v1/workspaces/:id/sync/rpc/pull`).
pub(crate) async fn pull_workspace_replica(
    store: &WorkspaceReplicaStore,
    credential: &ReplicaCredential,
    workspace_id: &str,
    deadline: Duration,
    mut cancel: watch::Receiver<bool>,
) -> PullOutcome {
    let Ok(origin) = ServiceOrigin::parse(&credential.scope.service) else {
        return PullOutcome::Offline;
    };
    let Ok(client) = ServiceClient::with_timeout(origin, deadline) else {
        return PullOutcome::Offline;
    };

    let mut require_snapshot = false;
    for _attempt in 0..2 {
        if *cancel.borrow() {
            return PullOutcome::Offline;
        }
        let since_seq = if require_snapshot {
            0
        } else {
            store
                .checkpoint(&credential.scope, workspace_id)
                .ok()
                .flatten()
                .unwrap_or(0)
        };

        let mut staging_started = false;
        let mut staging_unavailable = false;
        let mut invalid_row = false;
        let mut chunk: Vec<ReplicaEntity> = Vec::with_capacity(SNAPSHOT_CHUNK_BATCH);

        let pulled = tokio::select! {
            res = client.pull_workspace_streaming(
                credential.bearer.expose_secret(),
                workspace_id,
                since_seq,
                |collection, item| {
                    if !is_replica_collection(collection) {
                        return Ok(());
                    }
                    if !staging_started {
                        match store.begin_snapshot_staging(&credential.scope, workspace_id) {
                            Ok(SyncResult::Ok) => staging_started = true,
                            Ok(SyncResult::Unavailable) => {
                                staging_unavailable = true;
                                return Err("workspace unavailable".into());
                            }
                            _ => return Err("staging failed".into()),
                        }
                    }
                    let parsed = parse_snapshot_item(workspace_id, collection, item).map_err(|err| {
                        invalid_row = true;
                        SnapshotItemError::from(err.to_string())
                    })?;
                    if let Some(entity) = parsed {
                        chunk.push(entity);
                        if chunk.len() >= SNAPSHOT_CHUNK_BATCH {
                            let batch = std::mem::replace(
                                &mut chunk,
                                Vec::with_capacity(SNAPSHOT_CHUNK_BATCH),
                            );
                            match store.stage_snapshot_chunk(&credential.scope, workspace_id, batch) {
                                Ok(SyncResult::Ok) => {}
                                Ok(SyncResult::Unavailable) => {
                                    staging_unavailable = true;
                                    return Err("workspace unavailable".into());
                                }
                                _ => return Err("stage chunk failed".into()),
                            }
                        }
                    }
                    Ok(())
                },
            ) => res,
            _ = cancel.wait_for(|&v| v) => {
                if staging_started {
                    let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
                }
                return PullOutcome::Offline;
            }
        };

        let pulled = match pulled {
            Ok(p) => p,
            Err(ServiceError::Unauthorized) => {
                if staging_started {
                    let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
                }
                return PullOutcome::Unauthorized;
            }
            Err(ServiceError::NotFound | ServiceError::Forbidden { .. }) => {
                if staging_started {
                    let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
                }
                return PullOutcome::Revoked;
            }
            Err(ServiceError::SyncContractMismatch { required_version }) => {
                return PullOutcome::ContractMismatch(SyncContractMismatch { required_version });
            }
            Err(_) => {
                if staging_started {
                    let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
                }
                if invalid_row {
                    return PullOutcome::InvalidRow;
                }
                if staging_unavailable {
                    return PullOutcome::Unavailable;
                }
                return PullOutcome::Offline;
            }
        };

        if *cancel.borrow() {
            if staging_started {
                let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
            }
            return PullOutcome::Offline;
        }

        match pulled {
            StreamedPullHeader::Snapshot {
                seq,
                workspace_key,
                role,
            } => {
                if !is_valid_workspace_key(&workspace_key) {
                    if staging_started {
                        let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
                    }
                    return PullOutcome::Offline;
                }
                let metadata = WorkspaceSyncMetadata {
                    key: workspace_key,
                    role,
                };
                if !staging_started {
                    match store.begin_snapshot_staging(&credential.scope, workspace_id) {
                        Ok(SyncResult::Ok) => {}
                        Ok(SyncResult::Unavailable) => return PullOutcome::Unavailable,
                        _ => return PullOutcome::Offline,
                    }
                }
                if !chunk.is_empty() {
                    match store.stage_snapshot_chunk(&credential.scope, workspace_id, chunk) {
                        Ok(SyncResult::Ok) => {}
                        Ok(SyncResult::Unavailable) => {
                            let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
                            return PullOutcome::Unavailable;
                        }
                        _ => {
                            let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
                            return PullOutcome::Offline;
                        }
                    }
                }
                return match store.commit_staged_snapshot(
                    &credential.scope,
                    workspace_id,
                    seq,
                    metadata,
                ) {
                    Ok(SyncResult::Ok) => PullOutcome::Synced {
                        mode: "snapshot",
                        seq,
                    },
                    Ok(SyncResult::Unavailable) => PullOutcome::Unavailable,
                    _ => PullOutcome::Offline,
                };
            }
            StreamedPullHeader::Delta {
                seq,
                workspace_key,
                role,
                changes,
            } => {
                if !is_valid_workspace_key(&workspace_key) {
                    return PullOutcome::Offline;
                }
                let metadata = WorkspaceSyncMetadata {
                    key: workspace_key,
                    role,
                };
                let mut gap = false;
                for change in changes {
                    let change_seq = change.seq;
                    let Ok(projected) = project_change(workspace_id, change) else {
                        return PullOutcome::InvalidRow;
                    };
                    match store.apply_delta(&credential.scope, workspace_id, change_seq, projected)
                    {
                        Ok(SyncResult::Ok) => {}
                        Ok(SyncResult::Unavailable) => return PullOutcome::Unavailable,
                        Ok(SyncResult::Gap) => {
                            gap = true;
                            break;
                        }
                        Err(_) => return PullOutcome::Offline,
                    }
                }
                if !gap {
                    match store.confirm_sync(&credential.scope, workspace_id, metadata, Some(seq)) {
                        Ok(SyncResult::Ok) => {
                            return PullOutcome::Synced { mode: "delta", seq };
                        }
                        Ok(SyncResult::Unavailable) => return PullOutcome::Unavailable,
                        Ok(SyncResult::Gap) => gap = true,
                        Err(_) => return PullOutcome::Offline,
                    }
                }
                if gap && !require_snapshot {
                    require_snapshot = true;
                    continue;
                }
                return PullOutcome::Offline;
            }
        }
    }
    PullOutcome::Offline
}

#[derive(Debug)]
struct ActiveSnapshot {
    seq: i64,
    key: String,
    expected: i64,
    loaded: i64,
    ended: bool,
}

#[derive(Debug)]
enum StreamOutcome {
    Closed,
    /// Reconnecting would only receive the same unreadable row again.
    InvalidRow,
    ContractMismatch(SyncContractMismatch),
    Gap,
    Revoked,
}

/// Runs a persistent live WebSocket sync loop for one Workspace until cancelled, revoked, or refused
/// for its contract version (the only `Err`; retrying cannot succeed before an update), streaming snapshot chunks directly into SQLite staging.
pub(crate) async fn sync_workspace_replica<F1, F2, F3>(
    store: WorkspaceReplicaStore,
    credential: ReplicaCredential,
    workspace_id: String,
    mut cancel: watch::Receiver<bool>,
    on_roster_changed: F1,
    on_caught_up: F2,
    on_revoked: F3,
) -> Result<(), SyncContractMismatch>
where
    F1: Fn() + Send + Sync,
    F2: Fn() + Send + Sync,
    F3: Fn() + Send + Sync,
{
    let Ok(origin) = ServiceOrigin::parse(&credential.scope.service) else {
        return Ok(());
    };
    let Ok(client) = ServiceClient::new(origin) else {
        return Ok(());
    };

    let mut retry_ms = INITIAL_RETRY_MS;
    let mut require_snapshot = false;

    while !*cancel.borrow() {
        let since_seq = if require_snapshot {
            0
        } else {
            store
                .checkpoint(&credential.scope, &workspace_id)
                .ok()
                .flatten()
                .unwrap_or(0)
        };

        let outcome = stream_once(
            &client,
            &store,
            &credential,
            &workspace_id,
            since_seq,
            &mut cancel,
            &on_roster_changed,
            || {
                require_snapshot = false;
                retry_ms = INITIAL_RETRY_MS;
                on_caught_up();
            },
        )
        .await;

        if *cancel.borrow() {
            return Ok(());
        }

        match outcome {
            StreamOutcome::Revoked => {
                on_revoked();
                return Ok(());
            }
            StreamOutcome::Gap => {
                require_snapshot = true;
            }
            StreamOutcome::InvalidRow => return Ok(()),
            StreamOutcome::ContractMismatch(mismatch) => return Err(mismatch),
            StreamOutcome::Closed => {}
        }

        tokio::select! {
            () = tokio::time::sleep(Duration::from_millis(retry_ms)) => {}
            _ = cancel.wait_for(|&v| v) => return Ok(()),
        }
        retry_ms = (retry_ms * 2).min(MAX_RETRY_MS);
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn stream_once<F1, F2>(
    client: &ServiceClient,
    store: &WorkspaceReplicaStore,
    credential: &ReplicaCredential,
    workspace_id: &str,
    since_seq: i64,
    cancel: &mut watch::Receiver<bool>,
    on_roster_changed: &F1,
    mut on_caught_up: F2,
) -> StreamOutcome
where
    F1: Fn(),
    F2: FnMut(),
{
    let deadline = tokio::time::Instant::now() + INITIAL_CAUGHT_UP_DEADLINE;
    let connect_fut =
        client.connect_workspace_sync(credential.bearer.expose_secret(), workspace_id, since_seq);
    let mut stream = tokio::select! {
        res = tokio::time::timeout_at(deadline, connect_fut) => match res {
            Ok(Ok(stream)) => stream,
            Ok(Err(ServiceError::Forbidden { .. } | ServiceError::NotFound)) => {
                return StreamOutcome::Revoked;
            }
            Ok(Err(ServiceError::SyncContractMismatch { required_version })) => {
                return StreamOutcome::ContractMismatch(SyncContractMismatch { required_version });
            }
            _ => return StreamOutcome::Closed,
        },
        _ = cancel.wait_for(|&v| v) => return StreamOutcome::Closed,
    };

    let mut caught_up_once = false;
    let mut snapshot: Option<ActiveSnapshot> = None;
    let outcome = loop {
        let next_res = if caught_up_once {
            tokio::select! {
                res = stream.next_event() => res,
                _ = cancel.wait_for(|&v| v) => break StreamOutcome::Closed,
            }
        } else {
            tokio::select! {
                res = tokio::time::timeout_at(deadline, stream.next_event()) => match res {
                    Ok(inner) => inner,
                    Err(_) => break StreamOutcome::Closed,
                },
                _ = cancel.wait_for(|&v| v) => break StreamOutcome::Closed,
            }
        };

        let event = match next_res {
            Ok(Some(ev)) => ev,
            Err(ServiceError::Forbidden { .. } | ServiceError::NotFound) => {
                break StreamOutcome::Revoked;
            }
            Err(ServiceError::SyncContractMismatch { required_version }) => {
                break StreamOutcome::ContractMismatch(SyncContractMismatch { required_version });
            }
            Ok(None) | Err(_) => break StreamOutcome::Closed,
        };

        match event {
            WorkspaceSyncEvent::Unknown => {}
            WorkspaceSyncEvent::SnapshotStart {
                seq,
                workspace_key,
                total_count,
            } => {
                if snapshot.is_some() || !is_valid_workspace_key(&workspace_key) {
                    break StreamOutcome::Closed;
                }
                match store.begin_snapshot_staging(&credential.scope, workspace_id) {
                    Ok(SyncResult::Ok) => {}
                    _ => break StreamOutcome::Closed,
                }
                snapshot = Some(ActiveSnapshot {
                    seq,
                    key: workspace_key,
                    expected: total_count,
                    loaded: 0,
                    ended: false,
                });
            }
            WorkspaceSyncEvent::SnapshotChunk {
                collection, items, ..
            } => {
                let Some(ref mut active) = snapshot else {
                    break StreamOutcome::Closed;
                };
                if active.ended {
                    break StreamOutcome::Closed;
                }
                active.loaded = active
                    .loaded
                    .saturating_add(i64::try_from(items.len()).unwrap_or(i64::MAX));
                if !is_replica_collection(&collection) {
                    continue;
                }
                let mut entities = Vec::with_capacity(items.len().min(SNAPSHOT_CHUNK_BATCH));
                let mut failed = None;
                for item in items {
                    match parse_snapshot_item(workspace_id, &collection, item) {
                        Ok(Some(entity)) => {
                            entities.push(entity);
                            if entities.len() >= SNAPSHOT_CHUNK_BATCH {
                                let batch = std::mem::replace(
                                    &mut entities,
                                    Vec::with_capacity(SNAPSHOT_CHUNK_BATCH),
                                );
                                if !matches!(
                                    store.stage_snapshot_chunk(
                                        &credential.scope,
                                        workspace_id,
                                        batch
                                    ),
                                    Ok(SyncResult::Ok)
                                ) {
                                    failed = Some(StreamOutcome::Closed);
                                    break;
                                }
                            }
                        }
                        Ok(None) => {}
                        Err(_) => {
                            failed = Some(StreamOutcome::InvalidRow);
                            break;
                        }
                    }
                }
                if let Some(outcome) = failed {
                    break outcome;
                }
                if !entities.is_empty()
                    && !matches!(
                        store.stage_snapshot_chunk(&credential.scope, workspace_id, entities),
                        Ok(SyncResult::Ok)
                    )
                {
                    break StreamOutcome::Closed;
                }
            }
            WorkspaceSyncEvent::SnapshotEnd { seq } => {
                let Some(ref mut active) = snapshot else {
                    break StreamOutcome::Closed;
                };
                if active.seq != seq || active.loaded != active.expected {
                    break StreamOutcome::Closed;
                }
                active.ended = true;
            }
            WorkspaceSyncEvent::Delta { change } => {
                if snapshot.is_some() {
                    break StreamOutcome::Closed;
                }
                let change_seq = change.seq;
                let Ok(projected) = project_change(workspace_id, change) else {
                    break StreamOutcome::InvalidRow;
                };
                match store.apply_delta(&credential.scope, workspace_id, change_seq, projected) {
                    Ok(SyncResult::Ok) => {}
                    Ok(SyncResult::Gap) => break StreamOutcome::Gap,
                    _ => break StreamOutcome::Closed,
                }
            }
            WorkspaceSyncEvent::CaughtUp {
                seq,
                workspace_key,
                role,
            } => {
                if !is_valid_workspace_key(&workspace_key) {
                    break StreamOutcome::Closed;
                }
                let metadata = WorkspaceSyncMetadata {
                    key: workspace_key.clone(),
                    role,
                };
                let applied = if let Some(active) = snapshot.take() {
                    if !active.ended || active.seq != seq || active.key != workspace_key {
                        break StreamOutcome::Closed;
                    }
                    store.commit_staged_snapshot(&credential.scope, workspace_id, seq, metadata)
                } else {
                    store.confirm_sync(&credential.scope, workspace_id, metadata, Some(seq))
                };
                match applied {
                    Ok(SyncResult::Ok) => {
                        caught_up_once = true;
                        on_roster_changed();
                        on_caught_up();
                    }
                    Ok(SyncResult::Gap) => break StreamOutcome::Gap,
                    _ => break StreamOutcome::Closed,
                }
            }
            WorkspaceSyncEvent::RosterUpdated {
                workspace_key,
                role,
            } => {
                if !is_valid_workspace_key(&workspace_key) {
                    break StreamOutcome::Closed;
                }
                let metadata = WorkspaceSyncMetadata {
                    key: workspace_key,
                    role,
                };
                match store.confirm_sync(&credential.scope, workspace_id, metadata, None) {
                    Ok(SyncResult::Ok) => on_roster_changed(),
                    Ok(SyncResult::Gap) => break StreamOutcome::Gap,
                    _ => break StreamOutcome::Closed,
                }
            }
        }
    };

    if snapshot.is_some() {
        let _ = store.abort_snapshot_staging(&credential.scope, workspace_id);
    }
    let _ = stream.close().await;
    outcome
}
