//! Notification manager: push registration, Inbox-open verification, Desktop handoff control,
//! and the event-driven push delivery loop (ADR-0007, ADR-0014, ADR-0072, ADR-0082).

mod bots;
mod delivery;
mod loop_runner;

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use sigo_inbox::{
    AgentState, HandoffTarget, InboxEntry, InboxEntryIdentity, InboxRequest, InboxResolution,
    PersistedMarkAction, ProjectedInbox, ProjectionOrigin,
};
use sigo_types::id::DeviceId;
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;
use tokio::sync::Notify;

use crate::config::Config;
use crate::crypto::{PushAlertState, reminder_key, request_key, terminal_alert_key};
use crate::ports::{
    BotPushSnapshotPort, DeviceAccessPort, InboxPort, LinkedEnvironmentPort, TerminalPort,
};
use crate::store::{
    DeliveryRecord, NotificationsStore, NotificationsStoreError, OpenTarget, PushRegistrationInput,
};
use crate::transport::PushTransport;

/// Outcome of opening an Inbox target or push delivery (`NotificationsService/OpenInboxFromPush`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenInboxResult {
    pub resolution: InboxResolution,
    pub delivery: Option<DeliveryRecord>,
}

#[derive(Debug, Clone)]
pub(crate) struct Alert {
    pub(crate) state: PushAlertState,
    pub(crate) key: String,
    pub(crate) target: OpenTarget,
}

#[derive(Default)]
pub(crate) struct BaselineState {
    pub(crate) snapshot_baseline: HashSet<String>,
    pub(crate) confirmed_event_keys: HashSet<String>,
}

pub(crate) struct NotificationsInner {
    pub(crate) config: Config,
    pub(crate) store: Arc<NotificationsStore>,
    pub(crate) transport: Arc<PushTransport>,
    pub(crate) inbox: Arc<dyn InboxPort>,
    pub(crate) access: Arc<dyn DeviceAccessPort>,
    pub(crate) terminals: Arc<dyn TerminalPort>,
    pub(crate) baseline: Mutex<BaselineState>,
    pub(crate) bot_source: Mutex<Option<Arc<dyn BotPushSnapshotPort>>>,
    pub(crate) wake: Notify,
}

fn base_alert(entry: &InboxEntry) -> Option<Alert> {
    match entry.state {
        Some(AgentState::Blocked) => {
            let req = entry.request.as_ref()?;
            Some(Alert {
                state: PushAlertState::Blocked,
                key: request_key(req),
                target: OpenTarget::Request(req.clone()),
            })
        }
        Some(AgentState::Error) => Some(Alert {
            state: PushAlertState::Error,
            key: terminal_alert_key(&entry.reference, entry.turn, PushAlertState::Error),
            target: OpenTarget::Terminal(entry.reference.clone()),
        }),
        Some(AgentState::Done) => Some(Alert {
            state: PushAlertState::Done,
            key: terminal_alert_key(&entry.reference, entry.turn, PushAlertState::Done),
            target: OpenTarget::Terminal(entry.reference.clone()),
        }),
        _ => None,
    }
}

pub(crate) fn alerts_of(entry: &InboxEntry) -> Vec<Alert> {
    if entry.mark.muted || entry.mark.read || entry.mark.snoozed_until.is_some() {
        return Vec::new();
    }
    let Some(alert) = base_alert(entry) else {
        return Vec::new();
    };
    if let Some(reminded_at) = entry.mark.reminded_at {
        let mut reminder = alert.clone();
        reminder.key = reminder_key(&alert.key, reminded_at);
        vec![alert, reminder]
    } else {
        vec![alert]
    }
}

fn serialize_target(target: &OpenTarget) -> String {
    match target {
        OpenTarget::Request(req) => serde_json::to_string(req).unwrap_or_default(),
        OpenTarget::Terminal(reference) => {
            serde_json::to_string(&serde_json::json!({ "terminal": reference })).unwrap_or_default()
        }
    }
}

pub(crate) fn is_withdrawn(resolution: &InboxResolution) -> bool {
    matches!(
        resolution,
        InboxResolution::Handled
            | InboxResolution::Superseded
            | InboxResolution::TerminalUnavailable
    )
}

