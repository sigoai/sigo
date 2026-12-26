use super::{
    ConditionStateSnapshot, InboundDeliveryRecord, InsertRoutineProposal, OptionalExtension,
    PushableRoutineOutput, RoutineOutputRecord, RoutineProposalRecord, RoutineStore, StoreError,
    TriggerOneof, WebhookEndpointRecord, create_uninitialized_condition_state, decrypt_webhook_row,
    encode_trigger_json, map_delivery_row, map_output_row, map_raw_webhook_row, params,
    query_condition_state, query_routine_by_id, query_webhook_endpoint,
};
use sigo_types::id::{
    BotId, DecisionCardId, OperationId, RoutineId, RoutineProposalId, WebhookDeliveryId,
    WebhookRouteId,
};
use sigo_types::patch::Patch;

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
                        state.has_baseline_value.then_some(state.baseline_value),
                        state.has_last_value.then_some(state.last_value),
                        state.has_last_fingerprint.then_some(state.last_fingerprint),
                        state.has_last_checked_at.then_some(state.last_checked_at),
                        state.has_triggered_at.then_some(state.triggered_at),
                        state.has_rearmed_at.then_some(state.rearmed_at),
                        state.consecutive_errors,
                        state.has_last_error.then_some(state.last_error),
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
                && let Some(trigger) = routine.trigger.as_mut()
                && let Some(TriggerOneof::Webhook(wh)) = trigger.trigger.as_mut()
            {
                wh.relay_registered = registered;
                let trigger_json = encode_trigger_json(trigger)?;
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
                    "SELECT delivery_id, routine_id, received_at, coalesced_count, payload_summary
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
                    received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10, ?11)",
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
                     WHERE routine_id = ?1 AND status = 'queued'
                     ORDER BY received_at DESC
                     LIMIT 1",
                    params![routine_id.as_str()],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((existing_id, count)) = existing {
                let next_count = count.saturating_add(1);
                tx.execute(
                    "UPDATE routine_inbound_deliveries
                     SET coalesced_count = ?1, payload_summary = ?2, received_at = ?3
                     WHERE delivery_id = ?4",
                    params![next_count, payload_summary, received_at, existing_id],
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
                    received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, 'queued', ?6, NULL, 1, ?7, ?8, ?9)",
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
                ],
            )?;
            tx.commit()?;
            Ok(1)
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
                    "SELECT delivery_id, routine_id, received_at, coalesced_count, payload_summary
                     FROM routine_inbound_deliveries
                     WHERE routine_id = ?1 AND status = 'queued'
                     ORDER BY received_at ASC",
                )?;
                    for row in stmt.query_map(params![rid.as_str()], map_delivery_row)? {
                        out.push(row?);
                    }
                } else {
                    let mut stmt = conn.prepare(
                    "SELECT delivery_id, routine_id, received_at, coalesced_count, payload_summary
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

    /// Atomically deduplicates `operation_id` in `routine_execution_ledger`, records the output
    /// row in `routine_outputs`, updates `routine_routines.last_fired_at`/`last_notified_at`/
    /// `next_run_at`, and optionally marks a webhook delivery as `processed`.
    ///
    /// Returns `Ok(true)` if newly committed, or `Ok(false)` if `operation_id` already ran
    /// (preventing cross-restart double-firing).
    pub(crate) async fn record_execution_atomic(
        &self,
        operation_id: &OperationId,
        output: RoutineOutputRecord,
        fired_at: i64,
        notified_at: Option<i64>,
        next_run_at: Patch<Option<i64>>,
        delivery_id: Option<WebhookDeliveryId>,
    ) -> Result<bool, StoreError> {
        let operation_id = operation_id.to_owned();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let inserted = tx.execute(
                "INSERT OR IGNORE INTO routine_execution_ledger (operation_id, routine_id, trigger_kind, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![operation_id.as_str(), output.routine_id.as_str(), output.trigger_kind, fired_at],
            )?;
            if inserted == 0 {
                // Already executed prior to restart: advance next_run_at if needed without double-recording!
                if let Patch::Set(next_at) = next_run_at {
                    tx.execute(
                        "UPDATE routine_routines SET next_run_at = ?1, updated_at = ?2 WHERE id = ?3",
                        params![next_at, fired_at, output.routine_id.as_str()],
                    )?;
                }
                if let Some(ref did) = delivery_id {
                    tx.execute(
                        "UPDATE routine_inbound_deliveries SET status = 'processed', processed_at = ?1 WHERE delivery_id = ?2",
                        params![fired_at, did.as_str()],
                    )?;
                }
                tx.commit()?;
                return Ok(false);
            }

            tx.execute(
                "INSERT INTO routine_outputs (
                    id, routine_id, bot_id, turn_id, trigger_kind, trigger_summary,
                    output_text, model_slot, tainted, push_suppressed_reason, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    output.id,
                    output.routine_id.as_str(),
                    output.bot_id.as_str(),
                    output.has_turn_id.then_some(output.turn_id.as_str()),
                    output.trigger_kind,
                    output.trigger_summary,
                    output.output_text,
                    output.model_slot,
                    i32::from(output.tainted),
                    output
                        .has_push_suppressed_reason
                        .then_some(output.push_suppressed_reason),
                    output.created_at,
                ],
            )?;

            match next_run_at {
                Patch::Set(next_at) => {
                    tx.execute(
                        "UPDATE routine_routines
                         SET last_fired_at = ?1,
                             last_notified_at = COALESCE(?2, last_notified_at),
                             next_run_at = ?3,
                             updated_at = ?1
                         WHERE id = ?4",
                        params![fired_at, notified_at, next_at, output.routine_id.as_str()],
                    )?;
                }
                Patch::Keep => {
                    tx.execute(
                        "UPDATE routine_routines
                         SET last_fired_at = ?1,
                             last_notified_at = COALESCE(?2, last_notified_at),
                             updated_at = ?1
                         WHERE id = ?3",
                        params![fired_at, notified_at, output.routine_id.as_str()],
                    )?;
                }
            }

            if let Some(ref did) = delivery_id {
                tx.execute(
                    "UPDATE routine_inbound_deliveries SET status = 'processed', processed_at = ?1 WHERE delivery_id = ?2",
                    params![fired_at, did.as_str()],
                )?;
            }

            tx.commit()?;
            Ok(true)
        }).await
    }

    pub(crate) async fn list_recent_outputs(
        &self,
        routine_id: &RoutineId,
        limit: u32,
    ) -> Result<Vec<RoutineOutputRecord>, StoreError> {
        let routine_id = routine_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, routine_id, bot_id, turn_id, trigger_kind, trigger_summary,
                        output_text, model_slot, tainted, push_suppressed_reason, created_at
                 FROM routine_outputs
                 WHERE routine_id = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
                )?;
                let rows = stmt.query_map(params![routine_id.as_str(), limit], map_output_row)?;
                let mut out = Vec::new();
                for r in rows {
                    out.push(r?);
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

    /// Non-suppressed Routine outputs retained for Bot push alerts (newest first).
    pub(crate) async fn list_pushable_outputs(
        &self,
        limit: i64,
    ) -> Result<Vec<PushableRoutineOutput>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT o.id, o.routine_id, o.bot_id, o.turn_id, r.name,
                        o.trigger_summary, o.output_text, o.created_at
                 FROM routine_outputs o
                 INNER JOIN routine_routines r ON r.id = o.routine_id
                 WHERE o.push_suppressed_reason IS NULL
                 ORDER BY o.created_at DESC, o.id DESC
                 LIMIT ?1",
                )?;
                let rows = stmt.query_map(params![limit], |row| {
                    Ok(PushableRoutineOutput {
                        output_id: sigo_store::row_id(row, 0)?,
                        routine_id: sigo_store::row_id(row, 1)?,
                        bot_id: sigo_store::row_id(row, 2)?,
                        turn_id: sigo_store::row_optional_id(row, 3)?,
                        routine_name: row.get(4)?,
                        trigger_summary: row.get(5)?,
                        output_text: row.get(6)?,
                        created_at: row.get(7)?,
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
