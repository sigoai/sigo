//! Resident Rust Push notifications and Desktop handoff coordinator (ADR-0007, ADR-0014,
//! ADR-0072, SIGO-862).
//!
//! Event-driven, zero-poll push delivery loop supporting direct Expo Push, Service push gateway
//! (`Sigo-Environment` signed), official push credentials, E2E AES-256-GCM alert sealing with
//! screen tails, "Handled elsewhere" withdrawal, Remind-later expiry re-push, iOS Live Activity
//! reporting, Desktop handoff focus/presence tracking, and a clean `BotPushSource` hook for
//! Stage 9 (`SIGO-867`).

pub mod bot_push;
pub mod crypto;
pub mod handoff;
pub mod rpc;
pub mod store;
pub mod transport;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use herdr_client::types::TerminalReadParams;
use serde_json::json;
use tokio::sync::{Notify, watch};
use uuid::Uuid;

use crate::access::AccessManager;
use crate::agents::inbox::{AgentState, InboxEntry, InboxRequest, InboxResolution, ProjectedInbox};
use crate::agents::inbox_store::{InboxEntryIdentity, InboxMarksStore, PersistedMarkAction};
use crate::agents::projection::{AgentProjectionManager, ProjectionOrigin};
use crate::notifications::crypto::{
    BotPushCategory, BotPushOption, BotPushTarget, MAX_PUSH_PLAINTEXT_BYTES,
    PUSH_PLACEHOLDER_TITLE, PUSH_TTL_SECONDS, PushAlertState, PushContent, PushContentState,
    TAIL_LINES, bot_collapse_of, bot_thread_of, build_push_message, collapse_of, fit_push_content,
    reminder_key, request_key, seal_push_content, terminal_alert_key, thread_of,
};
use crate::notifications::handoff::DesktopHandoffTracker;
use crate::notifications::store::{
    DeliveryRecord, DeliveryState, NotificationsStore, OpenTarget, PushRegistrationInput,
};
use crate::notifications::transport::{
    BotLiveActivitySummary, PushTransport, PushTransportConfig, RECEIPT_MIN_WAIT_MS,
};
use crate::streams::TerminalStreamManager;

const TAIL_READ_TIMEOUT: Duration = Duration::from_secs(5);

/// Single Bot DecisionCard alert candidate produced by the Bot runtime (`SIGO-867` hook).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotPushAlert {
    pub key: String,
    pub category: BotPushCategory,
    pub environment_id: String,
    pub bot_id: String,
    pub bot_name: String,
    pub card_id: String,
    pub card_version: u64,
    pub task_id: Option<String>,
    pub task_number: Option<u64>,
    pub title: String,
    pub message: String,
    pub tail: Vec<String>,
    pub options: Vec<BotPushOption>,
    pub created_at: u64,
    pub resolved: bool,
}

/// Narrow port connecting Bot alerts and Live Activity counts into `NotificationsManager`
/// (Stage 9 `SIGO-867` plugs into this trait without refactoring `sigo-daemon`).
pub trait BotPushSource: Send + Sync {
    fn list_alerts(&self) -> Vec<BotPushAlert>;
    fn live_activity(&self) -> BotLiveActivitySummary;
}

/// Outcome of opening an Inbox target or push delivery (`NotificationsService/OpenInboxFromPush`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenInboxResult {
    pub resolution: InboxResolution,
    pub delivery: Option<DeliveryRecord>,
}

#[derive(Debug, Clone)]
struct Alert {
    state: PushAlertState,
    key: String,
    target: OpenTarget,
}

#[derive(Default)]
struct BaselineState {
    snapshot_baseline: HashSet<String>,
    confirmed_event_keys: HashSet<String>,
}

struct NotificationsInner {
    store: Arc<NotificationsStore>,
    transport: Arc<PushTransport>,
    agents: AgentProjectionManager,
    marks: InboxMarksStore,
    access: AccessManager,
    streams: TerminalStreamManager,
    handoff: DesktopHandoffTracker,
    baseline: Mutex<BaselineState>,
    bot_source: Mutex<Option<Arc<dyn BotPushSource>>>,
    wake: Notify,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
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

fn alerts_of(entry: &InboxEntry) -> Vec<Alert> {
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
            serde_json::to_string(&json!({ "terminal": reference })).unwrap_or_default()
        }
    }
}

