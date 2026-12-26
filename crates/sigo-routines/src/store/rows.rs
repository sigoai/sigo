use super::{
    ConditionSource, ConditionStateSnapshot, ConditionTrigger, Connection, Deserialize,
    InboundDeliveryRecord, OptionalExtension, RoutineOutputRecord, RoutineSummary, RoutineTrigger,
    RoutineVault, Row, ScheduleTrigger, Serialize, StoreError, TriggerOneof, UpsertWebhookEndpoint,
    WebhookEndpointRecord, WebhookTrigger, create_uninitialized_condition_state, params,
};
use sigo_types::id::{BotId, ConnectionId, EnvironmentId, RoutineId, WebhookRouteId};

/// JSON-serialized trigger representation stored in `routine_routines.trigger_json` (compatible with TS).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(super) enum StoredTrigger {
    #[serde(rename = "schedule", rename_all = "camelCase")]
    Schedule {
        schedule_kind: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        interval_ms: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cron: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timezone: Option<String>,
    },
    #[serde(rename = "condition", rename_all = "camelCase")]
    Condition {
        source: StoredConditionSource,
        operator: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        threshold: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rearm_threshold: Option<f64>,
        poll_interval_ms: i64,
    },
    #[serde(rename = "webhook", rename_all = "camelCase")]
    Webhook {
        route_id: WebhookRouteId,
        masked_url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hmac_header: Option<String>,
        hmac_algorithm: String,
        has_hmac_secret: bool,
        relay_registered: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "sourceKind", rename_all = "camelCase")]
pub(super) enum StoredConditionSource {
    #[serde(rename = "repository", rename_all = "camelCase")]
    Repository { repo_path: String, metric: String },
    #[serde(rename = "connector", rename_all = "camelCase")]
    Connector {
        connection_id: ConnectionId,
        tool_name: String,
        #[serde(default)]
        args: serde_json::Value,
        metric: String,
    },
}

pub(super) fn trigger_kind_str(trigger: &RoutineTrigger) -> &'static str {
    match trigger.trigger.as_ref() {
        Some(TriggerOneof::Condition(_)) => "condition",
        Some(TriggerOneof::Webhook(_)) => "webhook",
        Some(TriggerOneof::Schedule(_)) | None => "schedule",
    }
}

pub(super) fn encode_trigger_json(trigger: &RoutineTrigger) -> Result<String, StoreError> {
    let stored = match trigger.trigger.as_ref() {
        Some(TriggerOneof::Schedule(s)) => StoredTrigger::Schedule {
            schedule_kind: s.schedule_kind.clone(),
            interval_ms: s.has_interval_ms.then_some(s.interval_ms),
            cron: (!s.cron.is_empty()).then(|| s.cron.clone()),
            timezone: (!s.timezone.is_empty()).then(|| s.timezone.clone()),
        },
        Some(TriggerOneof::Condition(c)) => {
            let src = c
                .source
                .as_ref()
                .ok_or_else(|| StoreError::Io(std::io::Error::other("missing condition source")))?;
            let stored_src = if src.source_kind == "connector" {
                let args: serde_json::Value = if src.args_json.is_empty() {
                    serde_json::json!({})
                } else {
                    serde_json::from_str(&src.args_json).unwrap_or_else(|_| serde_json::json!({}))
                };
                StoredConditionSource::Connector {
                    connection_id: src.connection_id.parse().map_err(|err| {
                        StoreError::Io(std::io::Error::new(std::io::ErrorKind::InvalidInput, err))
                    })?,
                    tool_name: src.tool_name.clone(),
                    args,
                    metric: src.metric.clone(),
                }
            } else {
                StoredConditionSource::Repository {
                    repo_path: src.repo_path.clone(),
                    metric: src.metric.clone(),
                }
            };
            StoredTrigger::Condition {
                source: stored_src,
                operator: c.operator.clone(),
                threshold: c.has_threshold.then_some(c.threshold),
                rearm_threshold: c.has_rearm_threshold.then_some(c.rearm_threshold),
                poll_interval_ms: c.poll_interval_ms,
            }
        }
        Some(TriggerOneof::Webhook(w)) => StoredTrigger::Webhook {
            route_id: w
                .route_id
                .parse()
                .map_err(|err| StoreError::Io(std::io::Error::other(err)))?,
            masked_url: w.masked_url.clone(),
            hmac_header: (!w.hmac_header.is_empty()).then(|| w.hmac_header.clone()),
            hmac_algorithm: if w.hmac_algorithm.is_empty() {
                "sha256".to_owned()
            } else {
                w.hmac_algorithm.clone()
            },
            has_hmac_secret: w.has_hmac_secret,
            relay_registered: w.relay_registered,
        },
        None => {
            return Err(StoreError::Io(std::io::Error::other("missing trigger")));
        }
    };
    serde_json::to_string(&stored).map_err(|e| StoreError::Io(std::io::Error::other(e)))
}

