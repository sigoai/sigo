//! Event-driven, zero-poll push delivery loop and Desktop handoff wake handling.

use sigo_types::id::DeviceId;
use std::collections::HashSet;
use std::time::Duration;

use sigo_inbox::{InboxEntry, InboxResolution};
use sigo_types::sync::MutexExt;
use tokio::sync::{mpsc, watch};

use super::NotificationsManager;
use crate::crypto::PUSH_TTL_SECONDS;
use crate::ports::AccessEvent;
use crate::transport::RECEIPT_MIN_WAIT_MS;

async fn next_access_event(
    rx: &mut Option<mpsc::UnboundedReceiver<AccessEvent>>,
) -> Option<AccessEvent> {
    if let Some(receiver) = rx.as_mut() {
        let event = receiver.recv().await;
        if event.is_none() {
            *rx = None;
        }
        return event;
    }
    std::future::pending().await
}

impl NotificationsManager {
    /// Spawns the event-driven, zero-poll push notifications background loop in the owning
    /// `TaskTracker`, reconciling leftovers against current trusted devices on startup.
    pub fn spawn_loop(&self, mut shutdown: watch::Receiver<bool>) -> tokio::task::JoinHandle<()> {
        let mgr = self.clone();
        self.inner.config.tasks.spawn(async move {
            mgr.inner.store.reset_pending_to_unknown();
            let trusted = mgr.trusted_devices().await;
            mgr.inner.store.prune_untrusted(&trusted);
            if let Some((projected, origin)) = mgr.inner.inbox.current_with_origin() {
                mgr.sync_projection_baseline(&projected, origin);
            }

            let mut proj_rx = mgr.inner.inbox.subscribe_projection();
            let mut marks_rx = mgr.inner.inbox.subscribe_marks();
            let mut handoff_rx = mgr.inner.inbox.subscribe_handoff();
            let mut access_rx = Some(mgr.inner.access.subscribe_access_events());

            loop {
                if *shutdown.borrow() {
                    break;
                }

                let more = mgr.pass().await;
                if more && !*shutdown.borrow() {
                    continue;
                }

                let next_wake = mgr.next_wake_ms();
                match next_wake {
                    Some(at_ms) => {
                        let wait_ms = at_ms.saturating_sub(mgr.now_ms()).max(RECEIPT_MIN_WAIT_MS);
                        let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
                        tokio::select! {
                            () = tokio::time::sleep_until(deadline) => {}
                            () = mgr.inner.wake.notified() => {}
                            event = next_access_event(&mut access_rx) => {
                                if let Some(event) = event {
                                    mgr.handle_access_event(event);
                                }
                            }
                            res = proj_rx.changed() => { if res.is_err() { break; } }
                            res = marks_rx.changed() => { if res.is_err() { break; } }
                            res = handoff_rx.changed() => { if res.is_err() { break; } }
                            res = shutdown.changed() => {
                                if res.is_err() || *shutdown.borrow() { break; }
                            }
                        }
                    }
                    None => {
                        tokio::select! {
                            () = mgr.inner.wake.notified() => {}
                            event = next_access_event(&mut access_rx) => {
                                if let Some(event) = event {
                                    mgr.handle_access_event(event);
                                }
                            }
                            res = proj_rx.changed() => { if res.is_err() { break; } }
                            res = marks_rx.changed() => { if res.is_err() { break; } }
                            res = handoff_rx.changed() => { if res.is_err() { break; } }
                            res = shutdown.changed() => {
                                if res.is_err() || *shutdown.borrow() { break; }
                            }
                        }
                    }
                }
            }

            mgr.inner.transport.retire_live_activity().await;
            mgr.inner.store.close();
        })
    }

    fn handle_access_event(&self, event: AccessEvent) {
        match event {
            AccessEvent::DeviceRevoked(device) => {
                self.inner.store.delete_registration(&device);
                self.inner.wake.notify_one();
            }
            AccessEvent::Resync => {
                self.inner.wake.notify_one();
            }
        }
    }

    fn next_wake_ms(&self) -> Option<u64> {
        if !self.inner.store.db_exists() {
            return None;
        }
        let cutoff = self.now_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        let receipt = self.inner.store.earliest_receipt_due(cutoff);
        let live_activity = self.inner.transport.next_live_activity_wake_ms();
        match (receipt, live_activity) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }
    }

    async fn pass(&self) -> bool {
        if !self.inner.store.db_exists() {
            return false;
        }
        let trusted: HashSet<DeviceId> = self.trusted_devices().await;
        self.inner.store.prune_untrusted(&trusted);
        self.inner.transport.sync_gateway(&trusted).await;
        self.inner.transport.sync_credentials(&trusted).await;

        let bot_source = self.inner.bot_source.lock_unpoisoned().clone();
        let projected_raw = self.inner.inbox.current_with_origin();
        let decorated_entries: Option<Vec<InboxEntry>> = projected_raw
            .as_ref()
            .map(|(projected, _)| self.inner.inbox.decorate(&projected.inbox).entries);

        let bot_la = bot_source.as_ref().map(|source| source.live_activity());
        let has_bot_la = bot_la
            .as_ref()
            .is_some_and(|la| la.running > 0 || la.waiting > 0);
        if decorated_entries.is_some()
            || has_bot_la
            || self.inner.transport.has_reported_live_activity()
        {
            let entries = decorated_entries.as_deref().unwrap_or(&[]);
            self.inner
                .transport
                .report_live_activity(entries, &trusted, bot_la.as_ref())
                .await;
        }

        if !self.inner.store.has_trusted_recipient(&trusted) {
            return false;
        }

        self.inner.transport.check_receipts().await;

        let mut bot_more = false;
        if let Some(ref bots) = bot_source {
            self.withdraw_handled_bots(bots.as_ref(), &trusted).await;
            bot_more = self.send_pending_bots(bots.as_ref(), &trusted).await;
        }

        let Some((projected, origin)) = projected_raw else {
            return bot_more;
        };
        let entries = decorated_entries.unwrap_or_default();
        self.sync_projection_baseline(&projected, origin);

        let cutoff = self.now_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        self.inner.store.record_handled_blocked(cutoff, |req| {
            projected.resolve_request(req) == InboxResolution::Handled
        });

        self.withdraw_handled(&entries, &projected, &trusted).await;
        let terminal_more = self.send_pending(&entries, &trusted).await;
        bot_more || terminal_more
    }
}