fn is_withdrawn(resolution: &InboxResolution) -> bool {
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

/// Reads up to `max_lines` non-empty trailing screen lines from a live terminal in `herdr-core`.
pub async fn read_terminal_tail(
    streams: &TerminalStreamManager,
    core_id: &str,
    address: &str,
    max_lines: usize,
) -> Vec<String> {
    let cores = streams.list_core_sessions().await;
    let Some((_, _, session)) = cores.into_iter().find(|(id, _, _)| id == core_id) else {
        return Vec::new();
    };
    match tokio::time::timeout(
        TAIL_READ_TIMEOUT,
        session.terminal_read(TerminalReadParams {
            caller: None,
            lines: Some(0),
            terminal: address.to_owned(),
        }),
    )
    .await
    {
        Ok(Ok(res)) => {
            let mut lines: Vec<String> = res
                .text
                .split('\n')
                .map(|line| line.trim_end().to_owned())
                .filter(|line| !line.is_empty())
                .collect();
            if lines.len() > max_lines {
                lines.drain(0..lines.len() - max_lines);
            }
            lines
        }
        _ => Vec::new(),
    }
}

/// Central Notifications & Desktop handoff coordinator held on `DaemonRpcState`.
#[derive(Clone)]
pub struct NotificationsManager {
    inner: Arc<NotificationsInner>,
}

impl NotificationsManager {
    pub fn new(
        state_dir: PathBuf,
        agents: AgentProjectionManager,
        marks: InboxMarksStore,
        access: AccessManager,
        streams: TerminalStreamManager,
        handoff: DesktopHandoffTracker,
    ) -> Self {
        Self::with_config(
            PushTransportConfig::from_env(state_dir.clone()),
            state_dir,
            agents,
            marks,
            access,
            streams,
            handoff,
        )
    }

    pub fn with_config(
        transport_config: PushTransportConfig,
        state_dir: PathBuf,
        agents: AgentProjectionManager,
        marks: InboxMarksStore,
        access: AccessManager,
        streams: TerminalStreamManager,
        handoff: DesktopHandoffTracker,
    ) -> Self {
        let store = Arc::new(NotificationsStore::new(state_dir));
        let transport = Arc::new(
            PushTransport::new(transport_config, Arc::clone(&store))
                .expect("push HTTP client initialization"),
        );
        let mgr = Self {
            inner: Arc::new(NotificationsInner {
                store,
                transport,
                agents: agents.clone(),
                marks,
                access,
                streams: streams.clone(),
                handoff: handoff.clone(),
                baseline: Mutex::new(BaselineState::default()),
                bot_source: Mutex::new(None),
                wake: Notify::new(),
            }),
        };

        // Synchronously capture snapshot/missed vs live-event baseline on every projection update
        // so interleaving snapshots never swallow live events (SIGO-261).
        if let Some((projected, origin)) = agents.current_with_origin() {
            mgr.sync_projection_baseline(&projected, origin);
        }
        {
            let weak = Arc::downgrade(&mgr.inner);
            agents.add_publish_listener(Arc::new(move |projected, origin| {
                if let Some(inner) = weak.upgrade() {
                    let manager = NotificationsManager { inner };
                    manager.sync_projection_baseline(projected, origin);
                    manager.inner.wake.notify_one();
                }
            }));
        }

        // Clear Desktop handoff when a Trusted device opens/observes the handed-off terminal.
        {
            let handoff_hook = handoff;
            streams.set_on_device_observe(Arc::new(move |core_id, address| {
                handoff_hook.opened(core_id, address);
            }));
        }

        mgr
    }

    pub fn handoff(&self) -> &DesktopHandoffTracker {
        &self.inner.handoff
    }

    /// Registers the Stage 9 (`SIGO-867`) Bot push alert & Live Activity source.
    pub fn set_bot_push_source(&self, source: Arc<dyn BotPushSource>) {
        *self.inner.bot_source.lock().expect("bot source lock") = Some(source);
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
        device_id: &str,
        input: &PushRegistrationInput,
    ) -> Result<(), String> {
        let store_creds = self.inner.transport.gateway_credentials_enabled();
        self.inner.store.register(device_id, input, store_creds)?;
        self.inner.wake.notify_one();
        Ok(())
    }

    /// Records that `device_id` answered `request` via Quick reply so it will not receive
    /// "Handled elsewhere" when the request subsequently transitions to handled.
    pub fn record_replied(&self, device_id: &str, request: &InboxRequest) {
        self.inner.store.record_replied(device_id, request);
    }

    /// Verifies a push delivery (`delivery_id`, Trusted device only), `InboxRequest`, or
    /// `TerminalReference` against live `herdr-core` state and records read/handled timestamps.
    pub async fn open_inbox(
        &self,
        device_id: Option<&str>,
        delivery_id: Option<&str>,
        explicit_target: Option<OpenTarget>,
    ) -> Result<OpenInboxResult, &'static str> {
        let (target, is_delivery) = if let Some(del_id) = delivery_id {
            let Some(dev) = device_id else {
                return Err("delivery_unavailable");
            };
            let Some(stored) = self.inner.store.open(dev, del_id) else {
                return Err("delivery_unavailable");
            };
            (stored, true)
        } else if let Some(explicit) = explicit_target {
            (explicit, false)
        } else {
            return Err("invalid_request");
        };

        let resolution = match self.inner.agents.read_inbox_fresh().await {
            Some((projected, _)) => {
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
        if let Some(dev) = device_id
            && !self.inner.access.store().is_trusted(dev)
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
            let _ = self.inner.marks.mark(PersistedMarkAction::Read, &identity);
        }

        let delivery = if let (Some(dev), Some(del_id)) = (device_id, delivery_id) {
            self.inner
                .store
                .record_read(dev, del_id, resolution == InboxResolution::Handled)
        } else {
            None
        };

        Ok(OpenInboxResult {
            resolution,
            delivery,
        })
    }

    /// Spawns the event-driven, zero-poll push notifications background loop.
    pub fn spawn_loop(&self, mut shutdown: watch::Receiver<bool>) -> tokio::task::JoinHandle<()> {
        let mgr = self.clone();
        tokio::spawn(async move {
            mgr.inner.store.reset_pending_to_unknown();
            if let Some((projected, origin)) = mgr.inner.agents.current_with_origin() {
                mgr.sync_projection_baseline(&projected, origin);
            }

            let mut proj_rx = mgr.inner.agents.subscribe_version();
            let mut marks_rx = mgr.inner.marks.subscribe();
            let mut revocation_rx = mgr.inner.access.subscribe_revocations();
            let mut handoff_rx = mgr.inner.handoff.subscribe();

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
                        let wait_ms = at_ms.saturating_sub(now_unix_ms()).max(RECEIPT_MIN_WAIT_MS);
                        let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
                        tokio::select! {
                            _ = tokio::time::sleep_until(deadline) => {}
                            _ = mgr.inner.wake.notified() => {}
                            res = proj_rx.changed() => { if res.is_err() { break; } }
                            res = marks_rx.changed() => { if res.is_err() { break; } }
                            res = revocation_rx.changed() => { if res.is_err() { break; } }
                            res = handoff_rx.changed() => { if res.is_err() { break; } }
                            _ = shutdown.wait_for(|&v| v) => break,
                        }
                    }
                    None => {
                        tokio::select! {
                            _ = mgr.inner.wake.notified() => {}
                            res = proj_rx.changed() => { if res.is_err() { break; } }
                            res = marks_rx.changed() => { if res.is_err() { break; } }
                            res = revocation_rx.changed() => { if res.is_err() { break; } }
                            res = handoff_rx.changed() => { if res.is_err() { break; } }
                            _ = shutdown.wait_for(|&v| v) => break,
                        }
                    }
                }
            }

            mgr.inner.transport.retire_live_activity().await;
            mgr.inner.store.close();
        })
    }

    /// Retires Live Activity and closes handles on explicit shutdown.
    pub async fn shutdown(&self) {
        self.inner.handoff.close();
        self.inner.transport.retire_live_activity().await;
        self.inner.store.close();
    }

    fn sync_projection_baseline(&self, projected: &ProjectedInbox, origin: ProjectionOrigin) {
        let active_keys: HashSet<String> = projected
            .inbox
            .entries
            .iter()
            .filter_map(base_alert)
            .map(|a| a.key)
            .collect();
        let mut guard = self.inner.baseline.lock().expect("baseline lock");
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

    fn next_wake_ms(&self) -> Option<u64> {
        if !self.inner.store.db_exists() {
            return None;
        }
        let cutoff = now_unix_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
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
        let trusted: HashSet<String> = self.inner.access.trusted_device_ids().into_iter().collect();
        self.inner.store.prune_untrusted(&trusted);
        self.inner.transport.sync_gateway(&trusted).await;
        self.inner.transport.sync_credentials(&trusted).await;

        let bot_source = self
            .inner
            .bot_source
            .lock()
            .expect("bot source lock")
            .clone();
        let projected_raw = self.inner.agents.current_with_origin();
        let decorated_entries: Option<Vec<InboxEntry>> = projected_raw
            .as_ref()
            .map(|(p, _)| self.inner.marks.decorate(&p.inbox).entries);

        let bot_la = bot_source.as_ref().map(|s| s.live_activity());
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

        let cutoff = now_unix_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        self.inner.store.record_handled_blocked(cutoff, |req| {
            projected.resolve_request(req) == InboxResolution::Handled
        });

        self.withdraw_handled(&entries, &projected, &trusted).await;
        let terminal_more = self.send_pending(&entries, &trusted).await;
        bot_more || terminal_more
    }

    fn badge_count_for(&self, entries: &[InboxEntry], device: &str) -> u32 {
        let mut active_groups: HashMap<String, Vec<String>> = HashMap::new();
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
        let cutoff = now_unix_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        let delivered = self.inner.store.unread_blocked_keys(device, cutoff);
        active_groups
            .values()
            .filter(|own| own.iter().any(|k| delivered.contains(k)))
            .count() as u32
    }

    async fn withdraw_handled(
        &self,
        entries: &[InboxEntry],
        projected: &ProjectedInbox,
        trusted: &HashSet<String>,
    ) {
        let cutoff = now_unix_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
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
            self.inner.store.mark_replaced(&row.id, now_unix_ms());
            if !trusted.contains(&row.recipient.device) {
                continue;
            }
            let collapse = collapse_of(&request);
            let dedup = format!("{}\n{collapse}", row.recipient.device);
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
                    request: Some(request),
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
            let forward_id = Uuid::new_v4().to_string();
            if let Err(err) = self
                .inner
                .transport
                .deliver(&row.recipient, &msg, &forward_id)
                .await
                && err == "device_not_registered"
            {
                should_wake = true;
            }
        }
        if should_wake {
            self.inner.wake.notify_one();
        }
    }

    async fn send_pending(&self, entries: &[InboxEntry], trusted: &HashSet<String>) -> bool {
        let recipients = self.inner.store.list_recipients(trusted);
        let mut sent_count = 0usize;
        let mut should_wake = false;

        for entry in entries {
            for alert in alerts_of(entry) {
                let in_baseline = {
                    let guard = self.inner.baseline.lock().expect("baseline lock");
                    guard.snapshot_baseline.contains(&alert.key)
                };
                if in_baseline {
                    continue;
                }

                let viewing = self
                    .inner
                    .streams
                    .is_observed_by_device(
                        &entry.reference.environment_id,
                        &entry.reference.core_id,
                        &entry.reference.address,
                    )
                    .await;
                let present = alert.state == PushAlertState::Done && !self.inner.handoff.is_away();
                let now = now_unix_ms();
                let target_json = serialize_target(&alert.target);
                let mut due = Vec::new();

                for recipient in &recipients {
                    if alert.state != PushAlertState::Blocked
                        && entry.since.unwrap_or(0) < recipient.registered_at
                    {
                        continue;
                    }
                    let quiet = viewing || (present && recipient.done_only_when_away);
                    let id = Uuid::new_v4().to_string();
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
                    let mut guard = self.inner.baseline.lock().expect("baseline lock");
                    guard.confirmed_event_keys.remove(&alert.key);
                }
                if due.is_empty() {
                    continue;
                }

                let tail = read_terminal_tail(
                    &self.inner.streams,
                    &entry.reference.core_id,
                    &entry.reference.address,
                    TAIL_LINES,
                )
                .await;

                for (recipient, delivery_id) in due {
                    let request_opt = match &alert.target {
                        OpenTarget::Request(req) => Some(req.clone()),
                        OpenTarget::Terminal(_) => None,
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
                            request: request_opt,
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

    async fn withdraw_handled_bots(
        &self,
        bot_source: &dyn BotPushSource,
        trusted: &HashSet<String>,
    ) {
        let active_keys: HashSet<String> = bot_source
            .list_alerts()
            .into_iter()
            .filter(|a| !a.resolved)
            .map(|a| a.key)
            .collect();
        let cutoff = now_unix_ms().saturating_sub(PUSH_TTL_SECONDS * 1000);
        let rows = self.inner.store.list_withdrawable_bots(cutoff);
        let badge = active_keys.len() as u32;
        for row in rows {
            if active_keys.contains(&row.request_key) {
                continue;
            }
            self.inner.store.mark_bot_replaced(&row.id, now_unix_ms());
            if !trusted.contains(&row.recipient.device) {
                continue;
            }
            let Ok(target) = serde_json::from_str::<BotPushTarget>(&row.request_json) else {
                continue;
            };
            let content = fit_push_content(
                PushContent {
                    delivery_id: row.id.clone(),
                    state: PushContentState::Handled,
                    title: target.bot_name.clone(),
                    message: None,
                    tail: Vec::new(),
                    thread: bot_thread_of(&target.environment_id, &target.bot_id),
                    request: None,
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
            let forward_id = Uuid::new_v4().to_string();
            let _ = self
                .inner
                .transport
                .deliver(&row.recipient, &msg, &forward_id)
                .await;
        }
    }

    async fn send_pending_bots(
        &self,
        bot_source: &dyn BotPushSource,
        trusted: &HashSet<String>,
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
        let badge = active_alerts.len() as u32;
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
                card_id: alert.card_id.clone(),
                card_version: alert.card_version,
                task_id: alert.task_id.clone(),
                task_number: alert.task_number,
                category: alert.category,
                options,
            };
            let target_json = serde_json::to_string(&target).unwrap_or_default();
            let alert_tag = format!("bot:{}", alert.category.as_str());
            let now = now_unix_ms();
            for recipient in &recipients {
                let id = Uuid::new_v4().to_string();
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
