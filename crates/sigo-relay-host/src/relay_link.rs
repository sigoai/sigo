//! Supervised background Relay v2 host registration connector, Account link poller,
//! channel-key publisher, and fast wake/network-change reconnect driver (ADR-0072).
//!
//! Strictly started AFTER the local Unix socket is listening so TLS/aws-lc-rs initialization
//! stays off the daemon start-to-`hello` hot path. Completely dormant (zero timers, zero wakeups)
//! when the computer is not linked to an account.

use sigo_types::id::EnvironmentId;
use std::collections::HashSet;

use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

#[cfg(unix)]
use sigo_platform::net::{InterfaceAddress, NetworkMonitor, SystemNetworkMonitor};

use sigo_service_client::EnvironmentLinkStatusRequest;
use sigo_service_client::EnvironmentSigner;
use sigo_service_client::{
    MAX_RELAY_CHANNELS, MAX_RELAY_LATENCY_MS, RELAY_V2_DIAL_LIMIT, RELAY_V2_DIAL_TIMEOUT_MS,
    RELAY_V2_POOL_SIZE, RelayControlEvent, RelayDataChannel, RelayHostConnection, is_relay_id,
};
use sigo_service_client::{RELAY_WEBHOOK_ACK, RELAY_WEBHOOK_DELIVER, RELAY_WEBHOOK_DRAIN};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::sync::MutexExt;
use tokio::sync::{Notify, mpsc, watch};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::RelayHost;
use crate::relay_channel_keys::load_or_rotate_channel_keys;
use crate::relay_responder::{accept_relay_channel_with_token, relay_data_channel_to_carrier};
use sigo_environment_store::{
    EndedLink, EnvironmentLinkSnapshot, EnvironmentStore, LinkEnd, resolve_environment_origin,
};
use sigo_host_state::DegradedCode;
use sigo_live_preview::{
    PreviewProxyRequest, PreviewProxyResponse, RELAY_PREVIEW_REQUEST, RELAY_PREVIEW_RESPONSE,
};

const CHANNEL_KEY_PUBLISH_INTERVAL: Duration = Duration::from_hours(1);
const CHANNEL_KEY_RETRY_INTERVAL: Duration = Duration::from_secs(60);
const ORIGIN_RETRY_INTERVAL: Duration = Duration::from_secs(60);
/// Wait after a Service that does not know the route yet, or no longer knows the link.
const ORIGIN_UNKNOWN_RETRY_INTERVAL: Duration = Duration::from_hours(1);
const LINK_POLL_INTERVAL: Duration = Duration::from_mins(5);
const CLOCK_JUMP_THRESHOLD: Duration = Duration::from_secs(2);
const MAX_ACTIVE_TUNNELS: usize = MAX_RELAY_CHANNELS + RELAY_V2_POOL_SIZE + RELAY_V2_DIAL_LIMIT;

mod timing;
use timing::RelayTimingConfig;

/// Shared observable state and wake/relink control handle of the Relay module.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RelayHealth {
    Unconfigured,
    Disconnected,
    Connected,
    Unknown,
}

#[derive(Clone)]
pub struct RelayState {
    health: watch::Sender<RelayHealth>,
    last_latency_ms: Arc<AtomicI64>,
    reconnect_count: Arc<AtomicU64>,
    link_notify: Arc<Notify>,
    wake_notify: Arc<Notify>,
    link_generation: watch::Sender<u64>,
}

impl Default for RelayState {
    fn default() -> Self {
        Self::new()
    }
}

impl RelayState {
    pub fn new() -> Self {
        let (link_generation, _) = watch::channel(0u64);
        Self {
            health: watch::Sender::new(RelayHealth::Unconfigured),
            last_latency_ms: Arc::new(AtomicI64::new(-1)),
            reconnect_count: Arc::new(AtomicU64::new(0)),
            link_notify: Arc::new(Notify::new()),
            wake_notify: Arc::new(Notify::new()),
            link_generation,
        }
    }

    fn set(&self, state: RelayHealth) {
        self.health.send_replace(state);
    }

    pub fn get(&self) -> RelayHealth {
        *self.health.borrow()
    }

    pub fn set_latency_ms(&self, latency_ms: u64) {
        self.last_latency_ms.store(
            i64::try_from(latency_ms.min(MAX_RELAY_LATENCY_MS)).unwrap_or(i64::MAX),
            Ordering::SeqCst,
        );
    }

    pub fn last_latency_ms(&self) -> Option<u64> {
        let v = self.last_latency_ms.load(Ordering::SeqCst);
        u64::try_from(v).ok()
    }

    pub fn reconnect_count(&self) -> u64 {
        self.reconnect_count.load(Ordering::SeqCst)
    }

    fn note_connected(&self) {
        self.reconnect_count.fetch_add(1, Ordering::SeqCst);
    }

    /// Wakes the Relay supervisor to immediately re-read `account_link` from `environment.sqlite`.
    ///
    /// Also bumps the watch generation consumed by event-driven explainer workers so they
    /// re-evaluate link ownership without polling SQLite.
    pub fn notify_link_changed(&self) {
        let next = self.link_generation.borrow().saturating_add(1);
        self.link_generation.send_replace(next);
        self.link_notify.notify_one();
    }

