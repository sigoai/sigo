//! Supervised background Relay v2 host registration connector, Account link poller,
//! channel-key publisher, and fast wake/network-change reconnect driver (ADR-0072).
//!
//! Strictly started AFTER the local Unix socket is listening so TLS/aws-lc-rs initialization
//! stays off the daemon start-to-`hello` hot path. Completely dormant (zero timers, zero wakeups)
//! when the computer is not linked to an account.

use sigo_types::secret::SecretBytes;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

#[cfg(unix)]
use sigo_platform::net::{InterfaceAddress, NetworkMonitor, SystemNetworkMonitor};
use sigo_protocol::environment::v1::{DegradedCapabilityCode, RelayHealthState};
use sigo_service_client::environments::EnvironmentLinkStatusRequest;
use sigo_service_client::relay::{
    MAX_RELAY_CHANNELS, MAX_RELAY_LATENCY_MS, RELAY_V2_DIAL_LIMIT, RELAY_V2_DIAL_TIMEOUT_MS,
    RELAY_V2_POOL_SIZE, RelayControlEvent, RelayDataChannel, RelayHostConnection, is_relay_id,
};
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::webhooks::{
    RELAY_WEBHOOK_ACK, RELAY_WEBHOOK_DELIVER, RELAY_WEBHOOK_DRAIN,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::StoreError;
use sigo_types::sync::MutexExt;
use tokio::sync::{Notify, mpsc, watch};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::live_preview::{
    PreviewProxyRequest, PreviewProxyResponse, RELAY_PREVIEW_REQUEST, RELAY_PREVIEW_RESPONSE,
};
use crate::relay_responder::{accept_relay_channel_with_token, relay_data_channel_to_carrier};
use crate::rpc_router::DaemonRouter;
use crate::runtime_supervisor::has_webhook_endpoints;
use sigo_host_core::load_or_rotate_channel_keys;
use sigo_host_core::{
    EndedLink, EnvironmentStore, EnvironmentStoreError, LinkEnd, resolve_environment_origin,
};

const CHANNEL_KEY_PUBLISH_INTERVAL: Duration = Duration::from_hours(1);
const CHANNEL_KEY_RETRY_INTERVAL: Duration = Duration::from_secs(60);
const ORIGIN_RETRY_INTERVAL: Duration = Duration::from_secs(60);
/// Wait after a Service that does not know the route yet, or no longer knows the link.
const ORIGIN_UNKNOWN_RETRY_INTERVAL: Duration = Duration::from_hours(1);
const LINK_POLL_INTERVAL: Duration = Duration::from_mins(5);
const CLOCK_JUMP_THRESHOLD: Duration = Duration::from_secs(2);
const MAX_ACTIVE_TUNNELS: usize = MAX_RELAY_CHANNELS + RELAY_V2_POOL_SIZE + RELAY_V2_DIAL_LIMIT;

/// Configurable timing knobs for Relay heartbeat, wake detection, and fast reconnect.
#[derive(Debug, Clone)]
pub(crate) struct RelayTimingConfig {
    pub heartbeat_interval: Duration,
    pub pong_timeout: Duration,
    pub wake_probe_timeout: Duration,
    pub wake_check_interval: Duration,
    pub initial_reconnect_delay: Duration,
    pub max_reconnect_delay: Duration,
    pub connect_timeout: Duration,
}

impl Default for RelayTimingConfig {
    fn default() -> Self {
        Self {
            heartbeat_interval: Duration::from_secs(10),
            pong_timeout: Duration::from_millis(2_500),
            wake_probe_timeout: Duration::from_millis(400),
            wake_check_interval: Duration::from_secs(1),
            initial_reconnect_delay: Duration::from_millis(50),
            max_reconnect_delay: Duration::from_secs(8),
            connect_timeout: Duration::from_secs(5),
        }
    }
}

/// Local account link + identity snapshot read from `environment.sqlite` (read-only).
#[derive(Debug, Clone)]
pub(crate) struct LinkedEnvironmentSnapshot {
    pub environment_id: String,
    pub service_origin: String,
    pub account_id: String,
    pub linked_at: i64,
    pub ended: Option<EndedLink>,
    pub identity_pkcs8: Option<SecretBytes>,
    pub trusted_devices: u32,
}

/// Shared observable state and wake/relink control handle of the Relay module.
#[derive(Clone)]
pub struct RelayState {
    health: Arc<AtomicI32>,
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
            health: Arc::new(AtomicI32::new(RelayHealthState::Unconfigured as i32)),
            last_latency_ms: Arc::new(AtomicI64::new(-1)),
            reconnect_count: Arc::new(AtomicU64::new(0)),
            link_notify: Arc::new(Notify::new()),
            wake_notify: Arc::new(Notify::new()),
            link_generation,
        }
    }

    pub fn set(&self, state: RelayHealthState) {
        self.health.store(state as i32, Ordering::SeqCst);
    }

    pub fn get(&self) -> RelayHealthState {
        RelayHealthState::try_from(self.health.load(Ordering::SeqCst))
            .unwrap_or(RelayHealthState::Unknown)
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
    pub fn link_generation(&self) -> watch::Receiver<u64> {
        self.link_generation.subscribe()
    }

    /// Signals an OS wake or network change so an active Relay connection probes/reconnects
    /// immediately (targeting p95 <= 1.5 s recovery).
    pub fn trigger_wake_reconnect(&self) {
        self.wake_notify.notify_one();
    }
}

