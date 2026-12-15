//! Supervised background Relay v2 host registration connector, Account link poller,
//! channel-key publisher, and fast wake/network-change reconnect driver (ADR-0072).
//!
//! Strictly started AFTER the local Unix socket is listening so TLS/aws-lc-rs initialization
//! stays off the daemon start-to-`hello` hot path. Completely dormant (zero timers, zero wakeups)
//! when the computer is not linked to an account.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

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
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::open_query_only_existing;
use tokio::sync::{Notify, mpsc, watch};

use crate::computer::mark_account_link_unlinked_cas;
use crate::health::now_unix_ms;
use crate::live_preview::{
    PreviewProxyRequest, PreviewProxyResponse, RELAY_PREVIEW_REQUEST, RELAY_PREVIEW_RESPONSE,
};
use crate::relay_responder::{
    accept_relay_channel, load_or_rotate_channel_keys, relay_data_channel_to_carrier,
};
use crate::rpc_server::DaemonRpcState;
use crate::runtime_supervisor::has_webhook_endpoints;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const ACCESS_DB_FILE: &str = "access.sqlite";
const CHANNEL_KEY_PUBLISH_INTERVAL: Duration = Duration::from_secs(60 * 60);
const CHANNEL_KEY_RETRY_INTERVAL: Duration = Duration::from_secs(60);
const LINK_POLL_INTERVAL: Duration = Duration::from_secs(5 * 60);
const CLOCK_JUMP_THRESHOLD: Duration = Duration::from_secs(2);
const MAX_ACTIVE_TUNNELS: usize = MAX_RELAY_CHANNELS + RELAY_V2_POOL_SIZE + RELAY_V2_DIAL_LIMIT;

/// Configurable timing knobs for Relay heartbeat, wake detection, and fast reconnect.
#[derive(Debug, Clone)]
pub struct RelayTimingConfig {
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
pub struct LinkedEnvironmentSnapshot {
    pub environment_id: String,
    pub service_origin: String,
    pub account_id: String,
    pub linked_at: i64,
    pub unlinked_at: Option<i64>,
    pub identity_pkcs8: Option<Vec<u8>>,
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
}

impl Default for RelayState {
    fn default() -> Self {
        Self::new()
    }
}

impl RelayState {
    pub fn new() -> Self {
        Self {
            health: Arc::new(AtomicI32::new(RelayHealthState::Unconfigured as i32)),
            last_latency_ms: Arc::new(AtomicI64::new(-1)),
            reconnect_count: Arc::new(AtomicU64::new(0)),
            link_notify: Arc::new(Notify::new()),
            wake_notify: Arc::new(Notify::new()),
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
            latency_ms.min(MAX_RELAY_LATENCY_MS) as i64,
            Ordering::SeqCst,
        );
    }

    pub fn last_latency_ms(&self) -> Option<u64> {
        let v = self.last_latency_ms.load(Ordering::SeqCst);
        (v >= 0).then_some(v as u64)
    }

    pub fn reconnect_count(&self) -> u64 {
        self.reconnect_count.load(Ordering::SeqCst)
    }

    fn note_connected(&self) {
        self.reconnect_count.fetch_add(1, Ordering::SeqCst);
    }

    /// Wakes the Relay supervisor to immediately re-read `account_link` from `environment.sqlite`.
    pub fn notify_link_changed(&self) {
        self.link_notify.notify_one();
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
pub fn read_environment_snapshot(
    state_dir: &Path,
) -> Result<Option<LinkedEnvironmentSnapshot>, String> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return Ok(None);
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_secs(2))
        .map_err(|err| err.to_string())?;

    let environment_id: Option<String> = conn
        .query_row("SELECT id FROM environment WHERE singleton = 1", [], |r| {
            r.get(0)
        })
        .ok();