/// Verification semantics when tapping a notification (`resolveAlert` in TS):
/// `Blocked` verifies whether the request is still current; `Error` / `Done` have no pending
/// request, so a live terminal (`Handled`) resolves as `Current` and opens directly.
pub fn resolve_alert(target: &OpenTarget, projected: &ProjectedInbox) -> InboxResolution {
    match target {
        OpenTarget::Request(req) => projected.resolve_request(req),
        OpenTarget::Terminal(reference) => {
            let resolution = projected.resolve_reference(reference);
            if resolution == InboxResolution::Handled {
                InboxResolution::Current(reference.clone())
            } else {
                resolution
            }
        }
    }
}

/// Central Notifications coordinator injected with narrow ports and Inbox handles.
#[derive(Clone)]
pub struct NotificationsManager {
    pub(crate) inner: Arc<NotificationsInner>,
}

impl NotificationsManager {
    pub fn new(
        config: Config,
        inbox: Arc<dyn InboxPort>,
        access: Arc<dyn DeviceAccessPort>,
        terminals: Arc<dyn TerminalPort>,
        environment_link: Arc<dyn LinkedEnvironmentPort>,
    ) -> Self {
        let store = Arc::new(NotificationsStore::new(
            config.state_dir.clone(),
            Arc::clone(&config.clock),
        ));
        let transport = Arc::new(PushTransport::new(
            config.transport.clone(),
            Arc::clone(&store),
            environment_link,
        ));
        let mgr = Self {
            inner: Arc::new(NotificationsInner {
                config,
                store,
                transport,
                inbox: Arc::clone(&inbox),
                access,
                terminals,
                baseline: Mutex::new(BaselineState::default()),
                bot_source: Mutex::new(None),
                wake: Notify::new(),
            }),
        };

        // Synchronously capture snapshot/missed vs live-event baseline on every projection update
        // so interleaving snapshots never swallow live events (SIGO-261).
        if let Some((projected, origin)) = inbox.current_with_origin() {
            mgr.sync_projection_baseline(&projected, origin);
        }
        {
            let weak = Arc::downgrade(&mgr.inner);
            inbox.add_publish_listener(Arc::new(move |projected, origin| {
                if let Some(inner) = weak.upgrade() {
                    let manager = NotificationsManager { inner };
                    manager.sync_projection_baseline(projected, origin);
                    manager.inner.wake.notify_one();
                }
            }));
        }

        // Clear Desktop handoff when a Trusted device opens/observes the handed-off terminal.
        {
            let hook_inbox = inbox;
            mgr.inner
                .terminals
                .set_on_device_observe(Arc::new(move |core_id, terminal_id| {
                    hook_inbox.handoff_opened(core_id, terminal_id);
                }));
        }

        mgr
    }

    /// Registers the Bot push alert & Live Activity snapshot port (`SIGO-867` / ADR-0082).
    pub fn set_bot_push_source(&self, source: Arc<dyn BotPushSnapshotPort>) {
        *self.inner.bot_source.lock_unpoisoned() = Some(source);
        self.inner.wake.notify_one();
    }

    /// Wakes the push loop when Bot alerts or Live Activity counts change (`SIGO-867` hook).
    pub fn notify_bots_changed(&self) {
        self.inner.wake.notify_one();
    }

    /// Wakes the push loop (e.g. after device trust change or registration update).
    pub fn sync(&self) {
        self.inner.wake.notify_one();
    }

    /// Registers or updates a Trusted device's push registration and wakes the push loop.
    pub fn register_push(
        &self,
        device: &DeviceId,
        input: &PushRegistrationInput,
    ) -> Result<(), NotificationsStoreError> {
        let store_creds = self.inner.transport.gateway_credentials_enabled();
        self.inner
            .store
            .register(device.as_str(), input, store_creds)?;
        self.inner.wake.notify_one();
        Ok(())
    }

    /// Records that `device` answered `request` via Quick reply so it will not receive
    /// "Handled elsewhere" when the request subsequently transitions to handled.
    pub fn record_replied(&self, device: &DeviceId, request: &InboxRequest) {
        self.inner.store.record_replied(device.as_str(), request);
    }

    /// Reports the last focused terminal and focus start timestamp for Desktop handoff.
    pub fn report_handoff_focus(&self, target: Option<HandoffTarget>, since: UnixMs) {
        self.inner.inbox.handoff_focus(target, since);
    }

