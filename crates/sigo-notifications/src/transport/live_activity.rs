use crate::ids::{DoneTurnKey, InstallationId};
use sigo_types::id::DeviceId;
use std::collections::HashSet;
use std::time::Duration;

use serde_json::{Map, Value, json};
use sigo_host_core::sha256_hex;
use sigo_inbox::{InboxEntry, InboxGroup, compare_inbox_entries};
use sigo_service_client::push::{
    GatewayHttpReply, HttpMethod, push_credential_path, push_gateway_path,
};
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;
use url::Url;
use zeroize::Zeroizing;

use super::{
    BotLiveActivitySummary, CredentialReport, LIVE_ACTIVITY_HEARTBEAT_MS,
    MAX_LIVE_ACTIVITY_INSTALLATIONS, PushTransport, ReportedState,
};
use crate::crypto::{
    LiveActivityBotSummary, LiveActivityFront, MAX_FRONT_PLAINTEXT_BYTES, done_turn_key,
    fit_live_activity_front, format_bot_live_activity_text, live_activity_associated_data,
    seal_with,
};

/// Local calendar date `"YYYY-M-D"` matching JS `localDay(now)`.
pub(super) fn local_day(now_ms: u64) -> String {
    #[cfg(unix)]
    if let Some(date) = unix_ms(now_ms).and_then(sigo_platform::local_time::local_date) {
        return format!("{}-{}-{}", date.year, date.month, date.day);
    }
    let days = now_ms / 86_400_000;
    format!("utc-{days}")
}

/// Next local midnight in UNIX milliseconds matching JS `nextMidnight(now)`.
pub(super) fn next_midnight_ms(now_ms: u64) -> u64 {
    #[cfg(unix)]
    if let Some(midnight) = unix_ms(now_ms).and_then(sigo_platform::local_time::next_local_midnight)
    {
        return midnight.0.unsigned_abs();
    }
    let day_ms = 86_400_000u64;
    ((now_ms / day_ms) + 1).saturating_mul(day_ms)
}

#[cfg(unix)]
fn unix_ms(ms: u64) -> Option<UnixMs> {
    i64::try_from(ms).ok().map(UnixMs)
}