    let link: Option<(String, String, i64, Option<i64>)> = conn
        .query_row(
            "SELECT service, account_id, linked_at, unlinked_at FROM account_link WHERE singleton = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .ok();

    let identity_pkcs8: Option<Vec<u8>> = conn
        .query_row(
            "SELECT secret FROM relay_identity WHERE singleton = 1",
            [],
            |r| r.get(0),
        )
        .ok();

    let trusted_devices = read_trusted_device_count(state_dir, &conn);

    let Some((service_origin, account_id, linked_at, unlinked_at)) = link else {
        return Ok(None);
    };
    let Some(environment_id) = environment_id else {
        return Ok(None);
    };

    Ok(Some(LinkedEnvironmentSnapshot {
        environment_id,
        service_origin,
        account_id,
        linked_at,
        unlinked_at,
        identity_pkcs8,
        trusted_devices,
    }))
}

fn read_trusted_device_count(state_dir: &Path, env_conn: &rusqlite::Connection) -> u32 {
    let access_path = state_dir.join(ACCESS_DB_FILE);
    if access_path.exists()
        && let Ok(conn) = open_query_only_existing(&access_path, -1024, Duration::from_millis(500))
        && let Ok(count) =
            conn.query_row("SELECT COUNT(*) FROM devices", [], |r| r.get::<_, u32>(0))
    {
        return count;
    }
    env_conn
        .query_row(
            "SELECT COUNT(*) FROM trusted_devices WHERE revoked_at IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0)
}

/// Spawns the supervised Relay host connector, account link poller, and Noise NK tunnel acceptor.
///
/// Strictly dormant (zero timers, zero wakeups, zero `aws-lc-rs` init) when the computer is not
/// linked to an account; wakes immediately when `relay_state.notify_link_changed()` is called.
pub fn spawn_relay_supervisor(rpc_state: Arc<DaemonRpcState>, shutdown: watch::Receiver<bool>) {
    spawn_relay_supervisor_with_timing(rpc_state, RelayTimingConfig::default(), shutdown);
}

/// Variant of [`spawn_relay_supervisor`] accepting custom [`RelayTimingConfig`] for deterministic
/// wake/reconnect integration tests and benchmarks.
pub fn spawn_relay_supervisor_with_timing(
    rpc_state: Arc<DaemonRpcState>,
    timing: RelayTimingConfig,
    mut shutdown: watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        loop {
            if *shutdown.borrow() {
                break;
            }

            let snapshot = match read_environment_snapshot(&rpc_state.state_dir) {
                Ok(Some(snap)) if snap.unlinked_at.is_none() => snap,
                Ok(_) => {
                    rpc_state.relay_state.set(RelayHealthState::Unconfigured);
                    rpc_state.supervision.recover("relay");
                    rpc_state.supervision.recover("environment_store");
                    // Completely dormant while unlinked: wait only for explicit link refresh or shutdown.
                    tokio::select! {
                        _ = rpc_state.relay_state.link_notify.notified() => continue,
                        _ = shutdown.wait_for(|&v| v) => break,
                    }
                }
                Err(err) => {
                    rpc_state.relay_state.set(RelayHealthState::Unknown);
                    rpc_state.supervision.degrade(
                        "environment_store",
                        DegradedCapabilityCode::StoreDegraded,
                        format!("Could not read environment.sqlite: {err}"),
                        "sigo doctor",
                    );
                    tokio::select! {
                        _ = rpc_state.relay_state.link_notify.notified() => continue,
                        _ = shutdown.wait_for(|&v| v) => break,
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
                    _ = rpc_state.relay_state.link_notify.notified() => continue,
                    _ = shutdown.wait_for(|&v| v) => break,
                }
            };

            let service_origin = match ServiceOrigin::parse(&snapshot.service_origin) {
                Ok(origin) => origin,
                Err(_) => {
                    rpc_state.relay_state.set(RelayHealthState::Unconfigured);
                    rpc_state.supervision.degrade(
                        "relay",
                        DegradedCapabilityCode::RelayDisconnected,
                        "Invalid Service origin recorded for this Computer.",
                        "sigo computer link",
                    );
                    tokio::select! {
                        _ = rpc_state.relay_state.link_notify.notified() => continue,
                        _ = shutdown.wait_for(|&v| v) => break,
                    }
                }
            };

            let signer = match EnvironmentSigner::from_pkcs8(&pkcs8) {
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
                        _ = rpc_state.relay_state.link_notify.notified() => continue,
                        _ = shutdown.wait_for(|&v| v) => break,
                    }
                }
            };

            run_linked_relay_loop(
                Arc::clone(&rpc_state),
                snapshot,
                service_origin,
                signer,
                &timing,
                &mut shutdown,
            )
            .await;
        }
    });
}