    /// Subscribes to account-link change notifications (initial value 0, incremented per change).
    async fn wait_for_link_change(&self, shutdown: &CancellationToken) {
        tokio::select! {
            biased;
            () = shutdown.cancelled() => {}
            () = self.link_notify.notified() => {}
        }
    }

    pub fn link_generation(&self) -> watch::Receiver<u64> {
        self.link_generation.subscribe()
    }

    /// Signals an OS wake or network change so an active Relay connection probes/reconnects
    /// immediately (targeting p95 <= 1.5 s recovery).
    pub fn trigger_wake_reconnect(&self) {
        self.wake_notify.notify_one();
    }
}

/// The control link owns its child cancellation token and waits for all sessions on shutdown.
pub struct RelaySupervisor {
    token: CancellationToken,
    tasks: TaskTracker,
}

impl RelaySupervisor {
    pub fn stop(&self) {
        self.token.cancel();
    }

    pub fn drained(&self) -> impl Future<Output = ()> + Send + 'static {
        let tasks = self.tasks.clone();
        async move { tasks.wait().await }
    }
}

impl Drop for RelaySupervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

impl RelayHost {
    pub fn start(self: Arc<Self>, parent: &CancellationToken) -> RelaySupervisor {
        let token = parent.child_token();
        let tasks = TaskTracker::new();
        tasks.spawn(supervise(self, RelayTimingConfig::default(), token.clone()));
        tasks.close();
        RelaySupervisor { token, tasks }
    }
}

async fn supervise(
    router: Arc<RelayHost>,
    timing: RelayTimingConfig,
    relay_token: CancellationToken,
) {
    let rpc_state = &router;
    loop {
        if relay_token.is_cancelled() {
            break;
        }

        let snapshot = match rpc_state.store.read_link_snapshot().await {
            Ok(Some(snap)) if snap.ended.is_none() => snap,
            Ok(_) => {
                rpc_state.relay_state.set(RelayHealth::Unconfigured);
                rpc_state.supervision.recover("relay");
                rpc_state.supervision.recover("environment_store");
                // Completely dormant while unlinked: wait only for explicit link refresh or shutdown.
                rpc_state
                    .relay_state
                    .wait_for_link_change(&relay_token)
                    .await;
                continue;
            }
            Err(err) => {
                let recovery = match err.migration_drift() {
                    Some(drift) => drift.recovery_action(),
                    None => "sigo doctor".to_owned(),
                };
                rpc_state.relay_state.set(RelayHealth::Unknown);
                rpc_state.supervision.degrade(
                    "environment_store",
                    DegradedCode::StoreDegraded,
                    format!("Could not read environment.sqlite: {err}"),
                    recovery,
                );
                rpc_state
                    .relay_state
                    .wait_for_link_change(&relay_token)
                    .await;
                continue;
            }
        };

        rpc_state.supervision.recover("environment_store");

        let Some(pkcs8) = snapshot.identity_pkcs8.clone() else {
            rpc_state.relay_state.set(RelayHealth::Unconfigured);
            rpc_state.supervision.degrade(
                "relay",
                DegradedCode::CredentialUnavailable,
                "Missing Environment identity key for Relay.",
                "sigo computer link",
            );
            rpc_state
                .relay_state
                .wait_for_link_change(&relay_token)
                .await;
            continue;
        };

        let Ok(service_origin) = ServiceOrigin::parse(&snapshot.service_origin) else {
            rpc_state.relay_state.set(RelayHealth::Unconfigured);
            rpc_state.supervision.degrade(
                "relay",
                DegradedCode::RelayDisconnected,
                "Invalid Service origin recorded for this Computer.",
                "sigo computer link",
            );
            rpc_state
                .relay_state
                .wait_for_link_change(&relay_token)
                .await;
            continue;
        };

        let signer = match EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()) {
            Ok(signer) => Arc::new(signer),
            Err(err) => {
                rpc_state.relay_state.set(RelayHealth::Disconnected);
                rpc_state.supervision.degrade(
                    "relay",
                    DegradedCode::CredentialUnavailable,
                    format!("Could not load Relay signing key: {err}"),
                    "sigo computer link",
                );
                rpc_state
                    .relay_state
                    .wait_for_link_change(&relay_token)
                    .await;
                continue;
            }
        };

        run_linked_relay_loop(
            &router,
            snapshot,
            service_origin,
            signer,
            &timing,
            &relay_token,
        )
        .await;
    }
}