pub(super) fn decode_trigger_json(raw: &str) -> Result<RoutineTrigger, rusqlite::Error> {
    let parsed: StoredTrigger = serde_json::from_str(raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let oneof = match parsed {
        StoredTrigger::Schedule {
            schedule_kind,
            interval_ms,
            cron,
            timezone,
        } => TriggerOneof::Schedule(ScheduleTrigger {
            schedule_kind,
            has_interval_ms: interval_ms.is_some(),
            interval_ms: interval_ms.unwrap_or(0),
            cron: cron.unwrap_or_default(),
            timezone: timezone.unwrap_or_default(),
        }),
        StoredTrigger::Condition {
            source,
            operator,
            threshold,
            rearm_threshold,
            poll_interval_ms,
        } => {
            let proto_source = match source {
                StoredConditionSource::Repository { repo_path, metric } => ConditionSource {
                    source_kind: "repository".to_owned(),
                    repo_path,
                    metric,
                    connection_id: String::new(),
                    tool_name: String::new(),
                    args_json: String::new(),
                },
                StoredConditionSource::Connector {
                    connection_id,
                    tool_name,
                    args,
                    metric,
                } => ConditionSource {
                    source_kind: "connector".to_owned(),
                    repo_path: String::new(),
                    metric,
                    connection_id: connection_id.into_inner(),
                    tool_name,
                    args_json: serde_json::to_string(&args).unwrap_or_else(|_| "{}".to_owned()),
                },
            };
            TriggerOneof::Condition(ConditionTrigger {
                source: Some(proto_source),
                operator,
                has_threshold: threshold.is_some(),
                threshold: threshold.unwrap_or(0.0),
                has_rearm_threshold: rearm_threshold.is_some(),
                rearm_threshold: rearm_threshold.unwrap_or(0.0),
                poll_interval_ms,
            })
        }
        StoredTrigger::Webhook {
            route_id,
            masked_url,
            hmac_header,
            hmac_algorithm,
            has_hmac_secret,
            relay_registered,
        } => TriggerOneof::Webhook(WebhookTrigger {
            route_id: route_id.into_inner(),
            masked_url,
            hmac_header: hmac_header.unwrap_or_default(),
            hmac_algorithm,
            has_hmac_secret,
            relay_registered,
        }),
    };
    Ok(RoutineTrigger {
        trigger: Some(oneof),
    })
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
                    trigger_json, model_slot, enabled, cooldown_ms, last_notified_at,
                    last_fired_at, next_run_at, version, created_at, updated_at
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
    if matches!(
        routine.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
        Some(TriggerOneof::Condition(_))
    ) {
        let state = query_condition_state(
            conn,
            &routine
                .id
                .parse()
                .map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?,
        )?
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
    let enabled: i32 = row.get(8)?;
    let last_notified_at: Option<i64> = row.get(10)?;
    let last_fired_at: Option<i64> = row.get(11)?;
    let next_run_at: Option<i64> = row.get(12)?;
    Ok(RoutineSummary {
        id: row.get(0)?,
        environment_id: row.get(1)?,
        bot_id: row.get(2)?,
        name: row.get(3)?,
        instructions: row.get(4)?,
        trigger: Some(trigger),
        model_slot: row.get(7)?,
        enabled: enabled == 1,
        cooldown_ms: row.get(9)?,
        has_last_notified_at: last_notified_at.is_some(),
        last_notified_at: last_notified_at.unwrap_or(0),
        has_last_fired_at: last_fired_at.is_some(),
        last_fired_at: last_fired_at.unwrap_or(0),
        has_next_run_at: next_run_at.is_some(),
        next_run_at: next_run_at.unwrap_or(0),
        version: row.get(13)?,
        condition_state: None,
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
    })
}

pub(super) fn map_condition_state_row(row: &Row<'_>) -> rusqlite::Result<ConditionStateSnapshot> {
    let baseline_value: Option<f64> = row.get(1)?;
    let last_value: Option<f64> = row.get(2)?;
    let last_fingerprint: Option<String> = row.get(3)?;
    let last_checked_at: Option<i64> = row.get(4)?;
    let triggered_at: Option<i64> = row.get(5)?;
    let rearmed_at: Option<i64> = row.get(6)?;
    let consecutive_errors: u32 = row.get(7)?;
    let last_error: Option<String> = row.get(8)?;
    Ok(ConditionStateSnapshot {
        state: row.get(0)?,
        has_baseline_value: baseline_value.is_some(),
        baseline_value: baseline_value.unwrap_or(0.0),
        has_last_value: last_value.is_some(),
        last_value: last_value.unwrap_or(0.0),
        has_last_fingerprint: last_fingerprint.is_some(),
        last_fingerprint: last_fingerprint.unwrap_or_default(),
        has_last_checked_at: last_checked_at.is_some(),
        last_checked_at: last_checked_at.unwrap_or(0),
        has_triggered_at: triggered_at.is_some(),
        triggered_at: triggered_at.unwrap_or(0),
        has_rearmed_at: rearmed_at.is_some(),
        rearmed_at: rearmed_at.unwrap_or(0),
        consecutive_errors,
        has_last_error: last_error.is_some(),
        last_error: last_error.unwrap_or_default(),
    })
}

pub(super) fn map_delivery_row(row: &Row<'_>) -> rusqlite::Result<InboundDeliveryRecord> {
    Ok(InboundDeliveryRecord {
        delivery_id: sigo_store::row_id(row, 0)?,
        routine_id: sigo_store::row_id(row, 1)?,
        received_at: row.get(2)?,
        coalesced_count: row.get(3)?,
        payload_summary: row.get(4)?,
    })
}

pub(super) fn map_output_row(row: &Row<'_>) -> rusqlite::Result<RoutineOutputRecord> {
    let turn_id = sigo_store::row_optional_id::<sigo_types::id::TurnId>(row, 3)?;
    let tainted: i32 = row.get(8)?;
    let push_suppressed_reason: Option<String> = row.get(9)?;
    Ok(RoutineOutputRecord {
        id: row.get(0)?,
        routine_id: row.get(1)?,
        bot_id: row.get(2)?,
        has_turn_id: turn_id.is_some(),
        turn_id: turn_id
            .map(sigo_types::id::TurnId::into_inner)
            .unwrap_or_default(),
        trigger_kind: row.get(4)?,
        trigger_summary: row.get(5)?,
        output_text: row.get(6)?,
        model_slot: row.get(7)?,
        tainted: tainted == 1,
        has_push_suppressed_reason: push_suppressed_reason.is_some(),
        push_suppressed_reason: push_suppressed_reason.unwrap_or_default(),
        created_at: row.get(10)?,
    })
}