/// Reads environment link metadata from `environment.sqlite` (and trusted device count from
/// `access.sqlite` if present) without creating or mutating any database files.
///
/// Uses ADR-0068 read-write + `PRAGMA query_only = ON` so closed WAL databases without sidecar
/// files are readable without mutating the database.
pub(crate) async fn read_environment_snapshot(
    state_dir: &Path,
) -> Result<Option<LinkedEnvironmentSnapshot>, EnvironmentStoreError> {
    let Some(snapshot) = EnvironmentStore::new(state_dir)
        .read_link_snapshot()
        .await?
    else {
        return Ok(None);
    };
    let trusted_devices = read_trusted_device_count(state_dir).await;

    Ok(Some(LinkedEnvironmentSnapshot {
        environment_id: snapshot.environment_id,
        service_origin: snapshot.service_origin,
        account_id: snapshot.account_id,
        linked_at: snapshot.linked_at,
        ended: snapshot.ended,
        identity_pkcs8: snapshot.identity_pkcs8,
        trusted_devices,
    }))
}

async fn read_trusted_device_count(state_dir: &Path) -> u32 {
    sigo_access::OfflineAccess::new(sigo_access::Config::new(state_dir))
        .trusted_device_count()
        .await
}

/// Spawns the supervised Relay host connector under `relay_token` (`daemon_token ->
/// relay_subsystem_token -> session_token -> rpc_call_token`) tracked in `tracker`.
pub(crate) fn spawn_relay_supervisor_tracked(
    router: Arc<DaemonRouter>,
    timing: RelayTimingConfig,
    relay_token: CancellationToken,
    tracker: &TaskTracker,
) {
    let rpc_state = Arc::clone(router.host());
    tracker.spawn(async move {
        loop {
            if relay_token.is_cancelled() {
                break;
            }

            let snapshot = match read_environment_snapshot(&rpc_state.state_dir).await {
                Ok(Some(snap)) if snap.ended.is_none() => snap,
                Ok(_) => {
                    rpc_state.relay_state.set(RelayHealthState::Unconfigured);
                    rpc_state.supervision.recover("relay");
                    rpc_state.supervision.recover("environment_store");
                    // Completely dormant while unlinked: wait only for explicit link refresh or shutdown.
                    tokio::select! {
                        biased;
                        () = relay_token.cancelled() => break,
                        () = rpc_state.relay_state.link_notify.notified() => continue,
                    }
                }
                Err(err) => {
                    let recovery = match &err {
                        EnvironmentStoreError::Store(StoreError::MigrationDrift(drift)) => {
                            drift.recovery_action()
                        }
                        _ => "sigo doctor".to_owned(),
                    };
                    rpc_state.relay_state.set(RelayHealthState::Unknown);
                    rpc_state.supervision.degrade(
                        "environment_store",
                        DegradedCapabilityCode::StoreDegraded,
                        format!("Could not read environment.sqlite: {err}"),
                        recovery,
                    );
                    tokio::select! {
                        biased;
                        () = relay_token.cancelled() => break,
                        () = rpc_state.relay_state.link_notify.notified() => continue,
                    }
                }
            };

            rpc_state.supervision.recover("environment_store");

            let Some(pkcs8) = snapshot.identity_pkcs8.clone() else {
                rpc_state.relay_state.set(RelayHealthState::Unconfigured);
                rpc_state.supervision.degrade(
                    "relay",
                    DegradedCapabilityCode::CredentialUnavailable,
                    "Missing Environment identity key for Relay.",
                    "sigo computer link",
                );
                tokio::select! {
                    biased;
                    () = relay_token.cancelled() => break,
                    () = rpc_state.relay_state.link_notify.notified() => continue,
                }
            };

            let Ok(service_origin) = ServiceOrigin::parse(&snapshot.service_origin) else {
                rpc_state.relay_state.set(RelayHealthState::Unconfigured);
                rpc_state.supervision.degrade(
                    "relay",
                    DegradedCapabilityCode::RelayDisconnected,
                    "Invalid Service origin recorded for this Computer.",
                    "sigo computer link",
                );
                tokio::select! {
                    biased;
                    () = relay_token.cancelled() => break,
                    () = rpc_state.relay_state.link_notify.notified() => continue,
                }
            };

            let signer = match EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()) {
                Ok(signer) => Arc::new(signer),
                Err(err) => {
                    rpc_state.relay_state.set(RelayHealthState::Disconnected);
                    rpc_state.supervision.degrade(
                        "relay",
                        DegradedCapabilityCode::CredentialUnavailable,
                        format!("Could not load Relay signing key: {err}"),
                        "sigo computer link",
                    );
                    tokio::select! {
                        biased;
                        () = relay_token.cancelled() => break,
                        () = rpc_state.relay_state.link_notify.notified() => continue,
                    }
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
    });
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
    router: &Arc<DaemonRouter>,
    snapshot: LinkedEnvironmentSnapshot,
    service_origin: ServiceOrigin,
    signer: Arc<EnvironmentSigner>,
    timing: &RelayTimingConfig,
    relay_token: &CancellationToken,
) {
    let rpc_state = router.host();
    let client = match ServiceClient::with_timeout(service_origin.clone(), timing.connect_timeout) {
        Ok(c) => c,
        Err(err) => {
            rpc_state.relay_state.set(RelayHealthState::Disconnected);
            rpc_state.supervision.degrade(
                "relay",
                DegradedCapabilityCode::RelayDisconnected,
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
    if verify_link_removed(&rpc_state.state_dir, &client, &snapshot, relay_token).await {
        rpc_state.relay_state.set(RelayHealthState::Unconfigured);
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
        rpc_state.state_dir.clone(),
        snapshot.environment_id.clone(),
        Arc::clone(&signer),
        client.clone(),
        link_token.clone(),
    ));
    link_tracker.spawn(report_origin(
        rpc_state.state_dir.clone(),
        service_origin,
        snapshot.clone(),
        Arc::clone(&signer),
        client.clone(),
        link_token.clone(),
    ));

    link_tracker.spawn(follow_listed_name(
        rpc_state.state_dir.clone(),
        snapshot.clone(),
        Arc::clone(&signer),
        client.clone(),
        rpc_state.relay_state.link_generation(),
        link_token.clone(),
    ));

    rpc_state.relay_state.set(RelayHealthState::Disconnected);
    let mut backoff = timing.initial_reconnect_delay;
    let mut cached_relay_origin: Option<ServiceOrigin> = None;

    loop {
        if link_token.is_cancelled() {
            break;
        }
        // Re-check local sqlite link state before each connect attempt.
        if !link_still_matches(&rpc_state.state_dir, &snapshot).await {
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
                rpc_state.relay_state.set(RelayHealthState::Unconfigured);
                rpc_state.supervision.recover("relay");
                break;
            }
            HoldOutcome::WakeReconnect => {
                rpc_state.relay_state.set(RelayHealthState::Disconnected);
                rpc_state.supervision.degrade(
                    "relay",
                    DegradedCapabilityCode::RelayDisconnected,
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
                rpc_state.relay_state.set(RelayHealthState::Disconnected);
                rpc_state.supervision.degrade(
                    "relay",
                    DegradedCapabilityCode::RelayDisconnected,
                    reason,
                    "sigo daemon logs",
                );

                // Check whether the disconnect happened because the Computer was unlinked remotely.
                if verify_link_removed(&rpc_state.state_dir, &client, &snapshot, &link_token).await
                {
                    rpc_state.relay_state.set(RelayHealthState::Unconfigured);
                    rpc_state.supervision.recover("relay");
                    break;
                }
                if link_token.is_cancelled()
                    || !link_still_matches(&rpc_state.state_dir, &snapshot).await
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
                        if !link_still_matches(&rpc_state.state_dir, &snapshot).await {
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
async fn link_still_matches(state_dir: &Path, expected: &LinkedEnvironmentSnapshot) -> bool {
    let Ok(Some(current)) = read_environment_snapshot(state_dir).await else {
        return false;
    };
    current.ended.is_none()
        && current.environment_id == expected.environment_id
        && current.service_origin == expected.service_origin
        && current.account_id == expected.account_id
}

/// Resolves once the link no longer matches `expected`, skipping notifications that changed nothing.
async fn link_changed(
    state_dir: &Path,
    relay_state: &RelayState,
    expected: &LinkedEnvironmentSnapshot,
) {
    loop {
        relay_state.link_notify.notified().await;
        if !link_still_matches(state_dir, expected).await {
            return;
        }
    }
}

/// Checks `POST /v1/environment-link`; returns `true` if the Service authoritatively reports
/// `linked == false` (and marks the local `account_link` unlinked or superseded in
/// `environment.sqlite`). Either state is permanent until the user links this computer again, so a
/// replaced daemon never takes its place back by itself (ADR-0100).
async fn verify_link_removed(
    state_dir: &Path,
    client: &ServiceClient,
    snapshot: &LinkedEnvironmentSnapshot,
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
            let _ = EnvironmentStore::new(state_dir)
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
pub(crate) async fn report_origin(
    state_dir: PathBuf,
    service_origin: ServiceOrigin,
    snapshot: LinkedEnvironmentSnapshot,
    identity: Arc<EnvironmentSigner>,
    client: ServiceClient,
    link_token: CancellationToken,
) {
    let store = EnvironmentStore::new(state_dir);
    let LinkedEnvironmentSnapshot {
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
pub(crate) async fn follow_listed_name(
    state_dir: PathBuf,
    snapshot: LinkedEnvironmentSnapshot,
    identity: Arc<EnvironmentSigner>,
    client: ServiceClient,
    mut link_generation: watch::Receiver<u64>,
    link_token: CancellationToken,
) {
    let store = EnvironmentStore::new(state_dir);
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
    state_dir: PathBuf,
    environment_id: String,
    identity: Arc<EnvironmentSigner>,
    client: ServiceClient,
    link_token: CancellationToken,
) {
    let Ok(environment_id) = environment_id.parse::<sigo_types::id::EnvironmentId>() else {
        return;
    };
    loop {
        if link_token.is_cancelled() {
            break;
        }
        let next_wait = match load_or_rotate_channel_keys(&state_dir, &environment_id, &identity)
            .await
        {
            Ok(keys) => {
                let publish_res = tokio::select! {
                    biased;
                    () = link_token.cancelled() => None,
                    res = client.rotate_channel_key(environment_id.as_str(), &keys.current.certificate) => Some(res),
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

#[expect(clippy::too_many_lines, reason = "split in SIGO-1249")]
async fn connect_and_hold(
    router: &Arc<DaemonRouter>,
    client: &ServiceClient,
    snapshot: &LinkedEnvironmentSnapshot,
    signer: Arc<EnvironmentSigner>,
    cached_relay_origin: &mut Option<ServiceOrigin>,
    timing: &RelayTimingConfig,
    link_token: &CancellationToken,
) -> HoldOutcome {
    let rpc_state = router.host();
    // Resolve Relay origin via Service discovery (ADR-0040); fall back to cached origin only if
    // discovery succeeds we refresh it so a moved Relay is always picked up.
    let relay_origin = match tokio::select! {
        biased;
        () = link_token.cancelled() => return HoldOutcome::LinkChanged,
        res = tokio::time::timeout(timing.connect_timeout, client.discover()) => res,
        () = link_changed(&rpc_state.state_dir, &rpc_state.relay_state, snapshot) => {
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

    let mut conn = match tokio::select! {
        biased;
        () = link_token.cancelled() => return HoldOutcome::LinkChanged,
        res = tokio::time::timeout(
            timing.connect_timeout,
            RelayHostConnection::connect(&relay_origin, &snapshot.environment_id, &signer, false),
        ) => res,
        () = link_changed(&rpc_state.state_dir, &rpc_state.relay_state, snapshot) => {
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

    rpc_state.relay_state.set(RelayHealthState::Connected);
    rpc_state.relay_state.note_connected();
    rpc_state.supervision.recover("relay");
    tracing::info!(
        environment_id = %snapshot.environment_id,
        relay = %relay_origin.as_str(),
        "Host daemon registered with Relay"
    );

    let conn_token = link_token.child_token();
    let mut conn_tasks: JoinSet<()> = JoinSet::new();
    let (webhook_ack_tx, mut webhook_ack_rx) = mpsc::unbounded_channel::<String>();
    let active_tunnels: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));

    // On Relay ready, only drain/sync webhook routes if this Computer has persisted Webhook
    // Routines (preserves ADR-0072 zero-boot on unconfigured Computers).
    if has_webhook_endpoints(&rpc_state.state_dir) {
        if conn.send_text(RELAY_WEBHOOK_DRAIN).await.is_err() {
            return HoldOutcome::Disconnected {
                was_connected: true,
                reason: "Relay control socket write failed during webhook drain.".to_owned(),
            };
        }
        let runtime = rpc_state.runtime.clone();
        let sync_token = conn_token.clone();
        conn_tasks.spawn(async move {
            tokio::select! {
                biased;
                () = sync_token.cancelled() => {}
                _ = runtime.sync_relay_webhooks() => {}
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
            () = link_changed(&rpc_state.state_dir, &rpc_state.relay_state, snapshot) => {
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
                                let broker = rpc_state.runtime.live_preview().clone();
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
                                                ));
                                            }
                                        }
                                    }
                                });
                            }
                        } else if let Some(raw_json) = text.strip_prefix(RELAY_WEBHOOK_DELIVER) {
                            let payload = raw_json.to_owned();
                            let runtime = rpc_state.runtime.clone();
                            let ack_tx = webhook_ack_tx.clone();
                            let task_token = conn_token.child_token();
                            conn_tasks.spawn(async move {
                                tokio::select! {
                                    biased;
                                    () = task_token.cancelled() => {}
                                    res = runtime.deliver_relay_webhook(&payload) => match res {
                                        Ok(res) if res.ack && is_relay_id(&res.delivery_id) => {
                                            let _ = ack_tx.send(format!(
                                                "{RELAY_WEBHOOK_ACK}{}",
                                                res.delivery_id
                                            ));
                                        }
                                        Ok(_) => {}
                                        Err(err) => {
                                            tracing::warn!(
                                                error = %err,
                                                "Relay webhook delivery deferred; leaving unacked for retry"
                                            );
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
                if verify_link_removed(&rpc_state.state_dir, client, snapshot, &conn_token).await {
                    let _ = conn.close().await;
                    break HoldOutcome::UnlinkedRemotely;
                }
            }
        }
    };

    // Cancel every open pooled/paired data tunnel and Noise NK session tied to this control socket,
    // then wait for the connection JoinSet to drain cleanly.
    conn_token.cancel();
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
    environment_id: String,
    ticket: String,
    pooled: bool,
    router: Arc<DaemonRouter>,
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

    const SERVICE: &str = "https://api.sigo.test";

    async fn linked(account: &str) -> (PathBuf, EnvironmentStore, LinkedEnvironmentSnapshot) {
        let dir = PathBuf::from("/tmp").join(format!("sigo-relay-link-{}", uuid::Uuid::new_v4()));
        sigo_host_core::ensure_private_socket_dir(&dir).unwrap();
        let store = EnvironmentStore::new(&dir);
        store.load_or_create_environment_id().await.unwrap();
        store
            .save_account_link(SERVICE, account, None)
            .await
            .unwrap();
        let snapshot = read_environment_snapshot(&dir).await.unwrap().unwrap();
        (dir, store, snapshot)
    }

    #[tokio::test]
    async fn linking_the_same_account_again_keeps_the_connection() {
        let (dir, store, snapshot) = linked("acct-1").await;
        let state = RelayState::new();
        store
            .save_account_link(SERVICE, "acct-1", None)
            .await
            .unwrap();
        let relinked = read_environment_snapshot(&dir).await.unwrap().unwrap();
        assert!(relinked.linked_at > snapshot.linked_at);
        assert!(link_still_matches(&dir, &snapshot).await);

        state.notify_link_changed();
        let waited = tokio::time::timeout(
            Duration::from_millis(50),
            link_changed(&dir, &state, &snapshot),
        );
        assert!(
            waited.await.is_err(),
            "an unchanged link ended the connection"
        );

        store
            .save_account_link(SERVICE, "acct-2", None)
            .await
            .unwrap();
        state.notify_link_changed();
        tokio::time::timeout(
            Duration::from_secs(1),
            link_changed(&dir, &state, &snapshot),
        )
        .await
        .unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_late_unlinked_answer_cannot_undo_a_newer_link() {
        let (dir, store, old) = linked("acct-1").await;
        store
            .save_account_link(SERVICE, "acct-1", None)
            .await
            .unwrap();
        let _ = store
            .mark_account_link_ended_cas(
                SERVICE,
                "acct-1",
                old.linked_at,
                EndedLink {
                    at: 1,
                    reason: LinkEnd::Unlinked,
                },
            )
            .await;
        assert!(link_still_matches(&dir, &old).await);

        let current = read_environment_snapshot(&dir).await.unwrap().unwrap();
        let _ = store
            .mark_account_link_ended_cas(
                SERVICE,
                "acct-1",
                current.linked_at,
                EndedLink {
                    at: 1,
                    reason: LinkEnd::Unlinked,
                },
            )
            .await;
        assert!(!link_still_matches(&dir, &old).await);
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
