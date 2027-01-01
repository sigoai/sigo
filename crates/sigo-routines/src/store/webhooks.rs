use super::{
    ConditionStateSnapshot, InboundDeliveryRecord, InsertRoutineProposal, OptionalExtension,
    PushableRoutineReport, RoutineHit, RoutineProposalRecord, RoutineStore, RoutineTrigger,
    StoreError, WebhookEndpointRecord, create_uninitialized_condition_state, decrypt_webhook_row,
    encode_trigger_json, map_delivery_row, map_hit_row, map_raw_webhook_row, params,
    query_condition_state, query_routine_by_id, query_webhook_endpoint,
};
use sigo_types::id::{
    BotId, DecisionCardId, RoutineId, RoutineProposalId, WebhookDeliveryId, WebhookRouteId,
};
use sigo_types::patch::Patch;

pub(crate) struct PendingHit {
    pub id: sigo_types::id::RoutineHitId,
    pub routine_id: RoutineId,
    pub name: String,
    pub manual: bool,
    pub scheduled_for: i64,
    pub summary: String,
    pub condition_reading: Option<String>,
    pub turn: crate::RoutineTurn,
}

// Previously queued hits and manual replays can still contain unsigned metadata.
// Only a signed body may accompany the authority to create Tasks.
fn webhook_for_turn(payload: String, verified: bool) -> crate::WebhookCall {
    #[derive(serde::Deserialize)]
    struct SignedBody {
        body: String,
    }
    if verified && let Ok(signed) = serde_json::from_str::<SignedBody>(&payload) {
        return crate::WebhookCall {
            payload: serde_json::json!({"body": signed.body}).to_string(),
            verified: true,
        };
    }
    crate::WebhookCall {
        payload,
        verified: false,
    }
}

