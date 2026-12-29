use super::{
    ConditionStateSnapshot, Connection, InboundDeliveryRecord, OptionalExtension, RoutineHit,
    RoutineSummary, RoutineTrigger, RoutineVault, Row, StoreError, UpsertWebhookEndpoint,
    WebhookEndpointRecord, create_uninitialized_condition_state, params,
};
use crate::ConditionSource;
use sigo_types::id::{BotId, EnvironmentId, RoutineId, WebhookRouteId};

pub(super) fn encode_trigger_json(trigger: &RoutineTrigger) -> Result<String, StoreError> {
    serde_json::to_string(trigger).map_err(|err| StoreError::Io(std::io::Error::other(err)))
}

fn decode_trigger_json(raw: &str) -> Result<RoutineTrigger, rusqlite::Error> {
    let mut trigger = serde_json::from_str(raw).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(err))
    })?;
    // How a Bot import stores a missing source.
    if let RoutineTrigger::Condition(condition) = &mut trigger
        && matches!(&condition.source, ConditionSource::Repository { repo_path, .. } if repo_path.is_empty())
    {
        condition.source = ConditionSource::Removed;
    }
    Ok(trigger)
}

pub(super) fn upsert_webhook_tx(
    conn: &Connection,
    wh: &UpsertWebhookEndpoint,
    priv_enc: &str,
    hmac_enc: Option<&str>,
) -> Result<(), StoreError> {
    conn.execute(
        "DELETE FROM routine_webhook_endpoints WHERE routine_id = ?1",
        params![wh.routine_id.as_str()],
    )?;
    conn.execute(
        "INSERT INTO routine_webhook_endpoints (
            route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
            ingress_public_key, ingress_private_key_enc, hmac_secret_enc, hmac_header,
            hmac_algorithm, relay_registered, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
        params![
            wh.route_id.as_str(),
            wh.routine_id.as_str(),
            wh.bot_id.as_str(),
            wh.environment_id.as_str(),
            wh.token_hash,
            wh.url_origin,
            wh.ingress_public_key,
            priv_enc,
            hmac_enc,
            wh.hmac_header,
            wh.hmac_algorithm,
            i32::from(wh.relay_registered),
            wh.now_ms,
        ],
    )?;
    Ok(())
}

pub(super) fn invalidate_proposals_tx(
    conn: &Connection,
    routine_id: &RoutineId,
    now_ms: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE routine_proposals
         SET status = 'stale',
             stale_reason = 'Stale request · already changed in Bot settings',
             settled_at = ?1
         WHERE target_routine_id = ?2 AND status = 'pending'",
        params![now_ms, routine_id.as_str()],
    )?;
    Ok(())
}

pub(super) fn query_routine_by_id(
    conn: &Connection,
    routine_id: &RoutineId,
) -> Result<Option<RoutineSummary>, StoreError> {
    let mut routine = conn
        .query_row(
            "SELECT id, environment_id, bot_id, name, instructions, trigger_kind,
                    trigger_json, enabled, cooldown_ms, last_notified_at,
                    last_fired_at, next_run_at, version, created_at, updated_at, disabled_reason
             FROM routine_routines
             WHERE id = ?1",
            params![routine_id.as_str()],
            map_routine_row,
        )
        .optional()?;
    if let Some(ref mut r) = routine {
        attach_condition_state_if_needed(conn, r)?;
    }
    Ok(routine)
}

pub(super) fn attach_condition_state_if_needed(
    conn: &Connection,
    routine: &mut RoutineSummary,
) -> Result<(), StoreError> {
    if matches!(routine.trigger, RoutineTrigger::Condition(_)) && !routine.trigger.lacks_source() {
        let state = query_condition_state(conn, &routine.id)?
            .unwrap_or_else(create_uninitialized_condition_state);
        routine.condition_state = Some(state);
    }
    Ok(())
}

pub(super) fn query_condition_state(
    conn: &Connection,
    routine_id: &RoutineId,
) -> Result<Option<ConditionStateSnapshot>, StoreError> {
    let state = conn
        .query_row(
            "SELECT state, baseline_value, last_value, last_fingerprint,
                    last_checked_at, triggered_at, rearmed_at, consecutive_errors, last_error
             FROM routine_condition_states
             WHERE routine_id = ?1",
            params![routine_id.as_str()],
            map_condition_state_row,
        )
        .optional()?;
    Ok(state)
}

pub(super) struct RawWebhookRow {
    route_id: WebhookRouteId,
    routine_id: RoutineId,
    bot_id: BotId,
    environment_id: EnvironmentId,
    token_hash: String,
    url_origin: String,
    ingress_public_key: String,
    ingress_private_key_enc: String,
    hmac_secret_enc: Option<String>,
    hmac_header: Option<String>,
    hmac_algorithm: String,
    relay_registered: i32,
}

