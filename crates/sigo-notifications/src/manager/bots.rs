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

/// How long a device that shows the conversation may take to say that the answer was read.
const REPLY_WAITS_MS: u64 = 10_000;

fn reply_due(alert: &BotPushAlert) -> u64 {
    let answered_at = u64::try_from(alert.created_at.0).unwrap_or(0);
    answered_at.saturating_add(REPLY_WAITS_MS)
}

/// An answer does not wait for the person, so it does not count.
fn badge_of<'a>(alerts: impl Iterator<Item = &'a BotPushAlert>) -> u32 {
    let waiting = alerts.filter(|alert| alert.category != BotPushCategory::Reply);
    u32::try_from(waiting.count()).unwrap_or(u32::MAX)
}

impl NotificationsManager {
    /// When the next answer that nobody has read yet is sent. `since` is when the last pass began: one
    /// that came due while it ran may have been left out.
    pub(super) fn next_reply_due(bot_source: &dyn BotPushSnapshotPort, since: u64) -> Option<u64> {
        let alerts = bot_source.list_alerts().into_iter();
        alerts
            .filter(|alert| alert.category == BotPushCategory::Reply && !alert.resolved)
            .map(|alert| reply_due(&alert))
            .filter(|due| *due > since)
            .min()
    }

    pub(super) async fn withdraw_handled_bots(
        &self,
        bot_source: &dyn BotPushSnapshotPort,
        trusted: &HashSet<DeviceId>,
    ) {
        let mut active_alerts = bot_source.list_alerts();
        active_alerts.retain(|alert| !alert.resolved);
        let badge = badge_of(active_alerts.iter());
        let active_keys: HashSet<AlertKey> =
            active_alerts.into_iter().map(|alert| alert.key).collect();
        let cutoff = self.now_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        let rows = self.inner.store.list_withdrawable_bots(cutoff);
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
        let badge = badge_of(active_alerts.iter());
        let present = !self.inner.inbox.is_away();
        let mut sent_count = 0usize;
        for alert in active_alerts {
            let now = self.now_ms();
            let is_reply = alert.category == BotPushCategory::Reply;
            if is_reply && now < reply_due(&alert) {
                continue;
            }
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
            for recipient in &recipients {
                // Held back, not dropped: when the person leaves their computer, it can still be news.
                if is_reply
                    && ((present && recipient.done_only_when_away)
                        || alert.created_at < recipient.registered_at)
                {
                    continue;
                }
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
                        state: match alert.category {
                            BotPushCategory::Error => PushContentState::Error,
                            BotPushCategory::Reply => PushContentState::Done,
                            _ => PushContentState::Blocked,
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
