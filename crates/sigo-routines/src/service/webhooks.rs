use super::{
    BASE64_STD, RelayDelivery, RelaySync, RoutineError, RoutineId, RoutinesServiceState, RunResult,
    SealedBoxWire, SealedWebhookDeliveryJson, WEBHOOK_DELIVERY_MAX_AGE_MS, WebhookOutcome,
    WebhookReceipt, extract_webhook_dedup_key, invalid_request, is_uuid_lower,
    open_webhook_payload, requires_hmac, verify_webhook_hmac,
};
use base64::Engine as _;
use sigo_types::id::{BotId, DecisionCardId};
use sigo_types::patch::Patch;
use sigo_types::sync::MutexExt;

impl RoutinesServiceState {
    pub(super) async fn ingest_sealed_webhook(
        &self,
        delivery: SealedWebhookDeliveryJson,
    ) -> Result<WebhookReceipt, RoutineError> {
        let _lease = self.activity.acquire_lease();
        if !is_uuid_lower(delivery.delivery_id.as_str())
            || !is_uuid_lower(delivery.route_id.as_str())
            || delivery.received_at < 0
        {
            return Err(invalid_request("Invalid sealed webhook delivery."));
        }
        let route_id = delivery.route_id;
        let delivery_id = delivery.delivery_id;
        let sealed_box = delivery.sealed_box;
        if sealed_box.version != 1 || sealed_box.epk.len() != 43 || sealed_box.ciphertext.len() < 22
        {
            return Err(invalid_request("Invalid sealed webhook box."));
        }

        let now_ms = self.now_ms();

        let endpoint = self
            .store
            .get_webhook_endpoint_by_route_id(&route_id)
            .await?;

        let Some(endpoint) = endpoint else {
            return Ok(WebhookReceipt {
                outcome: WebhookOutcome::Ignored,
                routine_id: None,
                turn_id: None,
                coalesced_count: None,
            });
        };

        let routine = self.store.get_routine(&endpoint.routine_id).await?;

        let Some(routine) = routine.filter(|r| r.enabled) else {
            return Ok(WebhookReceipt {
                outcome: WebhookOutcome::Ignored,
                routine_id: Some(endpoint.routine_id),
                turn_id: None,
                coalesced_count: None,
            });
        };

        // 1. Expire deliveries older than 5 minutes before triggering work.
        if now_ms - delivery.received_at > WEBHOOK_DELIVERY_MAX_AGE_MS {
            let received_at = delivery.received_at;
            self.store
                .record_delivery(
                    &delivery_id,
                    &endpoint.routine_id,
                    &route_id,
                    &endpoint.bot_id,
                    &format!("expired:{delivery_id}"),
                    "expired",
                    received_at,
                    Some(now_ms),
                    None,
                    None,
                    false,
                    now_ms,
                )
                .await?;

            return Ok(WebhookReceipt {
                outcome: WebhookOutcome::Expired,
                routine_id: Some(routine.id),
                turn_id: None,
                coalesced_count: None,
            });
        }

        // 2. Decrypt X25519 sealed box inside Runtime.
        let wire_box = SealedBoxWire {
            version: sealed_box.version,
            epk: sealed_box.epk,
            ciphertext: sealed_box.ciphertext,
        };
        let Ok(plaintext) = open_webhook_payload(
            endpoint.ingress_private_key_pkcs8_b64.expose_secret(),
            &endpoint.ingress_public_key,
            &endpoint.route_id,
            &wire_box,
        ) else {
            return Ok(WebhookReceipt {
                outcome: WebhookOutcome::RejectedHmac,
                routine_id: Some(routine.id),
                turn_id: None,
                coalesced_count: None,
            });
        };

        let raw_body_bytes = BASE64_STD
            .decode(&plaintext.body_base64)
            .unwrap_or_default();
        let raw_body_text = String::from_utf8_lossy(&raw_body_bytes).into_owned();

        // 3. Verify optional HMAC-SHA-256 signature (fail-closed). A Bot that moved here has left
        // its secret behind, and nothing can be verified until the user enters it again.
        let rejected = match endpoint.hmac_secret {
            Some(ref secret) => verify_webhook_hmac(
                &raw_body_bytes,
                &plaintext.headers,
                secret.expose_secret(),
                endpoint.hmac_header.as_deref(),
            )
            .is_err(),
            None => requires_hmac(&routine),
        };
        if rejected {
            let received_at = delivery.received_at;
            self.store
                .record_delivery(
                    &delivery_id,
                    &endpoint.routine_id,
                    &route_id,
                    &endpoint.bot_id,
                    &format!("rejected:{delivery_id}"),
                    "rejected_hmac",
                    received_at,
                    Some(now_ms),
                    None,
                    None,
                    false,
                    now_ms,
                )
                .await?;

            return Ok(WebhookReceipt {
                outcome: WebhookOutcome::RejectedHmac,
                routine_id: Some(routine.id),
                turn_id: None,
                coalesced_count: None,
            });
        }

        // 4. Deduplicate retries (across idle exits AND full daemon restarts via bots.sqlite WAL).
        let dedup_key =
            extract_webhook_dedup_key(&delivery_id, &plaintext.headers, &raw_body_bytes);

        let existing = self
            .store
            .find_delivery_by_dedup_key(&endpoint.routine_id, &dedup_key)
            .await?;

        if existing.is_some() {
            return Ok(WebhookReceipt {
                outcome: WebhookOutcome::Duplicate,
                routine_id: Some(routine.id),
                turn_id: None,
                coalesced_count: None,
            });
        }

        let verified = endpoint.hmac_secret.is_some();
        // Only the signed body can identify an entity for a verified call.
        // Without an explicit identity, preserve independent deliveries.
        let entity_key = serde_json::from_slice::<serde_json::Value>(&raw_body_bytes)
            .ok()
            .and_then(|body| {
                let id = body.get("entityKey").or_else(|| body.get("id"))?;
                if !id.is_number() && id.as_str().is_none_or(|text| text.trim().is_empty()) {
                    return None;
                }
                let key = serde_json::json!([body.get("source"), id]).to_string();
                Some(crate::crypto::sha256_hex(key.as_bytes()))
            })
            .unwrap_or_else(|| format!("delivery:{delivery_id}"));
        let payload = if verified {
            serde_json::json!({"body": raw_body_text})
        } else {
            serde_json::json!({
                "method": plaintext.method,
                "path": "/wh/redacted",
                "headers": plaintext.headers,
                "query": plaintext.query,
                "body": raw_body_text,
            })
        }
        .to_string();

        // 5. Coalesce if the Bot is paused.
        let bot_active = self.is_bot_active(&endpoint.bot_id).await?;
        if !bot_active {
            let received_at = delivery.received_at;
            let count = self
                .store
                .coalesce_queued_delivery(
                    &delivery_id,
                    &endpoint.routine_id,
                    &route_id,
                    &endpoint.bot_id,
                    &dedup_key,
                    &entity_key,
                    received_at,
                    payload,
                    verified,
                    now_ms,
                )
                .await?;

            return Ok(WebhookReceipt {
                outcome: WebhookOutcome::Coalesced,
                routine_id: Some(routine.id),
                turn_id: None,
                coalesced_count: Some(count),
            });
        }

        // 6. Persist as `queued` first, then execute and atomically commit hit + `processed`.

        let received_at = delivery.received_at;
        self.store
            .record_delivery(
                &delivery_id,
                &endpoint.routine_id,
                &route_id,
                &endpoint.bot_id,
                &dedup_key,
                "queued",
                received_at,
                None,
                Some(payload.clone()),
                Some(entity_key),
                verified,
                now_ms,
            )
            .await?;

        let run_result = self
            .execute_routine_hit(
                &routine,
                if verified {
                    "Called by another service"
                } else {
                    "Called without a signature"
                }
                .to_owned(),
                &endpoint.bot_id,
                payload,
                format!("rtn_wh_{delivery_id}").parse()?,
                Some(verified),
                now_ms,
                Patch::Keep,
                Some(delivery_id),
            )
            .await?;

        Ok(WebhookReceipt {
            outcome: WebhookOutcome::Processed,
            routine_id: Some(routine.id),
            turn_id: match run_result {
                RunResult::Executed(hit) => Some(hit.turn_id),
                RunResult::Paused | RunResult::Duplicate | RunResult::NoWebhookCall => None,
            },
            coalesced_count: None,
        })
    }

