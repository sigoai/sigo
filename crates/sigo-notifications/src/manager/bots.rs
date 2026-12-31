//! Bot DecisionCard push delivery, Live Activity counts, and "Handled elsewhere" withdrawals.

use sigo_types::id::DeviceId;
use std::collections::HashSet;

use crate::ids::{AlertKey, DeliveryId, ForwardId};

use super::NotificationsManager;
use crate::bot_push::BotPushAlert;
use crate::crypto::{
    BotPushCategory, BotPushTarget, MAX_PUSH_PLAINTEXT_BYTES, PUSH_TTL_SECONDS, PushContent,
    PushContentState, bot_collapse_of, bot_thread_of, build_push_message, fit_push_content,
    seal_push_content,
};
use crate::ports::BotPushSnapshotPort;
use crate::store::DeliveryState;

impl NotificationsManager {
    pub(super) async fn withdraw_handled_bots(
        &self,
        bot_source: &dyn BotPushSnapshotPort,
        trusted: &HashSet<DeviceId>,
    ) {
        let active_keys: HashSet<AlertKey> = bot_source
            .list_alerts()
            .into_iter()
            .filter(|a| !a.resolved)
            .map(|a| a.key)
            .collect();
        let cutoff = self.now_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        let rows = self.inner.store.list_withdrawable_bots(cutoff);
        let badge = u32::try_from(active_keys.len()).unwrap_or(u32::MAX);
        for row in rows {
            if active_keys.contains(&row.request_key) {
                continue;
            }
            self.inner.store.mark_bot_replaced(&row.id, self.now_ms());
            if !trusted.contains(&row.recipient.device) {
                continue;
            }
            let Ok(target) = serde_json::from_str::<BotPushTarget>(&row.request_json) else {
                continue;
            };
            if target.category == BotPushCategory::Pairing {
                continue;
            }
            let content = fit_push_content(
                PushContent {
                    delivery_id: row.id.clone(),
                    state: PushContentState::Handled,
                    title: target.bot_name.clone(),
                    message: None,
                    tail: Vec::new(),
                    thread: bot_thread_of(&target.environment_id, &target.bot_id),
                    request: None,
                    terminal: None,
                    collapse: Some(bot_collapse_of(&row.request_key)),
                    bot: Some(target),
                },
                MAX_PUSH_PLAINTEXT_BYTES,
            );
            let Ok(envelope) = seal_push_content(
                &row.recipient.registration,
                row.recipient.encryption_key.expose_secret(),
                &content,
            ) else {
                continue;
            };
            let msg = build_push_message(
                row.recipient.token.expose_secret(),
                row.recipient.platform,
                &envelope,
                &content,
                badge,
            );
            let forward_id = ForwardId::withdrawal();
            let _ = self
                .inner
                .transport
                .deliver(&row.recipient, &msg, &forward_id)
                .await;
        }
    }

    pub(super) async fn send_pending_bots(
        &self,
        bot_source: &dyn BotPushSnapshotPort,
        trusted: &HashSet<DeviceId>,
    ) -> bool {
        let recipients = self.inner.store.list_recipients(trusted);
        if recipients.is_empty() {
            return false;
        }
        let active_alerts: Vec<BotPushAlert> = bot_source
            .list_alerts()
            .into_iter()
            .filter(|a| !a.resolved)
            .collect();
        if active_alerts.is_empty() {
            return false;
        }
        let badge = u32::try_from(active_alerts.len()).unwrap_or(u32::MAX);
        let mut sent_count = 0usize;
        for alert in active_alerts {
            let options =
                if alert.category == BotPushCategory::Question && !alert.options.is_empty() {
                    Some(alert.options.into_iter().take(3).collect())
                } else {
                    None
                };
            let target = BotPushTarget {
                environment_id: alert.environment_id.clone(),
                bot_id: alert.bot_id.clone(),
                bot_name: alert.bot_name.clone(),
                conversation_id: alert.conversation_id.clone(),
                card_id: alert.card_id.clone(),
                card_version: alert.card_version,
                task_id: alert.task_id.clone(),
                task_number: alert.task_number,
                category: alert.category,
                options,
            };
            let target_json = serde_json::to_string(&target).unwrap_or_default();
            let alert_tag = format!("bot:{}", alert.category.as_str());
            let now = self.now_ms();
            for recipient in &recipients {
                let id = DeliveryId::generate();
                let reserved = self.inner.store.reserve_delivery(
                    &id,
                    &recipient.device,
                    &alert.key,
                    &target_json,
                    DeliveryState::Pending,
                    recipient.token.expose_secret(),
                    now,
                    &alert_tag,
                    None,
                );
                if !reserved {
                    continue;
                }
                let content = fit_push_content(
                    PushContent {
                        delivery_id: id.clone(),
                        state: if alert.category == BotPushCategory::Error {
                            PushContentState::Error
                        } else {
                            PushContentState::Blocked
                        },
                        title: alert.title.clone(),
                        message: Some(alert.message.clone()),
                        tail: alert.tail.clone(),
                        thread: bot_thread_of(&alert.environment_id, &alert.bot_id),
                        request: None,
                        terminal: None,
                        collapse: Some(bot_collapse_of(&alert.key)),
                        bot: Some(target.clone()),
                    },
                    MAX_PUSH_PLAINTEXT_BYTES,
                );
                let _ = self
                    .inner
                    .transport
                    .send_alert(recipient, &id, &content, badge)
                    .await;
                sent_count += 1;
            }
            if sent_count >= 20 {
                return true;
            }
        }
        false
    }
}