impl PushTransport {
    /// Reports Live Activity counts and per-installation sealed front items to the linked gateway
    /// and/or credentialed official gateways. Unchanged payloads only re-report on heartbeat.
    pub(crate) async fn report_live_activity(
        &self,
        entries: &[InboxEntry],
        trusted: &HashSet<DeviceId>,
        bot_summary: Option<&BotLiveActivitySummary>,
    ) {
        if self.config.direct_expo || !self.store.db_exists() {
            return;
        }
        let linked = self.linked_gateway().await;
        let active_gw = self.active_linked_gateway().await;
        if linked.is_none() {
            return;
        }

        let now = self.store.now_ms();
        let visible: Vec<&InboxEntry> = entries.iter().filter(|e| !e.mark.muted).collect();
        let today = local_day(now);
        let done_keys: Vec<DoneTurnKey> = visible
            .iter()
            .filter(|e| e.state == Some(sigo_inbox::AgentState::Done))
            .map(|e| done_turn_key(&e.reference, e.created_at, e.turn))
            .collect();
        let done_today = self.store.record_done_turns_and_count(&today, &done_keys);

        let mut waiting: Vec<&InboxEntry> = visible
            .iter()
            .copied()
            .filter(|e| e.group == InboxGroup::Attention && e.mark.snoozed_until.is_none())
            .collect();
        waiting.sort_by(|a, b| compare_inbox_entries(a, b));

        let bot_running = bot_summary.map_or(0, |b| b.running);
        let bot_waiting = bot_summary.map_or(0, |b| b.waiting);
        let has_bots = bot_running > 0 || bot_waiting > 0;
        let working_count = visible
            .iter()
            .filter(|e| e.group == InboxGroup::Active)
            .count();
        let working_count = u32::try_from(working_count).unwrap_or(u32::MAX);

        let counts = json!({
            "waiting": u32::try_from(waiting.len()).unwrap_or(u32::MAX).saturating_add(bot_waiting).min(9999),
            "working": working_count.saturating_add(bot_running).min(9999),
            "doneToday": done_today.min(9999),
        });

        let first = waiting.first().copied();
        let base_front = if let Some(entry) = first {
            Some(LiveActivityFront {
                title: entry.title.clone(),
                message: entry.message.clone(),
                bots: has_bots.then_some(LiveActivityBotSummary {
                    running: bot_running,
                    waiting: bot_waiting,
                }),
            })
        } else if has_bots {
            Some(LiveActivityFront {
                title: bot_summary
                    .and_then(|b| b.front_title.clone())
                    .unwrap_or_else(|| "Bots".to_owned()),
                message: Some(
                    bot_summary
                        .and_then(|b| b.front_message.clone())
                        .unwrap_or_else(|| format_bot_live_activity_text(bot_running, bot_waiting)),
                ),
                bots: Some(LiveActivityBotSummary {
                    running: bot_running,
                    waiting: bot_waiting,
                }),
            })
        } else {
            None
        };
        let front = base_front.map(|f| fit_live_activity_front(f, MAX_FRONT_PLAINTEXT_BYTES));
        let front_since = first
            .and_then(|e| e.since)
            .or_else(|| {
                bot_summary
                    .and_then(|b| b.front_since)
                    .map(|at| u64::try_from(at.0.max(0)).unwrap_or(0))
            })
            .unwrap_or(if has_bots { now } else { 0 });

        let keys = self
            .store
            .list_live_activity_keys(trusted, MAX_LIVE_ACTIVITY_INSTALLATIONS);

        let build_report = |only_installation: Option<&InstallationId>| -> Value {
            let front_val = match &front {
                Some(f) => {
                    let front_json = serde_json::to_string(f).unwrap_or_default();
                    let mut sealed_map = Map::new();
                    for row in &keys {
                        if let Some(only) = only_installation
                            && &row.installation != only
                        {
                            continue;
                        }
                        if let Ok(ct) = seal_with(
                            row.key.expose_secret(),
                            &live_activity_associated_data(&row.installation),
                            &front_json,
                        ) {
                            sealed_map
                                .insert(row.installation.as_str().to_owned(), Value::String(ct));
                        }
                    }
                    json!({ "since": front_since, "sealed": Value::Object(sealed_map) })
                }
                None => Value::Null,
            };
            json!({ "counts": counts, "front": front_val })
        };

        let base_sig =
            serde_json::to_string(&json!([counts, front_since, front])).unwrap_or_default();

        // Credentialed Live Activity reports (one per credentialed phone).
        for row in &keys {
            let Some((gateway, credential)) = self.credential_route(&row.device, &row.registration)
            else {
                continue;
            };
            let gw_origin = gateway.origin().ascii_serialization();
            let credential_digest = sha256_hex(credential.expose_secret().as_bytes());
            let own_sig = format!("{base_sig}\n{}", row.installation.as_str());
            let skip = {
                let mem = self.memory.lock_unpoisoned();
                mem.credential_live_activity
                    .get(&credential_digest)
                    .map(|report| &report.state)
                    .is_some_and(|r| {
                        r.origin == gw_origin
                            && r.signature == own_sig
                            && now.saturating_sub(r.at) < LIVE_ACTIVITY_HEARTBEAT_MS
                    })
            };
            if skip {
                continue;
            }
            let body = build_report(Some(&row.installation));
            let path = push_credential_path(Some("live-activity"));
            let ok = matches!(
                self.call_credential(
                    &gateway,
                    credential.expose_secret(),
                    HttpMethod::PUT,
                    &path,
                    Some(&body),
                    None
                )
                .await,
                Ok(GatewayHttpReply::Ok(_))
            );
            let mut mem = self.memory.lock_unpoisoned();
            if ok {
                mem.credential_live_activity.insert(
                    credential_digest,
                    CredentialReport {
                        credential,
                        state: ReportedState {
                            origin: gw_origin,
                            signature: own_sig,
                            at: now,
                        },
                    },
                );
            } else {
                mem.credential_live_activity.remove(&credential_digest);
            }
        }

        // Linked Service gateway Live Activity report.
        let Some(gw) = active_gw else {
            return;
        };
        let service_origin = gw.service.origin().ascii_serialization();
        let keys_sig: Vec<(&str, &str, &str, &str)> = keys
            .iter()
            .map(|k| {
                (
                    k.device.as_str(),
                    k.installation.as_str(),
                    k.key.expose_secret(),
                    k.registration.as_str(),
                )
            })
            .collect();
        // Keep only a digest, because the signature input includes the display keys.
        let full_sig = sha256_hex(
            Zeroizing::new(
                serde_json::to_string(&(&counts, front_since, &front, &keys_sig))
                    .unwrap_or_default(),
            )
            .as_bytes(),
        );
        let skip = {
            let mem = self.memory.lock_unpoisoned();
            mem.live_activity_reported.as_ref().is_some_and(|r| {
                r.origin == service_origin
                    && r.signature == full_sig
                    && now.saturating_sub(r.at) < LIVE_ACTIVITY_HEARTBEAT_MS
            })
        };
        if skip {
            return;
        }
        let body = build_report(None);
        let path = push_gateway_path(gw.environment_id.as_str(), &["live-activity"]);
        let ok = matches!(
            self.call_gateway(&gw, None, HttpMethod::PUT, &path, Some(&body), None)
                .await,
            Ok(GatewayHttpReply::Ok(_))
        );
        let mut mem = self.memory.lock_unpoisoned();
        mem.live_activity_reported = ok.then_some(ReportedState {
            origin: service_origin,
            signature: full_sig,
            at: now,
        });
    }