    pub(super) async fn set_bot_routine_mute(
        &self,
        bot_id: &BotId,
        muted: bool,
    ) -> Result<bool, RoutineError> {
        let notifications_muted = self
            .store
            .set_bot_muted(bot_id, muted, self.now_ms())
            .await?;
        self.notify_changed();
        Ok(notifications_muted)
    }

    pub(super) fn claim_proposal_webhook_url(
        &self,
        card_id: &DecisionCardId,
    ) -> Option<(String, RoutineId)> {
        self.pending_proposal_urls.lock_unpoisoned().remove(card_id)
    }

    pub async fn deliver_relay_webhook_json(
        &self,
        raw_json: &str,
    ) -> Result<RelayDelivery, RoutineError> {
        let _lease = self.activity.acquire_lease();
        let delivery_json: SealedWebhookDeliveryJson =
            serde_json::from_str(raw_json).map_err(RoutineError::InvalidDelivery)?;
        let delivery_id = delivery_json.delivery_id.clone();
        let res = self.ingest_sealed_webhook(delivery_json).await?;
        let next_wake = self.refresh_next_wake().await;
        Ok(RelayDelivery {
            ack: true,
            outcome: res.outcome,
            delivery_id,
            next_wake_at_ms: next_wake,
        })
    }

    /// Synchronizes unregistered webhook routes to the linked Service and drains the HTTP
    /// fallback mailbox (`GET /v1/environments/:id/webhooks` + `ack`).
    pub async fn sync_relay_webhooks(&self) -> Result<RelaySync, RoutineError> {
        let _lease = self.activity.acquire_lease();
        let now_ms = self.now_ms();

        // 1. Register any locally persisted webhook routes not yet registered on Relay/Service.

        let unregistered = self.store.list_unregistered_webhook_endpoints().await?;

        let mut routes_synced = 0usize;
        for ep in unregistered {
            let ok = self
                .relay
                .register_route(
                    ep.route_id.clone(),
                    ep.bot_id.clone(),
                    ep.environment_id.clone(),
                    ep.ingress_public_key.clone(),
                    ep.token_hash.clone(),
                )
                .await;
            if ok {
                let route_id = ep.route_id.clone();
                let _ = self
                    .store
                    .set_webhook_relay_registered(&route_id, true, now_ms)
                    .await;
                routes_synced += 1;
            }
        }

        // 2. Drain HTTP fallback mailbox and ACK processed/deduplicated deliveries.
        let pending = self.relay.list_pending_mailbox().await;
        let mut deliveries_processed = 0usize;
        for delivery in pending {
            let delivery_id = delivery.delivery_id.clone();
            if self.ingest_sealed_webhook(delivery).await.is_ok() {
                let _ = self.relay.ack_delivery(&delivery_id).await;
                deliveries_processed += 1;
            }
        }

        let next_wake = self.refresh_next_wake().await;
        Ok(RelaySync {
            routes_synced: routes_synced as u64,
            deliveries_processed: deliveries_processed as u64,
            next_wake_at_ms: next_wake,
        })
    }

