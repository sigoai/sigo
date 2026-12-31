//! Terminal alert delivery, badge counts, and "Handled elsewhere" withdrawals.

use sigo_types::id::DeviceId;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use crate::ids::{AlertKey, DeliveryId, ForwardId};
use sigo_inbox::{AgentState, InboxEntry, InboxRequest, ProjectedInbox};
use sigo_types::sync::MutexExt;

use super::{NotificationsManager, alerts_of, base_alert, is_withdrawn, serialize_target};
use crate::crypto::{
    MAX_PUSH_PLAINTEXT_BYTES, PUSH_PLACEHOLDER_TITLE, PUSH_TTL_SECONDS, PushAlertState,
    PushContent, PushContentState, TAIL_LINES, build_push_message, collapse_of, fit_push_content,
    reminder_key, seal_push_content, thread_of,
};
use crate::ports::TerminalPort;
use crate::store::{DeliveryState, OpenTarget};
use crate::transport::PushDeliveryError;

const TAIL_READ_TIMEOUT: Duration = Duration::from_secs(5);

/// Reads up to `max_lines` non-empty trailing screen lines from a live terminal in `herdr-core`.
pub(crate) async fn read_terminal_tail(
    terminals: &Arc<dyn TerminalPort>,
    entry: &InboxEntry,
) -> Vec<String> {
    tokio::time::timeout(
        TAIL_READ_TIMEOUT,
        terminals.read_tail(&entry.reference, TAIL_LINES),
    )
    .await
    .unwrap_or_default()
}

impl NotificationsManager {
    pub(super) fn badge_count_for(&self, entries: &[InboxEntry], device: &DeviceId) -> u32 {
        let mut active_groups: HashMap<AlertKey, Vec<AlertKey>> = HashMap::new();
        for entry in entries {
            if entry.state != Some(AgentState::Blocked)
                || entry.mark.read
                || entry.mark.muted
                || entry.mark.snoozed_until.is_some()
            {
                continue;
            }
            let Some(alert) = base_alert(entry) else {
                continue;
            };
            let mut own = vec![alert.key.clone()];
            if let Some(reminded_at) = entry.mark.reminded_at {
                own.push(reminder_key(&alert.key, reminded_at));
            }
            active_groups.insert(alert.key, own);
        }
        if active_groups.is_empty() {
            return 0;
        }
        let cutoff = self.now_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        let delivered = self.inner.store.unread_blocked_keys(device, cutoff);
        let count = active_groups
            .values()
            .filter(|own| own.iter().any(|k| delivered.contains(k)))
            .count();
        u32::try_from(count).unwrap_or(u32::MAX)
    }