/// Runs while a valid active `account_link` is present:
/// - Verifies Account link status (`POST /v1/environment-link`) and automatically marks local
///   state unlinked if the Service removed this link.
/// - Publishes/rotates the signed channel key certificate (`PUT /v1/account/environments/:id/channel-key`).
/// - Maintains the authenticated `sigo-v2` Relay control socket with fast wake/network-change reconnect
///   and Noise NK + mux data tunnel termination.
async fn run_linked_relay_loop(
    rpc_state: Arc<DaemonRpcState>,
    snapshot: LinkedEnvironmentSnapshot,
    service_origin: ServiceOrigin,
    signer: Arc<EnvironmentSigner>,
    timing: &RelayTimingConfig,
    shutdown: &mut watch::Receiver<bool>,
) {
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
                _ = tokio::time::sleep(timing.max_reconnect_delay) => {}
                _ = rpc_state.relay_state.link_notify.notified() => {}
                _ = shutdown.wait_for(|&v| v) => {}
            }
            return;
        }
    };

    // Confirm the Account link is still live on the Service before connecting to Relay.
    if verify_link_removed(&rpc_state.state_dir, &client, &snapshot, shutdown).await {
        rpc_state.relay_state.set(RelayHealthState::Unconfigured);
        rpc_state.supervision.recover("relay");
        return;
    }
    if *shutdown.borrow() {
        return;
    }

    // Spawn channel key certificate publisher/rotator scoped to this link generation.
    let (link_stop_tx, link_stop_rx) = watch::channel(false);
    let pub_task = tokio::spawn(publish_channel_keys_loop(
        rpc_state.state_dir.clone(),
        snapshot.environment_id.clone(),
        Arc::clone(&signer),
        client.clone(),
        link_stop_rx.clone(),
    ));

    rpc_state.relay_state.set(RelayHealthState::Disconnected);
    let mut backoff = timing.initial_reconnect_delay;
    let mut cached_relay_origin: Option<ServiceOrigin> = None;

    loop {
        if *shutdown.borrow() {
            break;
        }
        // Re-check local sqlite link state before each connect attempt.
        if !link_still_matches(&rpc_state.state_dir, &snapshot) {
            break;
        }

        let outcome = connect_and_hold(
            &rpc_state,
            &client,
            &snapshot,
            Arc::clone(&signer),
            &mut cached_relay_origin,
            timing,
            shutdown,
        )
        .await;

        if *shutdown.borrow() {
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
                continue;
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
                if verify_link_removed(&rpc_state.state_dir, &client, &snapshot, shutdown).await {
                    rpc_state.relay_state.set(RelayHealthState::Unconfigured);
                    rpc_state.supervision.recover("relay");
                    break;
                }
                if *shutdown.borrow() || !link_still_matches(&rpc_state.state_dir, &snapshot) {
                    break;
                }

                if was_connected {
                    backoff = timing.initial_reconnect_delay;
                }
                tokio::select! {
                    _ = tokio::time::sleep(backoff) => {}
                    _ = rpc_state.relay_state.wake_notify.notified() => {
                        backoff = timing.initial_reconnect_delay;
                        continue;
                    }
                    _ = rpc_state.relay_state.link_notify.notified() => {
                        if !link_still_matches(&rpc_state.state_dir, &snapshot) {
                            break;
                        }
                        backoff = timing.initial_reconnect_delay;
                        continue;
                    }
                    _ = shutdown.wait_for(|&v| v) => break,
                }
                backoff = (backoff * 2).min(timing.max_reconnect_delay);
            }
        }
    }

    let _ = link_stop_tx.send(true);
    pub_task.abort();
}

enum HoldOutcome {
    LinkChanged,
    UnlinkedRemotely,
    WakeReconnect,
    Disconnected { was_connected: bool, reason: String },
}

fn link_still_matches(state_dir: &Path, expected: &LinkedEnvironmentSnapshot) -> bool {
    let Ok(Some(current)) = read_environment_snapshot(state_dir) else {
        return false;
    };
    current.unlinked_at.is_none()
        && current.environment_id == expected.environment_id
        && current.service_origin == expected.service_origin
        && current.account_id == expected.account_id
        && current.linked_at == expected.linked_at
}