/// Runs while a valid active `account_link` is present:
/// - Verifies Account link status (`POST /v1/environment-link`) and automatically marks local
///   state unlinked if the Service removed this link.
/// - Publishes/rotates the signed channel key certificate (`PUT /v1/account/environments/:id/channel-key`).
/// - Reports the origin of this Environment once (`PUT /v1/account/environments/:id/origin`).
/// - Follows the name that the Service lists this Computer under (`GET /v1/account/environments/:id/name`).
/// - Maintains the authenticated `sigo-v2` Relay control socket with fast wake/network-change reconnect
///   and Noise NK + mux data tunnel termination.
async fn run_linked_relay_loop(
    router: &Arc<RelayHost>,
    snapshot: EnvironmentLinkSnapshot,
    service_origin: ServiceOrigin,
    signer: Arc<EnvironmentSigner>,
    timing: &RelayTimingConfig,
    relay_token: &CancellationToken,
) {
    let rpc_state = router;
    let client = match ServiceClient::with_timeout(service_origin.clone(), timing.connect_timeout) {
        Ok(c) => c,
        Err(err) => {
            rpc_state.relay_state.set(RelayHealth::Disconnected);
            rpc_state.supervision.degrade(
                "relay",
                DegradedCode::RelayDisconnected,
                format!("Could not initialize Service client: {err}"),
                "sigo daemon logs",
            );
            tokio::select! {
                biased;
                () = relay_token.cancelled() => {}
                () = tokio::time::sleep(timing.max_reconnect_delay) => {}
                () = rpc_state.relay_state.link_notify.notified() => {}
            }
            return;
        }
    };

    // Confirm the Account link is still live on the Service before connecting to Relay.
    if verify_link_removed(&rpc_state.store, &client, &snapshot, relay_token).await {
        rpc_state.relay_state.set(RelayHealth::Unconfigured);
        rpc_state.supervision.recover("relay");
        return;
    }
    if relay_token.is_cancelled() {
        return;
    }

    // Spawn channel key certificate publisher/rotator scoped to this link generation.
    let link_token = relay_token.child_token();
    let link_tracker = TaskTracker::new();
    link_tracker.spawn(publish_channel_keys_loop(
        rpc_state.store.clone(),
        snapshot.environment_id.clone(),
        Arc::clone(&signer),
        client.clone(),
        link_token.clone(),
    ));
    link_tracker.spawn(report_origin(
        rpc_state.store.clone(),
        service_origin,
        snapshot.clone(),
        Arc::clone(&signer),
        client.clone(),
        link_token.clone(),
    ));

    link_tracker.spawn(follow_listed_name(
        rpc_state.store.clone(),
        snapshot.clone(),
        Arc::clone(&signer),
        client.clone(),
        rpc_state.relay_state.link_generation(),
        link_token.clone(),
    ));

    rpc_state.relay_state.set(RelayHealth::Disconnected);
    let mut backoff = timing.initial_reconnect_delay;
    let mut cached_relay_origin: Option<ServiceOrigin> = None;

    loop {
        if link_token.is_cancelled() {
            break;
        }
        // Re-check local sqlite link state before each connect attempt.
        if !link_still_matches(&rpc_state.store, &snapshot).await {
            break;
        }

        let outcome = connect_and_hold(
            router,
            &client,
            &snapshot,
            Arc::clone(&signer),
            &mut cached_relay_origin,
            timing,
            &link_token,
        )
        .await;

        if link_token.is_cancelled() {
            break;
        }

        match outcome {
            HoldOutcome::LinkChanged => break,
            HoldOutcome::UnlinkedRemotely => {
                rpc_state.relay_state.set(RelayHealth::Unconfigured);
                rpc_state.supervision.recover("relay");
                break;
            }
            HoldOutcome::WakeReconnect => {
                rpc_state.relay_state.set(RelayHealth::Disconnected);
                rpc_state.supervision.degrade(
                    "relay",
                    DegradedCode::RelayDisconnected,
                    "Reconnecting to Relay after wake or network change.",
                    "sigo daemon logs",
                );
                // Reconnect immediately (0 ms delay) after wake or network change!
                backoff = timing.initial_reconnect_delay;
            }
            HoldOutcome::Disconnected {
                was_connected,
                reason,
            } => {
                rpc_state.relay_state.set(RelayHealth::Disconnected);
                rpc_state.supervision.degrade(
                    "relay",
                    DegradedCode::RelayDisconnected,
                    reason,
                    "sigo daemon logs",
                );

                // Check whether the disconnect happened because the Computer was unlinked remotely.
                if verify_link_removed(&rpc_state.store, &client, &snapshot, &link_token).await {
                    rpc_state.relay_state.set(RelayHealth::Unconfigured);
                    rpc_state.supervision.recover("relay");
                    break;
                }
                if link_token.is_cancelled()
                    || !link_still_matches(&rpc_state.store, &snapshot).await
                {
                    break;
                }

                if was_connected {
                    backoff = timing.initial_reconnect_delay;
                }
                tokio::select! {
                    biased;
                    () = link_token.cancelled() => break,
                    () = tokio::time::sleep(backoff) => {}
                    () = rpc_state.relay_state.wake_notify.notified() => {
                        backoff = timing.initial_reconnect_delay;
                        continue;
                    }
                    () = rpc_state.relay_state.link_notify.notified() => {
                        if !link_still_matches(&rpc_state.store, &snapshot).await {
                            break;
                        }
                        backoff = timing.initial_reconnect_delay;
                        continue;
                    }
                }
                backoff = (backoff * 2).min(timing.max_reconnect_delay);
            }
        }
    }

    link_token.cancel();
    link_tracker.close();
    link_tracker.wait().await;
}

