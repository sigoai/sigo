use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use sigo_service_client::WORKSPACE_SYNC_CONTRACT_VERSION;
use sigo_store::StoreError;
use sigo_types::error::codes;

/// Shown for a change that was still queued when Sigo was updated to another contract version.
const OUTDATED_CHANGE_MESSAGE: &str = "\"This change was made with an older version of Sigo and was not synced. Check the current data and make it again if you still need it.\"";

/// Discards synced data written under another contract version, so the next pull takes a snapshot
/// (ADR-0090). The replica is a copy of Service state; only queued changes exist nowhere else. They
/// are kept as rejected entries with their content, and never replayed in a shape the Service may
/// read differently. The Workspace catalog comes from the REST API and stays.
pub(super) fn rebuild_for_contract(conn: &mut Connection, now_ms: i64) -> Result<(), StoreError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let stored: Option<u32> = tx
        .query_row(
            "SELECT version FROM replica_contract WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if stored == Some(WORKSPACE_SYNC_CONTRACT_VERSION) {
        return Ok(());
    }
    tx.execute_batch(
        "UPDATE replica_outbox AS item SET archived = 1, error_code = 'unconfirmed'
         WHERE error_code = 'unconfirmed' OR ack_seq > coalesce((
           SELECT seq FROM replica_sync WHERE scope_id = item.scope_id
             AND workspace_id = item.workspace_id AND needs_content_snapshot = 0), -1);
         DELETE FROM replica_snapshot_staging;
         DELETE FROM replica_entities;
         DELETE FROM replica_sync;
         DELETE FROM replica_outbox WHERE ack_seq IS NOT NULL AND archived = 0;",
    )?;
    let rejected = tx.execute(
        "UPDATE replica_outbox
         SET error_code = CASE WHEN first_attempt_at IS NULL THEN ?1 ELSE 'unconfirmed' END,
             result = CASE WHEN first_attempt_at IS NULL THEN ?2 END, finished_at = ?3, archived = 1
         WHERE finished_at IS NULL AND contract_version <> ?4",
        params![
            codes::SYNC_CONTRACT_MISMATCH,
            OUTDATED_CHANGE_MESSAGE,
            now_ms,
            WORKSPACE_SYNC_CONTRACT_VERSION
        ],
    )?;
    tx.execute(
        "INSERT INTO replica_contract (id, version) VALUES (1, ?1)
         ON CONFLICT (id) DO UPDATE SET version = excluded.version",
        params![WORKSPACE_SYNC_CONTRACT_VERSION],
    )?;
    tx.commit()?;
    if rejected > 0 {
        tracing::warn!(
            rejected,
            contract_version = WORKSPACE_SYNC_CONTRACT_VERSION,
            "kept queued Workspace changes from an older Sigo version without sending them"
        );
    }
    Ok(())
}