    pub(super) async fn withdraw_handled(
        &self,
        entries: &[InboxEntry],
        projected: &ProjectedInbox,
        trusted: &HashSet<DeviceId>,
    ) {
        let cutoff = self.now_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        let rows = self.inner.store.list_withdrawable_blocked(cutoff);
        if rows.is_empty() {
            return;
        }
        let mut sent = HashSet::new();
        let mut should_wake = false;
        for row in rows {
            let Ok(request) = serde_json::from_str::<InboxRequest>(&row.request_json) else {
                continue;
            };
            if !is_withdrawn(&projected.resolve_request(&request)) {
                continue;
            }
            self.inner.store.mark_replaced(&row.id, self.now_ms());
            if !trusted.contains(&row.recipient.device) {
                continue;
            }
            let collapse = collapse_of(&request);
            let dedup = (row.recipient.device.clone(), collapse.clone());
            if !sent.insert(dedup) {
                continue;
            }
            let title = entries
                .iter()
                .find(|e| e.reference == request.reference)
                .map_or_else(|| PUSH_PLACEHOLDER_TITLE.to_owned(), |e| e.title.clone());
            let content = fit_push_content(
                PushContent {
                    delivery_id: row.id.clone(),
                    state: PushContentState::Handled,
                    title,
                    message: None,
                    tail: Vec::new(),
                    thread: thread_of(&request.reference),
                    request: Some(request.into()),
                    terminal: None,
                    collapse: Some(collapse),
                    bot: None,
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
            let badge = self.badge_count_for(entries, &row.recipient.device);
            let msg = build_push_message(
                row.recipient.token.expose_secret(),
                row.recipient.platform,
                &envelope,
                &content,
                badge,
            );
            let forward_id = ForwardId::withdrawal();
            if let Err(err) = self
                .inner
                .transport
                .deliver(&row.recipient, &msg, &forward_id)
                .await
                && matches!(err, PushDeliveryError::DeviceNotRegistered)
            {
                should_wake = true;
            }
        }
        if should_wake {
            self.inner.wake.notify_one();
        }
    }

    pub(super) async fn send_pending(
        &self,
        entries: &[InboxEntry],
        trusted: &HashSet<DeviceId>,
    ) -> bool {
        let recipients = self.inner.store.list_recipients(trusted);
        let mut sent_count = 0usize;
        let mut should_wake = false;

        for entry in entries {
            for alert in alerts_of(entry) {
                let in_baseline = {
                    let guard = self.inner.baseline.lock_unpoisoned();
                    guard.snapshot_baseline.contains(&alert.key)
                };
                if in_baseline {
                    continue;
                }

                let viewing = self
                    .inner
                    .terminals
                    .is_observed_by_device(&entry.reference)
                    .await;
                let present = alert.state == PushAlertState::Done && !self.inner.inbox.is_away();
                let now = self.now_ms();
                let target_json = serialize_target(&alert.target);
                let mut due = Vec::new();

                for recipient in &recipients {
                    let registered_at = u64::try_from(recipient.registered_at.0).unwrap_or(0);
                    if alert.state != PushAlertState::Blocked
                        && entry.since.unwrap_or(0) < registered_at
                    {
                        continue;
                    }
                    let quiet = viewing || (present && recipient.done_only_when_away);
                    let id = DeliveryId::generate();
                    let reserved = self.inner.store.reserve_delivery(
                        &id,
                        &recipient.device,
                        &alert.key,
                        &target_json,
                        if quiet {
                            DeliveryState::Suppressed
                        } else {
                            DeliveryState::Pending
                        },
                        recipient.token.expose_secret(),
                        now,
                        alert.state.as_str(),
                        viewing.then_some(now),
                    );
                    if reserved && !quiet {
                        due.push((recipient.clone(), id));
                    }
                }

                if !recipients.is_empty() {
                    let mut guard = self.inner.baseline.lock_unpoisoned();
                    guard.confirmed_event_keys.remove(&alert.key);
                }
                if due.is_empty() {
                    continue;
                }

                let tail = read_terminal_tail(&self.inner.terminals, entry).await;

                for (recipient, delivery_id) in due {
                    let (request_opt, terminal) = match &alert.target {
                        OpenTarget::Request(req) => (Some(req.clone()), None),
                        OpenTarget::Terminal(reference) => (None, Some(reference.clone().into())),
                    };
                    let collapse = request_opt.as_ref().map(collapse_of);
                    let content_state = match alert.state {
                        PushAlertState::Blocked => PushContentState::Blocked,
                        PushAlertState::Error => PushContentState::Error,
                        PushAlertState::Done => PushContentState::Done,
                    };
                    let content = fit_push_content(
                        PushContent {
                            delivery_id: delivery_id.clone(),
                            state: content_state,
                            title: entry.title.clone(),
                            message: entry.message.clone(),
                            tail: tail.clone(),
                            thread: thread_of(&entry.reference),
                            request: request_opt.map(Into::into),
                            terminal,
                            collapse,
                            bot: None,
                        },
                        MAX_PUSH_PLAINTEXT_BYTES,
                    );
                    let badge = self.badge_count_for(entries, &recipient.device);
                    if self
                        .inner
                        .transport
                        .send_alert(&recipient, &delivery_id, &content, badge)
                        .await
                    {
                        should_wake = true;
                    }
                    sent_count += 1;
                }
                if sent_count >= 20 {
                    if should_wake {
                        self.inner.wake.notify_one();
                    }
                    return true;
                }
            }
        }
        if should_wake {
            self.inner.wake.notify_one();
        }
        false
    }
}