enum HoldOutcome {
    LinkChanged,
    UnlinkedRemotely,
    WakeReconnect,
    Disconnected { was_connected: bool, reason: String },
}

/// Whether this computer is still linked to the same account and Service.
///
/// Ignores `linked_at`: linking again to the same account raises it, and must not drop a Relay
/// connection that stays valid. The unlink CAS still uses it, so a late "unlinked" answer cannot
/// undo a newer link.
async fn link_still_matches(store: &EnvironmentStore, expected: &EnvironmentLinkSnapshot) -> bool {
    let Ok(Some(current)) = store.read_link_snapshot().await else {
        return false;
    };
    current.ended.is_none()
        && current.environment_id == expected.environment_id
        && current.service_origin == expected.service_origin
        && current.account_id == expected.account_id
}

/// Resolves once the link no longer matches `expected`, skipping notifications that changed nothing.
async fn link_changed(
    store: &EnvironmentStore,
    relay_state: &RelayState,
    expected: &EnvironmentLinkSnapshot,
) {
    loop {
        relay_state.link_notify.notified().await;
        if !link_still_matches(store, expected).await {
            return;
        }
    }
}

/// Checks `POST /v1/environment-link`; returns `true` if the Service authoritatively reports
/// `linked == false` (and marks the local `account_link` unlinked or superseded in
/// `environment.sqlite`). Either state is permanent until the user links this computer again, so a
/// replaced daemon never takes its place back by itself (ADR-0100).
async fn verify_link_removed(
    store: &EnvironmentStore,
    client: &ServiceClient,
    snapshot: &EnvironmentLinkSnapshot,
    cancel: &CancellationToken,
) -> bool {
    let req = EnvironmentLinkStatusRequest {
        environment_id: snapshot.environment_id.clone(),
        account_id: snapshot.account_id.clone(),
        include_active: Some(true),
        public_key: None,
    };
    let res = tokio::select! {
        biased;
        () = cancel.cancelled() => return false,
        res = client.environment_link_status(&req) => res,
    };
    match res {
        Ok(status) if !status.linked => {
            let reason = if status.superseded {
                LinkEnd::Superseded
            } else {
                LinkEnd::Unlinked
            };
            tracing::info!(
                environment_id = %snapshot.environment_id,
                ?reason,
                "Service reported that this Computer is no longer linked"
            );
            let _ = store
                .mark_account_link_ended_cas(
                    &snapshot.service_origin,
                    &snapshot.account_id,
                    snapshot.linked_at,
                    EndedLink::now(reason),
                )
                .await;
            true
        }
        _ => false,
    }
}

/// Tells the Service what this Environment is on its computer (ADR-0100) and retries until the
/// Service has it. A computer linked before origins has no other way to state one, because the
/// daemon holds no Account credential.
pub async fn report_origin(
    store: EnvironmentStore,
    service_origin: ServiceOrigin,
    snapshot: EnvironmentLinkSnapshot,
    identity: Arc<EnvironmentSigner>,
    client: ServiceClient,
    link_token: CancellationToken,
) {
    let EnvironmentLinkSnapshot {
        environment_id,
        account_id,
        ..
    } = snapshot;
    loop {
        let retry =
            match resolve_environment_origin(&store, service_origin.as_str(), &account_id).await {
                Ok(origin) => {
                    let report = client.report_environment_origin(
                        &identity,
                        &environment_id,
                        &account_id,
                        &origin,
                    );
                    let reported = tokio::select! {
                        biased;
                        () = link_token.cancelled() => return,
                        res = report => res,
                    };
                    match reported {
                        Ok(()) => return,
                        Err(err) => {
                            tracing::debug!(error = %err, "environment origin report will retry");
                            if matches!(err, ServiceError::NotFound) {
                                ORIGIN_UNKNOWN_RETRY_INTERVAL
                            } else {
                                ORIGIN_RETRY_INTERVAL
                            }
                        }
                    }
                }
                Err(err) => {
                    tracing::debug!(error = %err, "environment origin will be resolved again");
                    ORIGIN_RETRY_INTERVAL
                }
            };
        tokio::select! {
            biased;
            () = link_token.cancelled() => return,
            () = tokio::time::sleep(retry) => {}
        }
    }
}

/// Keeps the name that the Service lists this Computer under, so that approvals and the local
/// catalog use the one that every client shows. The user can rename it from any device, so it is
/// read again every few minutes, and at once after a change made through this daemon.
pub async fn follow_listed_name(
    store: EnvironmentStore,
    snapshot: EnvironmentLinkSnapshot,
    identity: Arc<EnvironmentSigner>,
    client: ServiceClient,
    mut link_generation: watch::Receiver<u64>,
    link_token: CancellationToken,
) {
    let mut known: Option<String> = None;
    loop {
        let read = tokio::select! {
            biased;
            () = link_token.cancelled() => return,
            res = client.read_environment_name(&identity, &snapshot.environment_id) => res,
        };
        match read {
            Ok(name) if known.as_ref() != Some(&name) => {
                match store
                    .save_listed_name(&snapshot.service_origin, &snapshot.account_id, &name)
                    .await
                {
                    Ok(()) => known = Some(name),
                    Err(err) => tracing::debug!(error = %err, "computer name was not saved"),
                }
            }
            Ok(_) => {}
            Err(err) => tracing::debug!(error = %err, "computer name will be read again"),
        }
        tokio::select! {
            biased;
            () = link_token.cancelled() => return,
            Ok(()) = link_generation.changed() => {}
            () = tokio::time::sleep(LINK_POLL_INTERVAL) => {}
        }
    }
}

