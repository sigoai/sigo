use super::*;
use sigo_types::patch::Patch;

impl RoutinesServiceState {
    #[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
    pub async fn ingest_sealed_webhook(
        &self,
        req: IngestSealedWebhookRequest,
    ) -> Result<IngestSealedWebhookResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let delivery = req
            .delivery
            .ok_or_else(|| invalid_request("delivery is required."))?;
        if !is_uuid_lower(&delivery.delivery_id)
            || !is_uuid_lower(&delivery.route_id)
            || !is_valid_bot_id(&delivery.bot_id)
            || delivery.received_at < 0
        {
            return Err(invalid_request("Invalid sealed webhook delivery."));
        }
        let sealed_box = delivery
            .r#box
            .ok_or_else(|| invalid_request("delivery.box is required."))?;
        if sealed_box.version != 1 || sealed_box.epk.len() != 43 || sealed_box.ciphertext.len() < 22
        {
            return Err(invalid_request("Invalid sealed webhook box."));
        }

        let now_ms = self.now_ms();
        let store = self.store.clone();
        let route_id = delivery.route_id.clone();
        let endpoint =
            tokio::task::spawn_blocking(move || store.get_webhook_endpoint_by_route_id(&route_id))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;

        let Some(endpoint) = endpoint else {
            return Ok(IngestSealedWebhookResponse {
                outcome: "ignored".to_owned(),
                ack: true,
                routine_id: String::new(),
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        };

        let store = self.store.clone();
        let rid = endpoint.routine_id.clone();
        let routine = tokio::task::spawn_blocking(move || store.get_routine(&rid))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

        let Some(routine) = routine.filter(|r| r.enabled) else {
            return Ok(IngestSealedWebhookResponse {
                outcome: "ignored".to_owned(),
                ack: true,
                routine_id: endpoint.routine_id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        };

        // 1. Expire deliveries older than 5 minutes before triggering work.
        if now_ms - delivery.received_at > WEBHOOK_DELIVERY_MAX_AGE_MS {
            let store = self.store.clone();
            let delivery_id = delivery.delivery_id.clone();
            let routine_id = routine.id.clone();
            let route_id = delivery.route_id.clone();
            let bot_id = routine.bot_id.clone();
            let received_at = delivery.received_at;
            tokio::task::spawn_blocking(move || {
                store.record_delivery(
                    &delivery_id,
                    &routine_id,
                    &route_id,
                    &bot_id,
                    &format!("expired:{delivery_id}"),
                    "expired",
                    received_at,
                    Some(now_ms),
                    None,
                    None,
                    now_ms,
                )
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

            return Ok(IngestSealedWebhookResponse {
                outcome: "expired".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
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
            return Ok(IngestSealedWebhookResponse {
                outcome: "rejected_hmac".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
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
            let store = self.store.clone();
            let delivery_id = delivery.delivery_id.clone();
            let routine_id = routine.id.clone();
            let route_id = delivery.route_id.clone();
            let bot_id = routine.bot_id.clone();
            let received_at = delivery.received_at;
            tokio::task::spawn_blocking(move || {
                store.record_delivery(
                    &delivery_id,
                    &routine_id,
                    &route_id,
                    &bot_id,
                    &format!("rejected:{delivery_id}"),
                    "rejected_hmac",
                    received_at,
                    Some(now_ms),
                    None,
                    None,
                    now_ms,
                )
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

            return Ok(IngestSealedWebhookResponse {
                outcome: "rejected_hmac".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        }

        // 4. Deduplicate retries (across idle exits AND full daemon restarts via bots.sqlite WAL).
        let dedup_key =
            extract_webhook_dedup_key(&delivery.delivery_id, &plaintext.headers, &raw_body_bytes);
        let store = self.store.clone();
        let rid_check = routine.id.clone();
        let dk_check = dedup_key.clone();
        let existing = tokio::task::spawn_blocking(move || {
            store.find_delivery_by_dedup_key(&rid_check, &dk_check)
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        if existing.is_some() {
            return Ok(IngestSealedWebhookResponse {
                outcome: "duplicate".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: false,
                coalesced_count: 0,
            });
        }

        let entity_key = format!("routine:{}", routine.id);
        let truncated_body: String = raw_body_text.chars().take(4_000).collect();
        let compact_summary = serde_json::json!({
            "method": plaintext.method,
            "path": "/wh/redacted",
            "headers": plaintext.headers,
            "body": truncated_body,
        })
        .to_string();

        // 5. Coalesce if the Bot is paused.
        let bot_active = self.is_bot_active(&routine.bot_id).await?;
        if !bot_active {
            let store = self.store.clone();
            let delivery_id = delivery.delivery_id.clone();
            let routine_id = routine.id.clone();
            let route_id = delivery.route_id.clone();
            let bot_id = routine.bot_id.clone();
            let dk = dedup_key.clone();
            let ek = entity_key.clone();
            let received_at = delivery.received_at;
            let count = tokio::task::spawn_blocking(move || {
                store.coalesce_queued_delivery(
                    &delivery_id,
                    &routine_id,
                    &route_id,
                    &bot_id,
                    &dk,
                    &ek,
                    received_at,
                    compact_summary,
                    now_ms,
                )
            })
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;

            return Ok(IngestSealedWebhookResponse {
                outcome: "coalesced".to_owned(),
                ack: true,
                routine_id: routine.id,
                turn_id: String::new(),
                has_coalesced_count: true,
                coalesced_count: count,
            });
        }

        // 6. Persist as `queued` first, then execute and atomically commit output + `processed`.
        let store = self.store.clone();
        let delivery_id = delivery.delivery_id.clone();
        let routine_id = routine.id.clone();
        let route_id = delivery.route_id.clone();
        let bot_id = routine.bot_id.clone();
        let dk = dedup_key.clone();
        let ek = entity_key.clone();
        let received_at = delivery.received_at;
        let summary_clone = compact_summary.clone();
        tokio::task::spawn_blocking(move || {
            store.record_delivery(
                &delivery_id,
                &routine_id,
                &route_id,
                &bot_id,
                &dk,
                "queued",
                received_at,
                None,
                Some(summary_clone),
                Some(ek),
                now_ms,
            )
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let run_result = self
            .execute_routine_hit(
                &routine,
                format!("Inbound webhook ({})", plaintext.method),
                compact_summary,
                format!("rtn_wh_{}", delivery.delivery_id),
                true,
                now_ms,
                Patch::Keep,
                Some(delivery.delivery_id.clone()),
            )
            .await?;

        Ok(IngestSealedWebhookResponse {
            outcome: if run_result.queued {
                "coalesced".to_owned()
            } else {
                "processed".to_owned()
            },
            ack: true,
            routine_id: routine.id,
            turn_id: run_result.turn_id,
            has_coalesced_count: false,
            coalesced_count: 0,
        })
    }

    pub fn set_bot_routine_mute(
        &self,
        req: SetBotRoutineMuteRequest,
    ) -> Result<SetBotRoutineMuteResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let notifications_muted = self
            .store
            .set_bot_muted(&req.bot_id, req.muted, self.now_ms())
            .map_err(internal_err)?;
        self.notify_changed();
        Ok(SetBotRoutineMuteResponse {
            bot_id: req.bot_id,
            notifications_muted,
        })
    }

    pub fn claim_proposal_webhook_url(
        &self,
        req: &ClaimProposalWebhookUrlRequest,
    ) -> Result<ClaimProposalWebhookUrlResponse, Trailer> {
        if req.card_id.is_empty() || req.card_id.len() > 128 {
            return Err(invalid_request("Invalid cardId."));
        }
        let entry = self
            .pending_proposal_urls
            .lock_unpoisoned()
            .remove(&req.card_id);
        match entry {
            Some((url, routine_id)) => Ok(ClaimProposalWebhookUrlResponse {
                has_one_time_webhook_url: true,
                one_time_webhook_url: url,
                has_routine_id: true,
                routine_id,
            }),
            None => Ok(ClaimProposalWebhookUrlResponse {
                has_one_time_webhook_url: false,
                one_time_webhook_url: String::new(),
                has_routine_id: false,
                routine_id: String::new(),
            }),
        }
    }

    pub async fn deliver_relay_webhook_json(
        &self,
        raw_json: &str,
    ) -> Result<WebhookDeliverResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let delivery_json: SealedWebhookDeliveryJson =
            serde_json::from_str(raw_json).map_err(|err| {
                invalid_request(format!("Invalid Relay webhook delivery JSON: {err}"))
            })?;
        let delivery_id = delivery_json.delivery_id.clone();
        let res = self
            .ingest_sealed_webhook(IngestSealedWebhookRequest {
                delivery: Some(delivery_json_to_proto(delivery_json)),
            })
            .await?;
        let next_wake = self.refresh_next_wake();
        Ok(WebhookDeliverResponse {
            ack: res.ack,
            outcome: res.outcome,
            delivery_id,
            next_wake_at_ms: next_wake,
        })
    }

    /// Synchronizes unregistered webhook routes to the linked Service and drains the HTTP
    /// fallback mailbox (`GET /v1/environments/:id/webhooks` + `ack`).
    pub async fn sync_relay_webhooks(&self) -> Result<RelaySyncResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let now_ms = self.now_ms();

        // 1. Register any locally persisted webhook routes not yet registered on Relay/Service.
        let store = self.store.clone();
        let unregistered =
            tokio::task::spawn_blocking(move || store.list_unregistered_webhook_endpoints())
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;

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
                let store = self.store.clone();
                let route_id = ep.route_id.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    store.set_webhook_relay_registered(&route_id, true, now_ms)
                })
                .await;
                routes_synced += 1;
            }
        }

        // 2. Drain HTTP fallback mailbox and ACK processed/deduplicated deliveries.
        let pending = self.relay.list_pending_mailbox().await;
        let mut deliveries_processed = 0usize;
        for delivery in pending {
            let delivery_id = delivery.delivery_id.clone();
            if let Ok(res) = self
                .ingest_sealed_webhook(IngestSealedWebhookRequest {
                    delivery: Some(delivery_json_to_proto(delivery)),
                })
                .await
            {
                if res.ack {
                    let _ = self.relay.ack_delivery(&delivery_id).await;
                }
                deliveries_processed += 1;
            }
        }

        let next_wake = self.refresh_next_wake();
        Ok(RelaySyncResponse {
            routes_synced: routes_synced as u64,
            deliveries_processed: deliveries_processed as u64,
            next_wake_at_ms: next_wake,
        })
    }

    pub(super) async fn flush_queued_deliveries(&self, now_ms: i64) {
        let store = self.store.clone();
        let Ok(Ok(queued)) =
            tokio::task::spawn_blocking(move || store.list_queued_deliveries(None)).await
        else {
            return;
        };
        for item in queued {
            if now_ms - item.received_at > WEBHOOK_DELIVERY_MAX_AGE_MS {
                let store = self.store.clone();
                let did = item.delivery_id.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    store.mark_delivery_status(&did, "expired", now_ms)
                })
                .await;
                continue;
            }
            let store = self.store.clone();
            let rid = item.routine_id.clone();
            let Ok(Ok(Some(routine))) =
                tokio::task::spawn_blocking(move || store.get_routine(&rid)).await
            else {
                continue;
            };
            if !routine.enabled {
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
            let _ = self
                .execute_routine_hit(
                    &routine,
                    summary,
                    item.payload_summary.unwrap_or_default(),
                    format!("rtn_wh_{}", item.delivery_id),
                    true,
                    now_ms,
                    Patch::Keep,
                    Some(item.delivery_id),
                )
                .await;
        }
    }
}