/// Checks `POST /v1/environment-link`; returns `true` if the Service authoritatively reports
/// `linked == false` (and marks the local `account_link` unlinked in `environment.sqlite`).
async fn verify_link_removed(
    state_dir: &Path,
    client: &ServiceClient,
    snapshot: &LinkedEnvironmentSnapshot,
    shutdown: &mut watch::Receiver<bool>,
) -> bool {
    let req = EnvironmentLinkStatusRequest {
        environment_id: snapshot.environment_id.clone(),
        account_id: snapshot.account_id.clone(),
        include_active: Some(true),
        public_key: None,
    };
    let res = tokio::select! {
        res = client.environment_link_status(&req) => res,
        _ = shutdown.wait_for(|&v| v) => return false,
    };
    match res {
        Ok(status) if !status.linked => {
            tracing::info!(
                environment_id = %snapshot.environment_id,
                "Service reported Computer unlinked; marking local link unlinked"
            );
            let _ = mark_account_link_unlinked_cas(
                state_dir,
                &snapshot.service_origin,
                &snapshot.account_id,
                snapshot.linked_at,
                now_unix_ms(),
            );
            true
        }
        _ => false,
    }
}

async fn publish_channel_keys_loop(
    state_dir: PathBuf,
    environment_id: String,
    identity: Arc<EnvironmentSigner>,
    client: ServiceClient,
    mut stop_rx: watch::Receiver<bool>,
) {
    loop {
        if *stop_rx.borrow() {
            break;
        }
        let next_wait = match load_or_rotate_channel_keys(&state_dir, &environment_id, &identity) {
            Ok(keys) => {
                let publish_res = tokio::select! {
                    res = client.rotate_channel_key(&environment_id, &keys.current.certificate) => Some(res),
                    _ = stop_rx.wait_for(|&v| v) => None,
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
            _ = tokio::time::sleep(next_wait) => {}
            _ = stop_rx.wait_for(|&v| v) => break,
        }
    }
}

async fn connect_and_hold(
    rpc_state: &Arc<DaemonRpcState>,
    client: &ServiceClient,
    snapshot: &LinkedEnvironmentSnapshot,
    signer: Arc<EnvironmentSigner>,
    cached_relay_origin: &mut Option<ServiceOrigin>,
    timing: &RelayTimingConfig,
    shutdown: &mut watch::Receiver<bool>,
) -> HoldOutcome {
    // Resolve Relay origin via Service discovery (ADR-0040); fall back to cached origin only if
    // discovery succeeds we refresh it so a moved Relay is always picked up.
    let relay_origin = match tokio::select! {
        res = tokio::time::timeout(timing.connect_timeout, client.discover()) => res,
        _ = rpc_state.relay_state.link_notify.notified() => return HoldOutcome::LinkChanged,
        _ = shutdown.wait_for(|&v| v) => return HoldOutcome::LinkChanged,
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
        res = tokio::time::timeout(
            timing.connect_timeout,
            RelayHostConnection::connect(&relay_origin, &snapshot.environment_id, &signer, false),
        ) => res,
        _ = rpc_state.relay_state.link_notify.notified() => return HoldOutcome::LinkChanged,
        _ = shutdown.wait_for(|&v| v) => return HoldOutcome::LinkChanged,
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

    let (conn_disc_tx, conn_disc_rx) = watch::channel(false);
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
        tokio::spawn(async move {
            let _ = runtime.sync_relay_webhooks().await;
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
    let mut last_ifaces = snapshot_network_interfaces();
    let mut pending_ping: Option<(Instant, tokio::time::Instant)> = None;

    let mut loop_shutdown = shutdown.clone();
    let outcome = loop {
        if *loop_shutdown.borrow() {
            let _ = conn.close().await;
            break HoldOutcome::LinkChanged;
        }
        let pong_deadline = pending_ping.map(|(_, d)| d);
        tokio::select! {
            biased;
            changed = loop_shutdown.changed() => {
                if changed.is_err() || *loop_shutdown.borrow() {
                    let _ = conn.close().await;
                    break HoldOutcome::LinkChanged;
                }
            }
            _ = rpc_state.relay_state.link_notify.notified() => {
                if !link_still_matches(&rpc_state.state_dir, snapshot) {
                    let _ = conn.close().await;
                    break HoldOutcome::LinkChanged;
                }
            }
            _ = rpc_state.relay_state.wake_notify.notified() => {
                // Explicit wake/network-change signal: send urgent ping with short deadline or reconnect!
                if conn.send_ping().await.is_err() {
                    break HoldOutcome::WakeReconnect;
                }
                let now = Instant::now();
                let deadline = tokio::time::Instant::now() + timing.wake_probe_timeout;
                pending_ping = Some((now, deadline));
            }
            _ = async {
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
                            let rtt = sent_at.elapsed().as_millis() as u64;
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
                            &active_tunnels,
                            relay_origin.clone(),
                            snapshot.environment_id.clone(),
                            ticket,
                            true,
                            Arc::clone(rpc_state),
                            Arc::clone(&signer),
                            conn_disc_rx.clone(),
                        );
                    }
                    Ok(RelayControlEvent::Dial(ticket)) => {
                        spawn_relay_data_tunnel(
                            &active_tunnels,
                            relay_origin.clone(),
                            snapshot.environment_id.clone(),
                            ticket,
                            false,
                            Arc::clone(rpc_state),
                            Arc::clone(&signer),
                            conn_disc_rx.clone(),
                        );
                    }
                    Ok(RelayControlEvent::Text(text)) => {
                        if let Some(raw_json) = text.strip_prefix(RELAY_PREVIEW_REQUEST) {
                            if let Ok(req) = serde_json::from_str::<PreviewProxyRequest>(raw_json) {
                                let broker = rpc_state.runtime.live_preview().clone();
                                let access = rpc_state.access.clone();
                                let ctrl_tx = webhook_ack_tx.clone();
                                tokio::spawn(async move {
                                    let resp: PreviewProxyResponse = broker
                                        .handle_tunneled_request(req, Some(&access))
                                        .await;
                                    if let Ok(encoded) = serde_json::to_string(&resp) {
                                        let _ = ctrl_tx
                                            .send(format!("{RELAY_PREVIEW_RESPONSE}{encoded}"));
                                    }
                                });
                            }
                        } else if let Some(raw_json) = text.strip_prefix(RELAY_WEBHOOK_DELIVER) {
                            let payload = raw_json.to_owned();
                            let runtime = rpc_state.runtime.clone();
                            let ack_tx = webhook_ack_tx.clone();
                            tokio::spawn(async move {
                                match runtime.deliver_relay_webhook(&payload).await {
                                    Ok(res) if res.ack && is_relay_id(&res.delivery_id) => {
                                        let _ = ack_tx.send(format!(
                                            "{RELAY_WEBHOOK_ACK}{}",
                                            res.delivery_id
                                        ));
                                    }
                                    Ok(_) => {}
                                    Err(err) => {
                                        tracing::warn!(
                                            error = %err.message,
                                            "Relay webhook delivery deferred; leaving unacked for retry"
                                        );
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

                let current_ifaces = snapshot_network_interfaces();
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
                if verify_link_removed(&rpc_state.state_dir, client, snapshot, shutdown).await {
                    let _ = conn.close().await;
                    break HoldOutcome::UnlinkedRemotely;
                }
            }
        }
    };

    // Abort every open pooled/paired data tunnel and Noise NK session tied to this control socket.
    let _ = conn_disc_tx.send(true);
    outcome
}

#[allow(clippy::too_many_arguments)]
fn spawn_relay_data_tunnel(
    active_tunnels: &Arc<Mutex<HashSet<String>>>,
    relay_origin: ServiceOrigin,
    environment_id: String,
    ticket: String,
    pooled: bool,
    rpc_state: Arc<DaemonRpcState>,
    identity: Arc<EnvironmentSigner>,
    mut conn_disc_rx: watch::Receiver<bool>,
) {
    if !is_relay_id(&ticket) {
        return;
    }
    {
        let mut set = active_tunnels.lock().expect("tunnel set poisoned");
        if set.contains(&ticket) || set.len() >= MAX_ACTIVE_TUNNELS {
            return;
        }
        set.insert(ticket.clone());
    }
    let cleanup_set = Arc::clone(active_tunnels);
    let cleanup_ticket = ticket.clone();
    tokio::spawn(async move {
        let mut data_channel = match tokio::select! {
            res = tokio::time::timeout(
                Duration::from_millis(RELAY_V2_DIAL_TIMEOUT_MS),
                RelayDataChannel::connect_host(&relay_origin, &environment_id, &ticket),
            ) => res,
            _ = conn_disc_rx.wait_for(|&v| v) => {
                cleanup_set.lock().expect("tunnel set poisoned").remove(&cleanup_ticket);
                return;
            }
        } {
            Ok(Ok(ch)) => ch,
            _ => {
                cleanup_set
                    .lock()
                    .expect("tunnel set poisoned")
                    .remove(&cleanup_ticket);
                return;
            }
        };

        let dial_timeout = (!pooled).then_some(Duration::from_millis(RELAY_V2_DIAL_TIMEOUT_MS));
        let closer = data_channel.closer();
        let paired_ok = tokio::select! {
            res = data_channel.wait_paired(dial_timeout) => res.is_ok(),
            _ = conn_disc_rx.wait_for(|&v| v) => {
                closer.close("relay control socket disconnected");
                false
            }
        };
        if paired_ok && let Ok(carrier) = relay_data_channel_to_carrier(data_channel) {
            accept_relay_channel(carrier, rpc_state, environment_id, identity, conn_disc_rx).await;
        }

        cleanup_set
            .lock()
            .expect("tunnel set poisoned")
            .remove(&cleanup_ticket);
    });
}

/// Pure-Rust Unix snapshot of active non-loopback IPv4/IPv6 interface addresses via `getifaddrs`.
/// Used solely to detect network switches (Wi-Fi <-> Ethernet / VPN / hotspot) without extra crates
/// or platform frameworks (keeps `otool -L` clean).
#[cfg(unix)]
fn snapshot_network_interfaces() -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut addrs: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: `getifaddrs` initializes `addrs` on return 0 and requires matching `freeifaddrs`.
    let rc = unsafe { libc::getifaddrs(&mut addrs) };
    if rc != 0 || addrs.is_null() {
        return out;
    }

    let mut cur = addrs;
    while !cur.is_null() {
        // SAFETY: `cur` walks the valid linked list returned by `getifaddrs`.
        let ifa = unsafe { &*cur };
        let flags = ifa.ifa_flags as i32;
        let is_up = (flags & libc::IFF_UP) != 0;
        let is_running = (flags & libc::IFF_RUNNING) != 0;
        let is_loopback = (flags & libc::IFF_LOOPBACK) != 0;
        if is_up && is_running && !is_loopback && !ifa.ifa_addr.is_null() && !ifa.ifa_name.is_null()
        {
            // SAFETY: `ifa_addr` is non-null and initialized by `getifaddrs`.
            let family = i32::from(unsafe { (*ifa.ifa_addr).sa_family });
            let addr_bytes: Option<Vec<u8>> = if family == libc::AF_INET {
                // SAFETY: `sa_family == AF_INET` guarantees `sockaddr_in` layout.
                let sin = unsafe { &*(ifa.ifa_addr as *const libc::sockaddr_in) };
                Some(sin.sin_addr.s_addr.to_ne_bytes().to_vec())
            } else if family == libc::AF_INET6 {
                // SAFETY: `sa_family == AF_INET6` guarantees `sockaddr_in6` layout.
                let sin6 = unsafe { &*(ifa.ifa_addr as *const libc::sockaddr_in6) };
                Some(sin6.sin6_addr.s6_addr.to_vec())
            } else {
                None
            };
            if let Some(bytes) = addr_bytes {
                // SAFETY: `ifa_name` is a valid NUL-terminated C string from `getifaddrs`.
                let name = unsafe { std::ffi::CStr::from_ptr(ifa.ifa_name) }
                    .to_string_lossy()
                    .into_owned();
                out.push((name, bytes));
            }
        }
        cur = ifa.ifa_next;
    }

    // SAFETY: `addrs` came directly from `getifaddrs` above.
    unsafe { libc::freeifaddrs(addrs) };
    out.sort();
    out.dedup();
    out
}

#[cfg(not(unix))]
fn snapshot_network_interfaces() -> Vec<(String, Vec<u8>)> {
    Vec::new()
}