async fn publish_channel_keys_loop(
    store: EnvironmentStore,
    environment_id: EnvironmentId,
    identity: Arc<EnvironmentSigner>,
    client: ServiceClient,
    link_token: CancellationToken,
) {
    loop {
        if link_token.is_cancelled() {
            break;
        }
        let next_wait = match load_or_rotate_channel_keys(&store, &environment_id, &identity).await
        {
            Ok(keys) => {
                let publish_res = tokio::select! {
                    biased;
                    () = link_token.cancelled() => None,
                    res = client.rotate_channel_key(&environment_id, &keys.current.certificate) => Some(res),
                };
                match publish_res {
                    None => break,
                    Some(Ok(())) => CHANNEL_KEY_PUBLISH_INTERVAL,
                    Some(Err(err)) => {
                        tracing::debug!(error = %err, "channel key certificate publish will retry");
                        CHANNEL_KEY_RETRY_INTERVAL
                    }
                }
            }
            Err(err) => {
                tracing::debug!(error = %err, "channel key load/rotate will retry");
                CHANNEL_KEY_RETRY_INTERVAL
            }
        };
        tokio::select! {
            biased;
            () = link_token.cancelled() => break,
            () = tokio::time::sleep(next_wait) => {}
        }
    }
}

async fn connect_and_hold(
    router: &Arc<RelayHost>,
    client: &ServiceClient,
    snapshot: &EnvironmentLinkSnapshot,
    signer: Arc<EnvironmentSigner>,
    cached_relay_origin: &mut Option<ServiceOrigin>,
    timing: &RelayTimingConfig,
    link_token: &CancellationToken,
) -> HoldOutcome {
    let rpc_state = router;
    // Resolve Relay origin via Service discovery (ADR-0040); fall back to cached origin only if
    // discovery succeeds we refresh it so a moved Relay is always picked up.
    let relay_origin = match tokio::select! {
        biased;
        () = link_token.cancelled() => return HoldOutcome::LinkChanged,
        res = tokio::time::timeout(timing.connect_timeout, client.discover()) => res,
        () = link_changed(&rpc_state.store, &rpc_state.relay_state, snapshot) => {
            return HoldOutcome::LinkChanged;
        }
    } {
        Ok(Ok(meta)) => match ServiceOrigin::parse(&meta.relay) {
            Ok(origin) => {
                *cached_relay_origin = Some(origin.clone());
                origin
            }
            Err(_) => {
                return HoldOutcome::Disconnected {
                    was_connected: false,
                    reason: "Service discovery returned an invalid Relay origin.".to_owned(),
                };
            }
        },
        Ok(Err(err)) => {
            if let Some(cached) = cached_relay_origin.clone() {
                cached
            } else {
                return HoldOutcome::Disconnected {
                    was_connected: false,
                    reason: format!("Service discovery failed: {err}"),
                };
            }
        }
        Err(_) => {
            return HoldOutcome::Disconnected {
                was_connected: false,
                reason: "Service discovery timed out.".to_owned(),
            };
        }
    };

    let conn = match tokio::select! {
        biased;
        () = link_token.cancelled() => return HoldOutcome::LinkChanged,
        res = tokio::time::timeout(
            timing.connect_timeout,
            RelayHostConnection::connect(&relay_origin, &snapshot.environment_id, &signer, false),
        ) => res,
        () = link_changed(&rpc_state.store, &rpc_state.relay_state, snapshot) => {
            return HoldOutcome::LinkChanged;
        }
    } {
        Ok(Ok(conn)) => conn,
        Ok(Err(err)) => {
            // Clear cached origin on connect failure so next attempt re-discovers cleanly.
            *cached_relay_origin = None;
            return HoldOutcome::Disconnected {
                was_connected: false,
                reason: format!("Relay registration failed: {err}"),
            };
        }
        Err(_) => {
            *cached_relay_origin = None;
            return HoldOutcome::Disconnected {
                was_connected: false,
                reason: "Relay registration timed out.".to_owned(),
            };
        }
    };

    rpc_state.relay_state.set(RelayHealth::Connected);
    rpc_state.relay_state.note_connected();
    rpc_state.supervision.recover("relay");
    tracing::info!(
        environment_id = %snapshot.environment_id,
        relay = %relay_origin.as_str(),
        "Host daemon registered with Relay"
    );

    hold_control_link(
        router,
        client,
        snapshot,
        signer,
        timing,
        link_token,
        relay_origin,
        conn,
    )
    .await
}