    /// Reports computer away/return presence for Desktop handoff and Done-when-away suppression.
    pub fn report_handoff_presence(&self, away: bool, at: UnixMs) {
        self.inner.inbox.handoff_presence(away, at);
    }

    /// Verifies a push delivery (`delivery_id`, Trusted device only), `InboxRequest`, or
    /// `TerminalReference` against live `herdr-core` state and records read/handled timestamps.
    pub async fn open_inbox(
        &self,
        device: Option<&DeviceId>,
        delivery_id: Option<&str>,
        explicit_target: Option<OpenTarget>,
    ) -> Result<OpenInboxResult, &'static str> {
        let (target, is_delivery) = if let Some(del_id) = delivery_id {
            let Some(dev) = device else {
                return Err("delivery_unavailable");
            };
            let Some(stored) = self.inner.store.open(dev.as_str(), del_id) else {
                return Err("delivery_unavailable");
            };
            (stored, true)
        } else if let Some(explicit) = explicit_target {
            (explicit, false)
        } else {
            return Err("invalid_request");
        };

        let resolution = match self.inner.inbox.read_inbox_fresh().await {
            Some(projected) => {
                if is_delivery {
                    resolve_alert(&target, &projected)
                } else {
                    match &target {
                        OpenTarget::Request(req) => projected.resolve_request(req),
                        OpenTarget::Terminal(reference) => projected.resolve_reference(reference),
                    }
                }
            }
            None => InboxResolution::CoreUnavailable,
        };

        // Re-check device trust after async core read (matches `inbox-api.ts:234`).
        if let Some(dev) = device
            && !self.inner.access.is_trusted(dev).await
        {
            return Err("session_required");
        }

        // Opened from a push alert while the blocked request is still current: mark read across all devices.
        if is_delivery
            && matches!(resolution, InboxResolution::Current(_))
            && let OpenTarget::Request(ref req) = target
        {
            let identity = InboxEntryIdentity {
                reference: req.reference.clone(),
                created_at: Some(req.created_at),
                turn: req.turn,
                state: Some(AgentState::Blocked),
                since: Some(req.blocked_at),
            };
            let _ = self.inner.inbox.mark(PersistedMarkAction::Read, &identity);
        }

        let delivery = if let (Some(dev), Some(del_id)) = (device, delivery_id) {
            self.inner.store.record_read(
                dev.as_str(),
                del_id,
                resolution == InboxResolution::Handled,
            )
        } else {
            None
        };

        Ok(OpenInboxResult {
            resolution,
            delivery,
        })
    }

    /// Retires Live Activity and closes handles on explicit shutdown.
    pub async fn shutdown(&self) {
        self.inner.inbox.close_handoff();
        self.inner.transport.retire_live_activity().await;
        self.inner.store.close();
    }

    pub(crate) fn now_ms(&self) -> u64 {
        self.inner.store.now_ms()
    }

    pub(crate) async fn trusted_devices(&self) -> HashSet<String> {
        self.inner
            .access
            .trusted_device_ids()
            .await
            .into_iter()
            .map(DeviceId::into_inner)
            .collect()
    }

    fn sync_projection_baseline(&self, projected: &ProjectedInbox, origin: ProjectionOrigin) {
        let active_keys: HashSet<String> = projected
            .inbox
            .entries
            .iter()
            .filter_map(base_alert)
            .map(|a| a.key)
            .collect();
        let mut guard = self.inner.baseline.lock_unpoisoned();
        guard.snapshot_baseline.retain(|k| active_keys.contains(k));
        guard
            .confirmed_event_keys
            .retain(|k| active_keys.contains(k));

        match origin {
            ProjectionOrigin::Event => {
                for key in &active_keys {
                    if !guard.snapshot_baseline.contains(key) {
                        guard.confirmed_event_keys.insert(key.clone());
                    }
                }
            }
            ProjectionOrigin::Snapshot | ProjectionOrigin::Missed => {
                for key in &active_keys {
                    if !guard.confirmed_event_keys.contains(key) {
                        guard.snapshot_baseline.insert(key.clone());
                    }
                }
            }
        }
    }
}
