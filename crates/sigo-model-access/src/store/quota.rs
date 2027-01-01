//! Quota window and coalesced event persistence for Model Access.
use sigo_store::row_id;
use sigo_types::id::{BotId, EnvironmentId};

use std::collections::BTreeSet;

use rusqlite::{Connection, OptionalExtension, Row, params};
use sigo_store::StoreError;
use sigo_types::id::{RoutineId, TaskId};

use super::{ModelAccessStore, ModelStoreError, UpsertQuotaWindowInput};

pub(crate) struct QuotaWindowState {
    pub subscription_key: String,
    pub environment_id: EnvironmentId,
    pub status: String,
    pub exhausted_at: Option<i64>,
    pub resets_at: Option<i64>,
    pub probe_count: u32,
    pub reason: Option<String>,
    pub affected_bot_ids: Vec<BotId>,
    pub queued_count: u32,
    pub updated_at: i64,
}

impl QuotaWindowState {
    /// Whether the limit still holds. One whose time has come is over, also before the timer ends it.
    pub(crate) fn is_exhausted(&self, now_ms: i64) -> bool {
        self.status == "exhausted" && self.resets_at.is_none_or(|at| at > now_ms)
    }

    /// When the provider said that the limit ends. `None` while Sigo only guesses when to look again.
    pub(crate) fn known_reset(&self) -> Option<i64> {
        self.resets_at.filter(|_| self.probe_count == 0)
    }
}

pub(crate) struct CoalescedQuotaEvent {
    pub id: String,
    pub subscription_key: String,
    pub target_key: String,
    pub bot_id: BotId,
    pub task_id: Option<TaskId>,
    pub routine_id: Option<RoutineId>,
    pub source: String,
    pub entity_key: String,
    pub latest_payload_json: String,
    pub event_count: u32,
    pub first_seen_at: i64,
    pub last_seen_at: i64,
}

impl ModelAccessStore {
    pub(crate) async fn list_quota_windows(
        &self,
    ) -> Result<Vec<QuotaWindowState>, ModelStoreError> {
        Ok(self.sqlite.read_async(Self::quota_windows).await?)
    }

    pub(crate) fn quota_windows(conn: &Connection) -> Result<Vec<QuotaWindowState>, StoreError> {
        let mut stmt = conn.prepare(
            "SELECT subscription_key, environment_id, status, exhausted_at, resets_at,
                        probe_count, reason, affected_bot_ids_json, updated_at
                 FROM model_quota_windows
                 ORDER BY updated_at DESC, subscription_key ASC",
        )?;
        let rows: Vec<RawQuotaWindowRow> = stmt
            .query_map([], map_raw_quota_window_row)?
            .collect::<Result<Vec<_>, _>>()?;
        let mut out = Vec::with_capacity(rows.len());
        for raw in rows {
            out.push(raw_to_quota_window(raw, conn));
        }
        Ok(out)
    }

    pub(crate) async fn get_quota_window(
        &self,
        subscription_key: &str,
    ) -> Result<Option<QuotaWindowState>, ModelStoreError> {
        let key = subscription_key.to_owned();
        Ok(self
            .sqlite
            .read_async(move |conn| query_quota_window_by_key(conn, &key))
            .await?)
    }