#[expect(
    clippy::too_many_arguments,
    reason = "the handoff owns the established control socket"
)]
async fn hold_control_link(
    router: &Arc<RelayHost>,
    client: &ServiceClient,
    snapshot: &EnvironmentLinkSnapshot,
    signer: Arc<EnvironmentSigner>,
    timing: &RelayTimingConfig,
    link_token: &CancellationToken,
    relay_origin: ServiceOrigin,
    mut conn: RelayHostConnection,
) -> HoldOutcome {
    let rpc_state = router;
    let conn_token = link_token.child_token();
    let mut conn_tasks: JoinSet<()> = JoinSet::new();
    // Keep acknowledgements and preview responses in order. A slow socket
    // backpressures producers until the connection closes or the queue drains.
    let (webhook_ack_tx, mut webhook_ack_rx) = mpsc::channel::<String>(64);
    let active_tunnels: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));

    // On Relay ready, only drain/sync webhook routes if this Computer has persisted Webhook
    // Routines (preserves ADR-0072 zero-boot on unconfigured Computers).
    if rpc_state.runtime.has_webhooks() {
        if conn.send_text(RELAY_WEBHOOK_DRAIN).await.is_err() {
            return HoldOutcome::Disconnected {
                was_connected: true,
                reason: "Relay control socket write failed during webhook drain.".to_owned(),
            };
        }
        let runtime = Arc::clone(&rpc_state.runtime);
        let sync_token = conn_token.clone();
        conn_tasks.spawn(async move {
            tokio::select! {
                biased;
                () = sync_token.cancelled() => {}
                () = runtime.sync_webhooks() => {}
            }
        });
    }

    let mut heartbeat_tick = tokio::time::interval_at(
        tokio::time::Instant::now() + timing.heartbeat_interval,
        timing.heartbeat_interval,
    );
    heartbeat_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    let mut wake_tick = tokio::time::interval_at(
        tokio::time::Instant::now() + timing.wake_check_interval,
        timing.wake_check_interval,
    );
    wake_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    let mut link_poll_tick = tokio::time::interval_at(
        tokio::time::Instant::now() + LINK_POLL_INTERVAL,
        LINK_POLL_INTERVAL,
    );
    link_poll_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    let mut last_mono = Instant::now();
    let mut last_wall = SystemTime::now();
    let mut last_ifaces = network_addresses();
    let mut pending_ping: Option<(Instant, tokio::time::Instant)> = None;

    let outcome = loop {
        if conn_token.is_cancelled() {
            let _ = conn.close().await;
            break HoldOutcome::LinkChanged;
        }
        while conn_tasks.try_join_next().is_some() {}
        let pong_deadline = pending_ping.map(|(_, d)| d);
        tokio::select! {
            biased;
            () = conn_token.cancelled() => {
                let _ = conn.close().await;
                break HoldOutcome::LinkChanged;
            }
            () = link_changed(&rpc_state.store, &rpc_state.relay_state, snapshot) => {
                let _ = conn.close().await;
                break HoldOutcome::LinkChanged;
            }
            () = rpc_state.relay_state.wake_notify.notified() => {
                // Explicit wake/network-change signal: send urgent ping with short deadline or reconnect!
                if conn.send_ping().await.is_err() {
                    break HoldOutcome::WakeReconnect;
                }
                let now = Instant::now();
                let deadline = tokio::time::Instant::now() + timing.wake_probe_timeout;
                pending_ping = Some((now, deadline));
            }
            () = async {
                if let Some(deadline) = pong_deadline {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if pong_deadline.is_some() => {
                tracing::info!("Relay heartbeat pong timed out; reconnecting immediately");
                break HoldOutcome::WakeReconnect;
            }
            Some(frame) = webhook_ack_rx.recv() => {
                if conn.send_text(frame).await.is_err() {
                    break HoldOutcome::Disconnected {
                        was_connected: true,
                        reason: "Relay control socket write failed.".to_owned(),
                    };
                }
            }
            event = conn.next_event() => {
                match event {
                    Ok(RelayControlEvent::Pong) => {
                        if let Some((sent_at, _)) = pending_ping.take() {
                            let rtt = u64::try_from(sent_at.elapsed().as_millis()).unwrap_or(u64::MAX);
                            let clamped = rtt.min(MAX_RELAY_LATENCY_MS);
                            rpc_state.relay_state.set_latency_ms(clamped);
                            if conn.send_latency(clamped).await.is_err() {
                                break HoldOutcome::Disconnected {
                                    was_connected: true,
                                    reason: "Relay control socket write failed.".to_owned(),
                                };
                            }
                        }
                    }
                    Ok(RelayControlEvent::Pool(ticket)) => {
                        spawn_relay_data_tunnel(
                            &mut conn_tasks,
                            &active_tunnels,
                            relay_origin.clone(),
                            snapshot.environment_id.clone(),
                            ticket,
                            true,
                            Arc::clone(router),
                            Arc::clone(&signer),
                            conn_token.child_token(),
                        );
                    }
                    Ok(RelayControlEvent::Dial(ticket)) => {
                        spawn_relay_data_tunnel(
                            &mut conn_tasks,
                            &active_tunnels,
                            relay_origin.clone(),
                            snapshot.environment_id.clone(),
                            ticket,
                            false,
                            Arc::clone(router),
                            Arc::clone(&signer),
                            conn_token.child_token(),
                        );
                    }
                    Ok(RelayControlEvent::Text(text)) => {
                        if let Some(raw_json) = text.strip_prefix(RELAY_PREVIEW_REQUEST) {
                            if let Ok(req) = serde_json::from_str::<PreviewProxyRequest>(raw_json) {
                                let broker = rpc_state.live_preview.clone();
                                let ctrl_tx = webhook_ack_tx.clone();
                                let task_token = conn_token.child_token();
                                conn_tasks.spawn(async move {
                                    tokio::select! {
                                        biased;
                                        () = task_token.cancelled() => {}
                                        resp = broker.handle_tunneled_request(req) => {
                                            let resp: PreviewProxyResponse = resp;
                                            if let Ok(encoded) = serde_json::to_string(&resp) {
                                                let _ = ctrl_tx.send(format!(
                                                    "{RELAY_PREVIEW_RESPONSE}{encoded}"
                                                )).await;
                                            }
                                        }
                                    }
                                });
                            }
                        } else if let Some(raw_json) = text.strip_prefix(RELAY_WEBHOOK_DELIVER) {
                            let payload = raw_json.to_owned();
                            let runtime = Arc::clone(&rpc_state.runtime);
                            let ack_tx = webhook_ack_tx.clone();
                            let task_token = conn_token.child_token();
                            conn_tasks.spawn(async move {
                                tokio::select! {
                                    biased;
                                    () = task_token.cancelled() => {}
                                    receipt = runtime.deliver_webhook(&payload) => {
                                        if let Some(id) = receipt.filter(|id| is_relay_id(id)) {
                                            let _ = ack_tx.send(format!("{RELAY_WEBHOOK_ACK}{id}")).await;
                                        }
                                    }
                                }
                            });
                        }
                    }
                    Ok(RelayControlEvent::Closed) => {
                        break HoldOutcome::Disconnected {
                            was_connected: true,
                            reason: "The Relay connection closed.".to_owned(),
                        };
                    }
                    Err(err) => {
                        break HoldOutcome::Disconnected {
                            was_connected: true,
                            reason: format!("Relay connection error: {err}"),
                        };
                    }
                }
            }
            _ = heartbeat_tick.tick() => {
                if pending_ping.is_none() {
                    if conn.send_ping().await.is_err() {
                        break HoldOutcome::Disconnected {
                            was_connected: true,
                            reason: "Relay heartbeat ping failed.".to_owned(),
                        };
                    }
                    pending_ping = Some((
                        Instant::now(),
                        tokio::time::Instant::now() + timing.pong_timeout,
                    ));
                }
            }
            _ = wake_tick.tick() => {
                let now_mono = Instant::now();
                let now_wall = SystemTime::now();
                let mono_elapsed = now_mono.saturating_duration_since(last_mono);
                let clock_jumped = match now_wall.duration_since(last_wall) {
                    Ok(wall_elapsed) => wall_elapsed > mono_elapsed + CLOCK_JUMP_THRESHOLD,
                    Err(_) => true,
                };
                last_mono = now_mono;
                last_wall = now_wall;

                let current_ifaces = network_addresses();
                let network_changed = current_ifaces != last_ifaces;
                last_ifaces = current_ifaces;

                if clock_jumped || network_changed {
                    tracing::info!(
                        clock_jumped,
                        network_changed,
                        "detected sleep wake or network change; probing Relay immediately"
                    );
                    if conn.send_ping().await.is_err() {
                        break HoldOutcome::WakeReconnect;
                    }
                    let deadline = tokio::time::Instant::now() + timing.wake_probe_timeout;
                    pending_ping = Some((Instant::now(), deadline));
                }
            }
            _ = link_poll_tick.tick() => {
                if verify_link_removed(&rpc_state.store, client, snapshot, &conn_token).await {
                    let _ = conn.close().await;
                    break HoldOutcome::UnlinkedRemotely;
                }
            }
        }
    };

    // Cancel every open pooled/paired data tunnel and Noise NK session tied to this control socket,
    // then wait for the connection JoinSet to drain cleanly.
    conn_token.cancel();
    drop(webhook_ack_rx);
    while let Some(res) = conn_tasks.join_next().await {
        let _ = res;
    }
    outcome
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn spawn_relay_data_tunnel(
    tasks: &mut JoinSet<()>,
    active_tunnels: &Arc<Mutex<HashSet<String>>>,
    relay_origin: ServiceOrigin,
    environment_id: EnvironmentId,
    ticket: String,
    pooled: bool,
    router: Arc<RelayHost>,
    identity: Arc<EnvironmentSigner>,
    session_token: CancellationToken,
) {
    if !is_relay_id(&ticket) {
        return;
    }
    {
        let mut set = active_tunnels.lock_unpoisoned();
        if set.contains(&ticket) || set.len() >= MAX_ACTIVE_TUNNELS {
            return;
        }
        set.insert(ticket.clone());
    }
    let cleanup_set = Arc::clone(active_tunnels);
    let cleanup_ticket = ticket.clone();
    tasks.spawn(async move {
        let Ok(Ok(mut data_channel)) = (tokio::select! {
            biased;
            () = session_token.cancelled() => {
                cleanup_set.lock_unpoisoned().remove(&cleanup_ticket);
                return;
            }
            res = tokio::time::timeout(
                Duration::from_millis(RELAY_V2_DIAL_TIMEOUT_MS),
                RelayDataChannel::connect_host(&relay_origin, &environment_id, &ticket),
            ) => res,
        }) else {
            cleanup_set.lock_unpoisoned().remove(&cleanup_ticket);
            return;
        };

        let dial_timeout = (!pooled).then_some(Duration::from_millis(RELAY_V2_DIAL_TIMEOUT_MS));
        let closer = data_channel.closer();
        let paired_ok = tokio::select! {
            biased;
            () = session_token.cancelled() => {
                closer.close("relay control socket disconnected");
                false
            }
            res = data_channel.wait_paired(dial_timeout) => res.is_ok(),
        };
        if paired_ok && let Ok(carrier) = relay_data_channel_to_carrier(data_channel) {
            accept_relay_channel_with_token(
                carrier,
                router,
                environment_id,
                identity,
                session_token,
            )
            .await;
        }

        cleanup_set.lock_unpoisoned().remove(&cleanup_ticket);
    });
}

/// Snapshot that changes when the computer switches networks (Wi-Fi, Ethernet, VPN, or hotspot).
#[cfg(unix)]
fn network_addresses() -> Vec<InterfaceAddress> {
    SystemNetworkMonitor.active_addresses().unwrap_or_default()
}

#[cfg(not(unix))]
fn network_addresses() -> Vec<String> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const SERVICE: &str = "https://api.sigo.test";

    async fn linked(account: &str) -> (PathBuf, EnvironmentStore, EnvironmentLinkSnapshot) {
        let dir = PathBuf::from("/tmp").join(format!("sigo-relay-link-{}", uuid::Uuid::new_v4()));
        sigo_host_state::ensure_private_socket_dir(&dir).unwrap();
        let store = EnvironmentStore::new(&dir);
        store.load_or_create_environment_id().await.unwrap();
        store
            .save_account_link(SERVICE, &account.parse().unwrap(), None)
            .await
            .unwrap();
        let snapshot = store.read_link_snapshot().await.unwrap().unwrap();
        (dir, store, snapshot)
    }

    #[tokio::test]
    async fn linking_the_same_account_again_keeps_the_connection() {
        let (dir, store, snapshot) = linked("acct-1").await;
        let state = RelayState::new();
        store
            .save_account_link(SERVICE, &"acct-1".parse().unwrap(), None)
            .await
            .unwrap();
        let relinked = store.read_link_snapshot().await.unwrap().unwrap();
        assert!(relinked.linked_at > snapshot.linked_at);
        assert!(link_still_matches(&store, &snapshot).await);

        state.notify_link_changed();
        let waited = tokio::time::timeout(
            Duration::from_millis(50),
            link_changed(&store, &state, &snapshot),
        );
        assert!(
            waited.await.is_err(),
            "an unchanged link ended the connection"
        );

        store
            .save_account_link(SERVICE, &"acct-2".parse().unwrap(), None)
            .await
            .unwrap();
        state.notify_link_changed();
        tokio::time::timeout(
            Duration::from_secs(1),
            link_changed(&store, &state, &snapshot),
        )
        .await
        .unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_late_unlinked_answer_cannot_undo_a_newer_link() {
        let (dir, store, old) = linked("acct-1").await;
        store
            .save_account_link(SERVICE, &"acct-1".parse().unwrap(), None)
            .await
            .unwrap();
        let _ = store
            .mark_account_link_ended_cas(
                SERVICE,
                &"acct-1".parse().unwrap(),
                old.linked_at,
                EndedLink {
                    at: 1,
                    reason: LinkEnd::Unlinked,
                },
            )
            .await;
        assert!(link_still_matches(&store, &old).await);

        let current = store.read_link_snapshot().await.unwrap().unwrap();
        let _ = store
            .mark_account_link_ended_cas(
                SERVICE,
                &"acct-1".parse().unwrap(),
                current.linked_at,
                EndedLink {
                    at: 1,
                    reason: LinkEnd::Unlinked,
                },
            )
            .await;
        assert!(!link_still_matches(&store, &old).await);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn link_change_notifies_watch_generation_and_notify() {
        let state = RelayState::new();
        let mut generations = state.link_generation();
        let notified = state.link_notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        state.notify_link_changed();
        assert!(generations.changed().await.is_ok());
        assert_eq!(*generations.borrow(), 1);
        tokio::time::timeout(Duration::from_secs(1), notified)
            .await
            .expect("link notify must wake waiters");
    }
}