pub(super) fn map_raw_webhook_row(row: &Row<'_>) -> rusqlite::Result<RawWebhookRow> {
    Ok(RawWebhookRow {
        route_id: sigo_store::row_id(row, 0)?,
        routine_id: sigo_store::row_id(row, 1)?,
        bot_id: sigo_store::row_id(row, 2)?,
        environment_id: sigo_store::row_id(row, 3)?,
        token_hash: row.get(4)?,
        url_origin: row.get(5)?,
        ingress_public_key: row.get(6)?,
        ingress_private_key_enc: row.get(7)?,
        hmac_secret_enc: row.get(8)?,
        hmac_header: row.get(9)?,
        hmac_algorithm: row.get(10)?,
        relay_registered: row.get(11)?,
    })
}

pub(super) fn decrypt_webhook_row(
    raw: RawWebhookRow,
    vault: &RoutineVault,
) -> Result<WebhookEndpointRecord, StoreError> {
    let priv_key = vault
        .decrypt(&raw.ingress_private_key_enc)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    let hmac_secret = match raw.hmac_secret_enc {
        Some(ref enc) => Some(
            vault
                .decrypt(enc)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?,
        ),
        None => None,
    };
    Ok(WebhookEndpointRecord {
        route_id: raw.route_id,
        routine_id: raw.routine_id,
        bot_id: raw.bot_id,
        environment_id: raw.environment_id,
        token_hash: raw.token_hash,
        url_origin: raw.url_origin,
        ingress_public_key: raw.ingress_public_key,
        ingress_private_key_pkcs8_b64: priv_key,
        hmac_secret,
        hmac_header: raw.hmac_header,
        hmac_algorithm: raw.hmac_algorithm,
        relay_registered: raw.relay_registered == 1,
    })
}

pub(super) fn query_webhook_endpoint(
    conn: &Connection,
    vault: &RoutineVault,
    sql: &str,
    key: &str,
) -> Result<Option<WebhookEndpointRecord>, StoreError> {
    let raw = conn
        .query_row(sql, params![key], map_raw_webhook_row)
        .optional()?;
    match raw {
        Some(r) => Ok(Some(decrypt_webhook_row(r, vault)?)),
        None => Ok(None),
    }
}

pub(super) fn map_routine_row(row: &Row<'_>) -> rusqlite::Result<RoutineSummary> {
    let trigger_json: String = row.get(6)?;
    let trigger = decode_trigger_json(&trigger_json)?;
    let enabled: i32 = row.get(7)?;
    Ok(RoutineSummary {
        id: sigo_store::row_id(row, 0)?,
        environment_id: sigo_store::row_id(row, 1)?,
        bot_id: sigo_store::row_id(row, 2)?,
        name: row.get(3)?,
        instructions: row.get(4)?,
        trigger,
        enabled: enabled == 1,
        cooldown_ms: row.get(8)?,
        last_notified_at: row.get(9)?,
        last_fired_at: row.get(10)?,
        next_run_at: row.get(11)?,
        version: row.get(12)?,
        condition_state: None,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
        disabled_reason: row.get(15)?,
    })
}

pub(super) fn map_condition_state_row(row: &Row<'_>) -> rusqlite::Result<ConditionStateSnapshot> {
    Ok(ConditionStateSnapshot {
        state: row.get(0)?,
        baseline_value: row.get(1)?,
        last_value: row.get(2)?,
        last_fingerprint: row.get(3)?,
        last_checked_at: row.get(4)?,
        triggered_at: row.get(5)?,
        rearmed_at: row.get(6)?,
        consecutive_errors: row.get(7)?,
        last_error: row.get(8)?,
    })
}

pub(super) fn map_delivery_row(row: &Row<'_>) -> rusqlite::Result<InboundDeliveryRecord> {
    Ok(InboundDeliveryRecord {
        delivery_id: sigo_store::row_id(row, 0)?,
        routine_id: sigo_store::row_id(row, 1)?,
        received_at: row.get(2)?,
        coalesced_count: row.get(3)?,
        payload_summary: row.get(4)?,
        webhook_verified: row.get(5)?,
    })
}

pub(super) fn map_hit_row(row: &Row<'_>) -> rusqlite::Result<RoutineHit> {
    let tainted: i32 = row.get(7)?;
    Ok(RoutineHit {
        id: sigo_store::row_id(row, 0)?,
        routine_id: sigo_store::row_id(row, 1)?,
        bot_id: sigo_store::row_id(row, 2)?,
        turn_id: sigo_store::row_id(row, 3)?,
        trigger_kind: row.get(4)?,
        trigger_summary: row.get(5)?,
        state: match row.get::<_, String>(13)?.as_str() {
            "quiet" => crate::model::HitState::NothingToReport,
            "reported" => crate::model::HitState::Reported(row.get(6)?),
            "failed" => crate::model::HitState::Failed {
                reason: row.get(15)?,
                next_step: row.get(16)?,
            },
            "working" => crate::model::HitState::Working,
            "capacity" => crate::model::HitState::WaitingForCapacity,
            "superseded" => crate::model::HitState::Superseded,
            "waiting" => crate::model::HitState::WaitingForModel,
            _ => return Err(rusqlite::Error::InvalidQuery),
        },
        conversation_id: sigo_store::row_id(row, 10)?,
        scheduled_for: row.get(11)?,
        manual: row.get(12)?,
        finished_at: row.get(14)?,
        tainted: tainted == 1,
        push_suppressed_reason: row.get(8)?,
        created_at: row.get(9)?,
    })
}