    /// Earliest Live Activity heartbeat timestamp (if any Live Activity report is active).
    pub(crate) fn next_live_activity_wake_ms(&self) -> Option<u64> {
        let mem = self.memory.lock_unpoisoned();
        let mut next: Option<u64> = None;
        if let Some(ref reported) = mem.live_activity_reported {
            let at = reported.at.saturating_add(LIVE_ACTIVITY_HEARTBEAT_MS);
            next = Some(next.map_or(at, |prev| prev.min(at)));
        }
        for reported in mem.credential_live_activity.values() {
            let at = reported.state.at.saturating_add(LIVE_ACTIVITY_HEARTBEAT_MS);
            next = Some(next.map_or(at, |prev| prev.min(at)));
        }
        next.map(|heartbeat| heartbeat.min(next_midnight_ms(self.store.now_ms())))
    }

    /// Clears Live Activity reports from gateways on daemon shutdown (best-effort, 2 s timeout).
    pub(crate) async fn retire_live_activity(&self) {
        let (service_reported, cred_reported) = {
            let mut mem = self.memory.lock_unpoisoned();
            (
                mem.live_activity_reported.take(),
                std::mem::take(&mut mem.credential_live_activity),
            )
        };
        let timeout = Some(Duration::from_secs(2));
        for CredentialReport { credential, state } in cred_reported.into_values() {
            if let Ok(gateway) = Url::parse(&state.origin) {
                let path = push_credential_path(Some("live-activity"));
                let Ok(http) = self.http() else {
                    continue;
                };
                let _ = http
                    .request_gateway_credential(
                        &gateway,
                        credential.expose_secret(),
                        HttpMethod::DELETE,
                        &path,
                        None,
                        timeout,
                    )
                    .await;
            }
        }
        if let Some(state) = service_reported
            && let Some(gw) = self.linked_gateway().await
            && let Ok(service_url) = Url::parse(&state.origin)
        {
            let path = push_gateway_path(gw.environment_id.as_str(), &["live-activity"]);
            let _ = self
                .call_gateway(
                    &gw,
                    Some(&service_url),
                    HttpMethod::DELETE,
                    &path,
                    None,
                    timeout,
                )
                .await;
        }
    }
}