    pub(crate) async fn upsert_quota_window(
        &self,
        input: UpsertQuotaWindowInput,
    ) -> Result<QuotaWindowState, ModelStoreError> {
        let env_id = self.environment_id.clone();
        let deduped: Vec<BotId> = input
            .affected_bot_ids
            .into_iter()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let affected_json = serde_json::to_string(&deduped)
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

        Ok(self
            .sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO model_quota_windows (
                    subscription_key, environment_id, status, exhausted_at, resets_at,
                    probe_count, reason, affected_bot_ids_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(subscription_key) DO UPDATE SET
                    status = excluded.status,
                    exhausted_at = excluded.exhausted_at,
                    resets_at = excluded.resets_at,
                    probe_count = excluded.probe_count,
                    reason = excluded.reason,
                    affected_bot_ids_json = excluded.affected_bot_ids_json,
                    updated_at = excluded.updated_at",
                    params![
                        input.subscription_key,
                        env_id.as_str(),
                        input.status,
                        input.exhausted_at,
                        input.resets_at,
                        input.probe_count,
                        input.reason,
                        affected_json,
                        input.now_ms,
                    ],
                )?;
                query_quota_window_by_key(conn, &input.subscription_key)?.ok_or_else(|| {
                    StoreError::Io(std::io::Error::other("quota window reload failed"))
                })
            })
            .await?)
    }

    pub(crate) async fn list_queued_events(
        &self,
    ) -> Result<Vec<CoalescedQuotaEvent>, ModelStoreError> {
        Ok(self
            .sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, subscription_key, target_key, bot_id, task_id, routine_id,
                        source, entity_key, latest_payload_json, event_count,
                        first_seen_at, last_seen_at
                 FROM model_quota_queue
                 ORDER BY first_seen_at ASC",
                )?;
                let rows = stmt.query_map([], map_quota_queue_row)?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .await?)
    }

    /// Atomically drains queued events for `subscription_key` and resets the window to `ok`.
    pub(crate) async fn clear_quota_window(
        &self,
        subscription_key: &str,
        now_ms: i64,
    ) -> Result<(QuotaWindowState, u32), ModelStoreError> {
        let key = subscription_key.to_owned();
        let env_id = self.environment_id.clone();
        Ok(self
            .sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let mut stmt = tx.prepare(
                    "SELECT DISTINCT target_key FROM model_quota_queue WHERE subscription_key = ?1",
                )?;
                let batch_count = stmt
                    .query_map(params![key], |r| r.get::<_, String>(0))?
                    .count();
                let batch_count = u32::try_from(batch_count).unwrap_or(u32::MAX);
                drop(stmt);

                tx.execute(
                    "DELETE FROM model_quota_queue WHERE subscription_key = ?1",
                    params![key],
                )?;
                tx.execute(
                    "INSERT INTO model_quota_windows (
                    subscription_key, environment_id, status, exhausted_at, resets_at,
                    probe_count, reason, affected_bot_ids_json, updated_at
                 ) VALUES (?1, ?2, 'ok', NULL, NULL, 0, NULL, '[]', ?3)
                 ON CONFLICT(subscription_key) DO UPDATE SET
                    status = 'ok',
                    exhausted_at = NULL,
                    resets_at = NULL,
                    probe_count = 0,
                    reason = NULL,
                    affected_bot_ids_json = '[]',
                    updated_at = excluded.updated_at",
                    params![key, env_id.as_str(), now_ms],
                )?;
                let window = query_quota_window_by_key(&tx, &key)?.ok_or_else(|| {
                    StoreError::Io(std::io::Error::other("quota window reload failed"))
                })?;
                tx.commit()?;
                Ok((window, batch_count))
            })
            .await?)
    }

    /// Ends the windows whose time has come. Returns how many there were. A window whose time was a
    /// guess keeps its count of guesses: the next turn is the probe, and when it meets the limit again
    /// the next guess is longer.
    pub(crate) async fn flush_due_quota_windows(
        &self,
        now_ms: i64,
    ) -> Result<usize, ModelStoreError> {
        Ok(self
            .sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                tx.execute(
                    "DELETE FROM model_quota_queue WHERE subscription_key IN (
                         SELECT subscription_key FROM model_quota_windows
                         WHERE status = 'exhausted' AND resets_at <= ?1)",
                    params![now_ms],
                )?;
                let ended = tx.execute(
                    "UPDATE model_quota_windows
                     SET status = 'ok', exhausted_at = NULL, resets_at = NULL, reason = NULL,
                         affected_bot_ids_json = '[]', updated_at = ?1
                     WHERE status = 'exhausted' AND resets_at <= ?1",
                    params![now_ms],
                )?;
                tx.commit()?;
                Ok(ended)
            })
            .await?)
    }

    /// Computes earliest `resets_at` among exhausted windows, or `None` when none are exhausted.
    pub(crate) async fn earliest_quota_wake_at(&self) -> Result<Option<i64>, ModelStoreError> {
        Ok(self
            .sqlite
            .read_async(move |conn| {
                let min: Option<Option<i64>> = conn
                    .query_row(
                        "SELECT MIN(resets_at) FROM model_quota_windows
                     WHERE status = 'exhausted' AND resets_at IS NOT NULL",
                        [],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok(min.flatten())
            })
            .await?)
    }
}

struct RawQuotaWindowRow {
    subscription_key: String,
    environment_id: EnvironmentId,
    status: String,
    exhausted_at: Option<i64>,
    resets_at: Option<i64>,
    probe_count: u32,
    reason: Option<String>,
    affected_bot_ids_json: String,
    updated_at: i64,
}

fn map_raw_quota_window_row(row: &Row<'_>) -> rusqlite::Result<RawQuotaWindowRow> {
    Ok(RawQuotaWindowRow {
        subscription_key: row.get(0)?,
        environment_id: row_id(row, 1)?,
        status: row.get(2)?,
        exhausted_at: row.get(3)?,
        resets_at: row.get(4)?,
        probe_count: row.get(5)?,
        reason: row.get(6)?,
        affected_bot_ids_json: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn raw_to_quota_window(raw: RawQuotaWindowRow, conn: &Connection) -> QuotaWindowState {
    let queued_count: u32 = conn
        .query_row(
            "SELECT COALESCE(SUM(event_count), 0) FROM model_quota_queue WHERE subscription_key = ?1",
            params![raw.subscription_key],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let affected_bot_ids =
        serde_json::from_str::<Vec<BotId>>(&raw.affected_bot_ids_json).unwrap_or_default();
    QuotaWindowState {
        subscription_key: raw.subscription_key,
        environment_id: raw.environment_id,
        status: raw.status,
        exhausted_at: raw.exhausted_at,
        resets_at: raw.resets_at,
        probe_count: raw.probe_count,
        reason: raw.reason,
        affected_bot_ids,
        queued_count,
        updated_at: raw.updated_at,
    }
}

fn query_quota_window_by_key(
    conn: &Connection,
    subscription_key: &str,
) -> Result<Option<QuotaWindowState>, StoreError> {
    let raw = conn
        .query_row(
            "SELECT subscription_key, environment_id, status, exhausted_at, resets_at,
                    probe_count, reason, affected_bot_ids_json, updated_at
             FROM model_quota_windows WHERE subscription_key = ?1",
            params![subscription_key],
            map_raw_quota_window_row,
        )
        .optional()?;
    match raw {
        Some(r) => Ok(Some(raw_to_quota_window(r, conn))),
        None => Ok(None),
    }
}

fn map_quota_queue_row(row: &Row<'_>) -> rusqlite::Result<CoalescedQuotaEvent> {
    let task_id = sigo_store::row_optional_id::<TaskId>(row, 4)?;
    let routine_id = sigo_store::row_optional_id::<RoutineId>(row, 5)?;
    Ok(CoalescedQuotaEvent {
        id: row.get(0)?,
        subscription_key: row.get(1)?,
        target_key: row.get(2)?,
        bot_id: row_id(row, 3)?,
        task_id,
        routine_id,
        source: row.get(6)?,
        entity_key: row.get(7)?,
        latest_payload_json: row.get(8)?,
        event_count: row.get(9)?,
        first_seen_at: row.get(10)?,
        last_seen_at: row.get(11)?,
    })
}