    pub(super) async fn flush_queued_deliveries(&self, now_ms: i64) {
        let Ok(queued) = self.store.list_queued_deliveries(None).await else {
            return;
        };
        for item in queued {
            if now_ms - item.received_at > WEBHOOK_DELIVERY_MAX_AGE_MS {
                let _ = self
                    .store
                    .mark_delivery_status(&item.delivery_id, "expired", now_ms)
                    .await;
                continue;
            }

            let Ok(Some(routine)) = self.store.get_routine(&item.routine_id).await else {
                continue;
            };
            if !routine.enabled || !matches!(routine.trigger, crate::RoutineTrigger::Webhook(_)) {
                continue;
            }
            if !self.is_bot_active(&routine.bot_id).await.unwrap_or(false) {
                continue;
            }
            let summary = if item.coalesced_count > 1 {
                format!(
                    "Inbound webhook ({} coalesced deliveries)",
                    item.coalesced_count
                )
            } else {
                "Inbound webhook (POST)".to_owned()
            };
            let Ok(operation_id) = format!("rtn_wh_{}", item.delivery_id).parse() else {
                continue;
            };
            let _ = self
                .execute_routine_hit(
                    &routine,
                    summary,
                    &routine.bot_id,
                    item.payload_summary.unwrap_or_default(),
                    operation_id,
                    Some(item.webhook_verified),
                    now_ms,
                    Patch::Keep,
                    Some(item.delivery_id),
                )
                .await;
        }
    }
}
