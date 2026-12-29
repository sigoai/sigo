//! An encrypted Bot transfer keeps delivery IDs for deduplication. Only pending
//! calls and the last replayable call need to carry their payload.
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, RoutineId, WebhookDeliveryId, WebhookRouteId};

use crate::BotRoutinesMigrationBundle;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedDelivery {
    delivery_id: WebhookDeliveryId,
    routine_id: RoutineId,
    route_id: WebhookRouteId,
    dedup_key: String,
    status: String,
    received_at: i64,
    processed_at: Option<i64>,
    coalesced_count: u32,
    payload_summary: Option<String>,
    entity_key: Option<String>,
    created_at: i64,
    webhook_verified: bool,
}

impl MovedDelivery {
    pub fn read_all(conn: &Connection, bot: &BotId) -> Result<Vec<Self>, StoreError> {
        let mut stmt = conn.prepare(
            "WITH accepted AS (
                 SELECT *, rowid AS position, row_number() OVER (
                     PARTITION BY routine_id
                     ORDER BY payload_summary IS NOT NULL DESC, received_at DESC, rowid DESC
                 ) AS newest
                 FROM routine_inbound_deliveries
                 WHERE bot_id = ?1 AND status IN ('queued', 'processed', 'coalesced')
             )
             SELECT delivery_id, routine_id, route_id, dedup_key, status, received_at, processed_at,
                    coalesced_count, CASE WHEN status = 'queued' OR newest = 1 THEN payload_summary END,
                    entity_key, created_at, webhook_verified
             FROM accepted ORDER BY position",
        )?;
        let rows = stmt.query_map([bot.as_str()], |row| {
            Ok(Self {
                delivery_id: row_id(row, 0)?,
                routine_id: row_id(row, 1)?,
                route_id: row_id(row, 2)?,
                dedup_key: row.get(3)?,
                status: row.get(4)?,
                received_at: row.get(5)?,
                processed_at: row.get(6)?,
                coalesced_count: row.get(7)?,
                payload_summary: row.get(8)?,
                entity_key: row.get(9)?,
                created_at: row.get(10)?,
                webhook_verified: row.get(11)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn belongs_to(&self, bundle: &BotRoutinesMigrationBundle) -> bool {
        matches!(self.status.as_str(), "queued" | "processed" | "coalesced")
            && (self.status != "queued" || self.payload_summary.is_some())
            && bundle
                .routines
                .iter()
                .any(|entry| entry.id == self.routine_id)
    }

    pub fn restore(&self, tx: &Transaction<'_>, bot: &BotId) -> Result<(), StoreError> {
        tx.execute(
            "INSERT INTO routine_inbound_deliveries (
                delivery_id, routine_id, route_id, bot_id, dedup_key, status, received_at, processed_at,
                coalesced_count, payload_summary, entity_key, created_at, webhook_verified
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                self.delivery_id.as_str(),
                self.routine_id.as_str(),
                self.route_id.as_str(),
                bot.as_str(),
                self.dedup_key,
                self.status,
                self.received_at,
                self.processed_at,
                self.coalesced_count,
                self.payload_summary,
                self.entity_key,
                self.created_at,
                self.webhook_verified,
            ],
        )?;
        Ok(())
    }
}