impl RoutineStore {
    pub(crate) async fn get_condition_state(
        &self,
        routine_id: &RoutineId,
    ) -> Result<ConditionStateSnapshot, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                Ok(query_condition_state(conn, &routine_id)?
                    .unwrap_or_else(create_uninitialized_condition_state))
            })
            .await
    }

    pub(crate) async fn save_condition_state(
        &self,
        routine_id: &RoutineId,
        state: ConditionStateSnapshot,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO routine_condition_states (
                    routine_id, state, baseline_value, last_value, last_fingerprint,
                    last_checked_at, triggered_at, rearmed_at, consecutive_errors,
                    last_error, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(routine_id) DO UPDATE SET
                    state = excluded.state,
                    baseline_value = excluded.baseline_value,
                    last_value = excluded.last_value,
                    last_fingerprint = excluded.last_fingerprint,
                    last_checked_at = excluded.last_checked_at,
                    triggered_at = excluded.triggered_at,
                    rearmed_at = excluded.rearmed_at,
                    consecutive_errors = excluded.consecutive_errors,
                    last_error = excluded.last_error,
                    updated_at = excluded.updated_at",
                    params![
                        routine_id.as_str(),
                        state.state,
                        state.baseline_value,
                        state.last_value,
                        state.last_fingerprint,
                        state.last_checked_at,
                        state.triggered_at,
                        state.rearmed_at,
                        state.consecutive_errors,
                        state.last_error,
                        now_ms,
                    ],
                )?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn set_next_run_at(
        &self,
        routine_id: &RoutineId,
        next_run_at: Option<i64>,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE routine_routines SET next_run_at = ?1, updated_at = ?2 WHERE id = ?3",
                    params![next_run_at, now_ms, routine_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn get_webhook_endpoint_by_routine_id(
        &self,
        routine_id: &RoutineId,
    ) -> Result<Option<WebhookEndpointRecord>, StoreError> {
        let routine_id = routine_id.to_owned();
        let vault = self.vault.clone();
        self.sqlite
            .read_async(move |conn| {
                query_webhook_endpoint(
                    conn,
                    &vault,
                    "SELECT route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
                        ingress_public_key, ingress_private_key_enc, hmac_secret_enc,
                        hmac_header, hmac_algorithm, relay_registered
                 FROM routine_webhook_endpoints WHERE routine_id = ?1",
                    routine_id.as_str(),
                )
            })
            .await
    }

    pub(crate) async fn get_webhook_endpoint_by_route_id(
        &self,
        route_id: &WebhookRouteId,
    ) -> Result<Option<WebhookEndpointRecord>, StoreError> {
        let route_id = route_id.to_owned();
        let vault = self.vault.clone();
        self.sqlite
            .read_async(move |conn| {
                query_webhook_endpoint(
                    conn,
                    &vault,
                    "SELECT route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
                        ingress_public_key, ingress_private_key_enc, hmac_secret_enc,
                        hmac_header, hmac_algorithm, relay_registered
                 FROM routine_webhook_endpoints WHERE route_id = ?1",
                    route_id.as_str(),
                )
            })
            .await
    }

    pub(crate) async fn list_unregistered_webhook_endpoints(
        &self,
    ) -> Result<Vec<WebhookEndpointRecord>, StoreError> {
        let vault = self.vault.clone();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
                        ingress_public_key, ingress_private_key_enc, hmac_secret_enc,
                        hmac_header, hmac_algorithm, relay_registered
                 FROM routine_webhook_endpoints
                 WHERE relay_registered = 0",
                )?;
                let rows = stmt.query_map([], map_raw_webhook_row)?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(decrypt_webhook_row(row?, &vault)?);
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn set_webhook_relay_registered(
        &self,
        route_id: &WebhookRouteId,
        registered: bool,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let route_id = route_id.to_owned();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "UPDATE routine_webhook_endpoints SET relay_registered = ?1, updated_at = ?2 WHERE route_id = ?3",
                params![i32::from(registered), now_ms, route_id.as_str()],
            )?;
            let routine_id: Option<RoutineId> = tx
                .query_row(
                    "SELECT routine_id FROM routine_webhook_endpoints WHERE route_id = ?1",
                    params![route_id.as_str()],
                    |r| sigo_store::row_id(r, 0),
                )
                .optional()?;
            if let Some(rid) = routine_id
                && let Some(mut routine) = query_routine_by_id(&tx, &rid)?
                && let RoutineTrigger::Webhook(wh) = &mut routine.trigger
            {
                wh.relay_registered = registered;
                let trigger_json = encode_trigger_json(&routine.trigger)?;
                tx.execute(
                    "UPDATE routine_routines SET trigger_json = ?1, updated_at = ?2 WHERE id = ?3",
                    params![trigger_json, now_ms, rid.as_str()],
                )?;
            }
            tx.commit()?;
            Ok(())
        }).await
    }

    pub(crate) async fn find_delivery_by_dedup_key(
        &self,
        routine_id: &RoutineId,
        dedup_key: &str,
    ) -> Result<Option<InboundDeliveryRecord>, StoreError> {
        let routine_id = routine_id.to_owned();
        let dedup_key = dedup_key.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let row = conn
                .query_row(
                    "SELECT delivery_id, routine_id, received_at, coalesced_count, payload_summary, webhook_verified
                     FROM routine_inbound_deliveries
                     WHERE routine_id = ?1 AND dedup_key = ?2
                     LIMIT 1",
                    params![routine_id.as_str(), dedup_key],
                    map_delivery_row,
                )
                .optional()?;
                Ok(row)
            })
            .await
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(crate) async fn record_delivery(
        &self,
        delivery_id: &WebhookDeliveryId,
        routine_id: &RoutineId,
        route_id: &WebhookRouteId,
        bot_id: &BotId,
        dedup_key: &str,
        status: &str,
        received_at: i64,
        processed_at: Option<i64>,
        payload_summary: Option<String>,
        entity_key: Option<String>,
        verified: bool,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let delivery_id = delivery_id.to_owned();
        let routine_id = routine_id.to_owned();
        let route_id = route_id.to_owned();
        let bot_id = bot_id.to_owned();
        let dedup_key = dedup_key.to_owned();
        let status = status.to_owned();
        self.sqlite.write_async(move |conn| {
            conn.execute(
                "INSERT OR IGNORE INTO routine_inbound_deliveries (
                    delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                    received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at, webhook_verified
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10, ?11, ?12)",
                params![
                    delivery_id.as_str(),
                    routine_id.as_str(),
                    route_id.as_str(),
                    bot_id.as_str(),
                    dedup_key,
                    status,
                    received_at,
                    processed_at,
                    payload_summary,
                    entity_key,
                    now_ms,
                    verified,
                ],
            )?;
            Ok(())
        }).await
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(crate) async fn coalesce_queued_delivery(
        &self,
        delivery_id: &WebhookDeliveryId,
        routine_id: &RoutineId,
        route_id: &WebhookRouteId,
        bot_id: &BotId,
        dedup_key: &str,
        entity_key: &str,
        received_at: i64,
        payload_summary: String,
        verified: bool,
        now_ms: i64,
    ) -> Result<u32, StoreError> {
        let delivery_id = delivery_id.to_owned();
        let routine_id = routine_id.to_owned();
        let route_id = route_id.to_owned();
        let bot_id = bot_id.to_owned();
        let dedup_key = dedup_key.to_owned();
        let entity_key = entity_key.to_owned();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let existing: Option<(String, u32)> = tx
                .query_row(
                    "SELECT delivery_id, coalesced_count
                     FROM routine_inbound_deliveries
                     WHERE routine_id = ?1 AND status = 'queued' AND entity_key = ?2
                     ORDER BY received_at DESC
                     LIMIT 1",
                    params![routine_id.as_str(),entity_key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((existing_id, count)) = existing {
                let next_count = count.saturating_add(1);
                tx.execute(
                    "UPDATE routine_inbound_deliveries
                     SET coalesced_count = ?1, payload_summary = ?2, received_at = ?3, webhook_verified = ?5
                     WHERE delivery_id = ?4",
                    params![next_count, payload_summary, received_at, existing_id, verified],
                )?;
                tx.execute(
                    "INSERT OR IGNORE INTO routine_inbound_deliveries (
                        delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                        received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, 'coalesced', ?6, ?7, 1, NULL, ?8, ?7)",
                    params![
                        delivery_id.as_str(),
                        routine_id.as_str(),
                        route_id.as_str(),
                        bot_id.as_str(),
                        dedup_key,
                        received_at,
                        now_ms,
                        entity_key,
                    ],
                )?;
                tx.commit()?;
                return Ok(next_count);
            }
            tx.execute(
                "INSERT OR IGNORE INTO routine_inbound_deliveries (
                    delivery_id, routine_id, route_id, bot_id, dedup_key, status,
                    received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at, webhook_verified
                 ) VALUES (?1, ?2, ?3, ?4, ?5, 'queued', ?6, NULL, 1, ?7, ?8, ?9, ?10)",
                params![
                    delivery_id.as_str(),
                    routine_id.as_str(),
                    route_id.as_str(),
                    bot_id.as_str(),
                    dedup_key,
                    received_at,
                    payload_summary,
                    entity_key,
                    now_ms,
                    verified,
                ],
            )?;
            tx.commit()?;
            Ok(1)
        }).await
    }

    pub(crate) async fn latest_call(
        &self,
        routine: &super::RoutineSummary,
    ) -> Result<Option<InboundDeliveryRecord>, StoreError> {
        if !matches!(routine.trigger, RoutineTrigger::Webhook(_)) {
            return Ok(None);
        }
        let id = routine.id.clone();
        self.sqlite.read_async(move |conn| {
            Ok(conn.query_row(
                "SELECT delivery_id, routine_id, received_at, coalesced_count, payload_summary, webhook_verified
                 FROM routine_inbound_deliveries WHERE routine_id = ?1
                   AND status IN ('queued','processed') AND payload_summary IS NOT NULL
                 ORDER BY received_at DESC, rowid DESC LIMIT 1",
                [id.as_str()], map_delivery_row,
            ).optional()?)
        }).await
    }

    pub(crate) async fn list_queued_deliveries(
        &self,
        routine_id: Option<&RoutineId>,
    ) -> Result<Vec<InboundDeliveryRecord>, StoreError> {
        let routine_id = routine_id.cloned();
        self.sqlite
            .read_async(move |conn| {
                let mut out = Vec::new();
                if let Some(ref rid) = routine_id {
                    let mut stmt = conn.prepare(
                    "SELECT delivery_id, routine_id, received_at, coalesced_count, payload_summary, webhook_verified
                     FROM routine_inbound_deliveries
                     WHERE routine_id = ?1 AND status = 'queued'
                     ORDER BY received_at ASC",
                )?;
                    for row in stmt.query_map(params![rid.as_str()], map_delivery_row)? {
                        out.push(row?);
                    }
                } else {
                    let mut stmt = conn.prepare(
                    "SELECT delivery_id, routine_id, received_at, coalesced_count, payload_summary, webhook_verified
                     FROM routine_inbound_deliveries
                     WHERE status = 'queued'
                     ORDER BY received_at ASC",
                )?;
                    for row in stmt.query_map([], map_delivery_row)? {
                        out.push(row?);
                    }
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn mark_delivery_status(
        &self,
        delivery_id: &WebhookDeliveryId,
        status: &str,
        processed_at: i64,
    ) -> Result<(), StoreError> {
        let delivery_id = delivery_id.to_owned();
        let status = status.to_owned();
        self.sqlite.write_async(move |conn| {
            conn.execute(
                "UPDATE routine_inbound_deliveries SET status = ?1, processed_at = ?2 WHERE delivery_id = ?3",
                params![status, processed_at, delivery_id.as_str()],
            )?;
            Ok(())
        }).await
    }

    pub(crate) async fn record_hit(&self, record: super::RecordHit) -> Result<bool, StoreError> {
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let super::RecordHit {
                operation_id, hit, routine, starter, trigger_input, webhook_verified, next_run_at, delivery_id,
            } = record;
            let inserted = tx.execute(
                "INSERT OR IGNORE INTO routine_execution_ledger (operation_id, routine_id, trigger_kind, created_at)
                 SELECT ?1, id, trigger_kind, ?2 FROM routine_routines WHERE id = ?3 AND version = ?4
                   AND (?5 OR (enabled AND (trigger_kind != 'schedule' OR next_run_at = ?6)))",
                params![operation_id.as_str(), hit.created_at, hit.routine_id.as_str(), routine.version, hit.manual, routine.next_run_at],
            )?;
            if inserted == 0 {
                return Ok(false);
            }
            if let Some(starter) = &starter {
                starter.require_recovery()?;
            }
            if matches!(hit.trigger_kind.as_str(), "schedule" | "condition") {
                tx.execute(
                    "DELETE FROM routine_hits WHERE routine_id = ?1
                       AND trigger_kind IN ('schedule','condition') AND status IN ('waiting','capacity')",
                    [hit.routine_id.as_str()],
                )?;
            }
            // Replace the reservation itself so a concurrent admission of the old
            // payload cannot acquire the new call's authority.
            let entity: Option<String> = if let Some(id) = &delivery_id {
                let key = tx.query_row(
                    "SELECT entity_key FROM routine_inbound_deliveries WHERE delivery_id = ?1 AND routine_id = ?2 AND status = 'queued'",
                    params![id.as_str(), hit.routine_id.as_str()], |row| row.get::<_,Option<String>>(0),
                ).optional()?;
                let Some(key) = key else { return Ok(false) };
                tx.execute("DELETE FROM routine_hits WHERE routine_id = ?1 AND entity_key = ?2
                            AND trigger_kind = 'webhook' AND status IN ('waiting','capacity')",
                            params![hit.routine_id.as_str(), key])?;
                key
            } else { None };
            tx.execute(
                "INSERT INTO routine_hits (
                    id, operation_id, routine_id, bot_id, turn_id, conversation_id, name, instructions,
                    trigger_kind, trigger_summary, trigger_input, manual, scheduled_for, created_at, tainted, status, webhook_verified, entity_key
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'waiting', ?16, ?17)",
                params![hit.id.as_str(), operation_id.as_str(), hit.routine_id.as_str(), hit.bot_id.as_str(),
                    hit.turn_id.as_str(), hit.conversation_id.as_str(), routine.name,
                    routine.instructions, hit.trigger_kind, hit.trigger_summary, trigger_input, hit.manual, hit.scheduled_for, hit.created_at, hit.tainted, webhook_verified, entity],
            )?;
            super::admission::prune_tx(&tx,&hit.routine_id,starter.as_deref(),false)?;
            let (advance, next) = match next_run_at {
                Patch::Set(next) => (true, next),
                Patch::Keep => (false, None),
            };
            tx.execute(
                "UPDATE routine_routines SET last_fired_at = ?1, updated_at = ?1,
                 next_run_at = CASE WHEN ?2 THEN ?3 ELSE next_run_at END WHERE id = ?4",
                params![hit.created_at, advance, next, hit.routine_id.as_str()],
            )?;
            if let Some(did) = delivery_id {
                tx.execute(
                    "UPDATE routine_inbound_deliveries SET status = 'processed', processed_at = ?1 WHERE delivery_id = ?2",
                    params![hit.created_at, did.as_str()],
                )?;
            }
            tx.commit()?;
            Ok(true)
        }).await
    }

    /// Admission uses the snapshot at recording time, even after the owner edits the Routine.
    pub(crate) async fn pending_hits(
        &self,
        id: Option<&sigo_types::id::RoutineHitId>,
    ) -> Result<Vec<PendingHit>, StoreError> {
        let id = id.cloned();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, routine_id, name, manual, scheduled_for, trigger_summary,
                        operation_id, bot_id, turn_id, conversation_id, instructions, trigger_kind, trigger_input, webhook_verified
                 FROM routine_hits
                 WHERE status IN ('waiting','capacity')
                   AND (manual OR EXISTS (SELECT 1 FROM routine_routines WHERE id = routine_hits.routine_id AND enabled))
                   AND (?1 IS NULL OR id = ?1) ORDER BY rowid",
                )?;
                let rows = stmt.query_map(
                    [id.as_ref().map(sigo_types::id::RoutineHitId::as_str)],
                    |row| {
                        use sigo_store::row_id;
                        let kind = row.get::<_,String>(11)?;
                        Ok(PendingHit {
                            id: row_id(row, 0)?,
                            routine_id: row_id(row, 1)?,
                            name: row.get(2)?,
                            manual: row.get(3)?,
                            scheduled_for: row.get(4)?,
                            summary: row.get(5)?,
                            condition_reading: if kind == "condition" { Some(row.get(12)?) } else { None },
                            turn: crate::RoutineTurn {
                                operation_id: row_id(row, 6)?,
                                bot_id: row_id(row, 7)?,
                                turn_id: row_id(row, 8)?,
                                conversation_id: row_id(row, 9)?,
                                instructions: row.get(10)?,
                                context: String::new(),
                                webhook: if kind == "webhook" {
                                    Some(webhook_for_turn(row.get(12)?, row.get(13)?))
                                } else { None },
                            },
                        })
                    },
                )?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .await
    }

    pub(crate) async fn record_admission(
        &self,
        id: sigo_types::id::RoutineHitId,
        status: &'static str,
    ) -> Result<(), StoreError> {
        self.sqlite.write_async(move |conn| {
            conn.execute("UPDATE routine_hits SET status = ?2 WHERE id = ?1 AND status IN ('waiting','capacity') AND status != ?2", [id.as_str(), status])?;
            Ok(())
        }).await
    }

    pub(crate) async fn recent_reports(
        &self,
        bot: BotId,
        name: Option<String>,
        starter: Option<std::sync::Arc<dyn crate::RoutineTurnPort>>,
    ) -> Result<Vec<crate::RecentReport>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT name, finished_at, conversation_id, turn_id, tainted
                FROM routine_hits WHERE bot_id = ?1 AND status = 'reported'
                  AND (?2 IS NULL OR name = ?2 COLLATE NOCASE)
                ORDER BY finished_at DESC, rowid DESC LIMIT 10",
                )?;
                let mut rows = stmt.query(params![bot.as_str(), name])?;
                let mut reports = Vec::new();
                while let Some(row) = rows.next()? {
                    let port = starter
                        .as_ref()
                        .ok_or_else(|| std::io::Error::other("Routine transcript unavailable"))?;
                    let text = port.report_text(
                        conn,
                        &bot,
                        &sigo_store::row_id(row, 2)?,
                        &sigo_store::row_id(row, 3)?,
                    )?;
                    reports.push(crate::RecentReport {
                        name: row.get(0)?,
                        finished_at: row.get(1)?,
                        text: text.chars().take(8192).collect(),
                        tainted: row.get(4)?,
                    });
                }
                Ok(reports)
            })
            .await
    }

    /// The conversations of the newest hits of a Bot, newest first.
    pub(crate) async fn hit_conversations(
        &self,
        bot: BotId,
        limit: u32,
    ) -> Result<Vec<crate::HitConversation>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT conversation_id, name, created_at, routine_id, turn_id FROM routine_hits
                     WHERE bot_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2",
                )?;
                let rows = stmt.query_map(params![bot.as_str(), limit], |row| {
                    Ok(crate::HitConversation {
                        conversation_id: sigo_store::row_id(row, 0)?,
                        name: row.get(1)?,
                        created_at: row.get(2)?,
                        routine_id: sigo_store::row_id(row, 3)?,
                        turn_id: sigo_store::row_id(row, 4)?,
                    })
                })?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .await
    }

    pub(crate) async fn previous_report(
        &self,
        id: RoutineId,
    ) -> Result<Option<(i64, String)>, StoreError> {
        self.sqlite.read_async(move |conn| {
            Ok(conn.query_row(
                "SELECT finished_at, report FROM routine_hits WHERE routine_id = ?1 AND status = 'reported' AND NOT tainted ORDER BY finished_at DESC, rowid DESC LIMIT 1",
                [id.as_str()], |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional()?)
        }).await
    }

    pub(crate) async fn list_recent_hits(
        &self,
        routine_id: &RoutineId,
        starter: Option<std::sync::Arc<dyn crate::RoutineTurnPort>>,
    ) -> Result<Vec<RoutineHit>, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, routine_id, bot_id, turn_id, trigger_kind, trigger_summary,
                        report, tainted, push_suppressed_reason, created_at, conversation_id, scheduled_for, manual, status, finished_at, failure_reason, next_step
                 FROM routine_hits
                 WHERE routine_id = ?1
                 ORDER BY created_at DESC, rowid DESC",
                )?;
                let rows = stmt.query_map([routine_id.as_str()], map_hit_row)?;
                let mut out = Vec::new();
                for r in rows {
                    let mut hit = r?;
                    if hit.state == crate::HitState::Working && let Some(port) = &starter
                        && port.awaits_decision(conn,&hit.bot_id,&hit.turn_id)? {
                        hit.state = crate::HitState::WaitingForDecision;
                    }
                    out.push(hit);
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn is_bot_muted(&self, bot_id: &BotId) -> Result<bool, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let muted: Option<i32> = conn
                    .query_row(
                        "SELECT notifications_muted FROM routine_bot_preferences WHERE bot_id = ?1",
                        params![bot_id.as_str()],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok(muted == Some(1))
            })
            .await
    }

    pub(crate) async fn set_bot_muted(
        &self,
        bot_id: &BotId,
        muted: bool,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO routine_bot_preferences (bot_id, notifications_muted, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(bot_id) DO UPDATE SET
                    notifications_muted = excluded.notifications_muted,
                    updated_at = excluded.updated_at",
                    params![bot_id.as_str(), i32::from(muted), now_ms],
                )?;
                Ok(muted)
            })
            .await
    }

    pub(crate) async fn list_muted_bot_ids(&self) -> Result<Vec<BotId>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT bot_id FROM routine_bot_preferences
                 WHERE notifications_muted = 1
                 ORDER BY bot_id ASC",
                )?;
                let rows = stmt.query_map([], |row| sigo_store::row_id(row, 0))?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn has_webhook_endpoints(&self) -> Result<bool, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let exists: Option<i32> = conn
                    .query_row(
                        "SELECT 1 FROM routine_webhook_endpoints LIMIT 1",
                        [],
                        |row| row.get(0),
                    )
                    .optional()?;
                Ok(exists.is_some())
            })
            .await
    }

    /// Non-suppressed Routine reports retained for Bot push alerts (newest first).
    pub(crate) async fn list_pushable_reports(
        &self,
        limit: i64,
    ) -> Result<Vec<PushableRoutineReport>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT routine_id, bot_id, turn_id, name, coalesce(report, failure_reason || ' ' || next_step), finished_at, status = 'failed', conversation_id
                 FROM routine_hits
                 WHERE status IN ('reported', 'failed') AND push_suppressed_reason IS NULL
                 ORDER BY finished_at DESC, id DESC
                 LIMIT ?1",
                )?;
                let rows = stmt.query_map(params![limit], |row| {
                    Ok(PushableRoutineReport {
                        routine_id: sigo_store::row_id(row, 0)?,
                        bot_id: sigo_store::row_id(row, 1)?,
                        turn_id: sigo_store::row_id(row, 2)?,
                        routine_name: row.get(3)?,
                        report: row.get(4)?,
                        created_at: row.get(5)?,
                        is_failure: row.get(6)?,
                        conversation_id: sigo_store::row_id(row, 7)?,
                    })
                })?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .await
    }

    /// Returns the distinct Bot ids with queued deliveries for enabled routines.
    pub(crate) async fn queued_delivery_bot_ids(&self) -> Result<Vec<BotId>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT DISTINCT r.bot_id
                 FROM routine_inbound_deliveries d
                 INNER JOIN routine_routines r ON r.id = d.routine_id
                 WHERE d.status = 'queued'
                   AND r.enabled = 1",
                )?;
                let rows = stmt.query_map([], |row| sigo_store::row_id(row, 0))?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn insert_proposal(
        &self,
        proposal: InsertRoutineProposal,
    ) -> Result<(), StoreError> {
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO routine_proposals (
                    id, bot_id, card_id, action, target_routine_id, expected_version,
                    proposal_json, status, stale_reason, created_at, settled_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', NULL, ?8, NULL)",
                    params![
                        proposal.id.as_str(),
                        proposal.bot_id.as_str(),
                        proposal.card_id.as_ref().map(DecisionCardId::as_str),
                        proposal.action,
                        proposal.target_routine_id.as_ref().map(RoutineId::as_str),
                        proposal.expected_version,
                        proposal.proposal_json,
                        proposal.now_ms,
                    ],
                )?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn attach_proposal_card_id(
        &self,
        proposal_id: &RoutineProposalId,
        card_id: &DecisionCardId,
    ) -> Result<(), StoreError> {
        let proposal_id = proposal_id.to_owned();
        let card_id = card_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE routine_proposals SET card_id = ?1 WHERE id = ?2",
                    params![card_id.as_str(), proposal_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn get_proposal_by_card_id(
        &self,
        card_id: &DecisionCardId,
    ) -> Result<Option<RoutineProposalRecord>, StoreError> {
        let card_id = card_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT id, bot_id, proposal_json, status, stale_reason
                 FROM routine_proposals
                 WHERE card_id = ?1
                 LIMIT 1",
                    params![card_id.as_str()],
                    |row| {
                        Ok(RoutineProposalRecord {
                            id: sigo_store::row_id(row, 0)?,
                            bot_id: sigo_store::row_id(row, 1)?,
                            proposal_json: row.get(2)?,
                            status: row.get(3)?,
                            stale_reason: row.get(4)?,
                        })
                    },
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    pub(crate) async fn settle_proposal(
        &self,
        proposal_id: &RoutineProposalId,
        status: &str,
        now_ms: i64,
        stale_reason: Option<&str>,
    ) -> Result<bool, StoreError> {
        let proposal_id = proposal_id.to_owned();
        let status = status.to_owned();
        let stale_reason = stale_reason.map(str::to_owned);
        self.sqlite
            .write_async(move |conn| {
                let changed = conn.execute(
                    "UPDATE routine_proposals
                 SET status = ?1, stale_reason = ?2, settled_at = ?3
                 WHERE id = ?4 AND status = 'pending'",
                    params![status, stale_reason, now_ms, proposal_id.as_str()],
                )?;
                Ok(changed > 0)
            })
            .await
    }
}
