//! Supervised background Relay v2 host registration connector (ADR-0072).
//!
//! Strictly started AFTER the local Unix socket is listening so TLS/aws-lc-rs initialization
//! stays off the daemon start-to-`hello` hot path. Completely dormant (zero wakeups) when the
//! computer is not linked to an account.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::Duration;

use sigo_protocol::environment::v1::{DegradedCapabilityCode, RelayHealthState};
use sigo_service_client::relay::RelayHostConnection;
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::open_query_only_existing;
use tokio::sync::watch;

use crate::supervisor::SupervisionRegistry;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const INITIAL_RECONNECT_DELAY: Duration = Duration::from_millis(500);
const MAX_RECONNECT_DELAY: Duration = Duration::from_secs(30);

/// Local account link + identity snapshot read from `environment.sqlite` (read-only).
#[derive(Debug, Clone)]
pub struct LinkedEnvironmentSnapshot {
    pub environment_id: String,
    pub service_origin: String,
    pub unlinked_at: Option<i64>,
    pub identity_pkcs8: Option<Vec<u8>>,
    pub trusted_devices: u32,
}

/// Shared observable state of the Relay module.
#[derive(Clone)]
pub struct RelayState {
    health: Arc<AtomicI32>,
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
        }
    }

    pub fn set(&self, state: RelayHealthState) {
        self.health.store(state as i32, Ordering::SeqCst);
    }

    pub fn get(&self) -> RelayHealthState {
        RelayHealthState::try_from(self.health.load(Ordering::SeqCst))
            .unwrap_or(RelayHealthState::Unknown)
    }
}

/// Reads environment link metadata from `environment.sqlite` without creating any file.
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

    let link: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT service, unlinked_at FROM account_link WHERE singleton = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();

    let identity_pkcs8: Option<Vec<u8>> = conn
        .query_row(
            "SELECT secret FROM relay_identity WHERE singleton = 1",
            [],
            |r| r.get(0),
        )
        .ok();

    let trusted_devices: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM trusted_devices WHERE revoked_at IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let Some((service_origin, unlinked_at)) = link else {
        return Ok(None);
    };
    let Some(environment_id) = environment_id else {
        return Ok(None);
    };

    Ok(Some(LinkedEnvironmentSnapshot {
        environment_id,
        service_origin,
        unlinked_at,
        identity_pkcs8,
        trusted_devices,
    }))
}

/// Spawns the supervised Relay host connector if an active account link exists.
///
/// If the computer is not linked, sets `RelayHealthState::Unconfigured` and spawns NO background
/// task (ensuring zero idle CPU wakeups).
pub fn spawn_relay_supervisor(
    state_dir: PathBuf,
    relay_state: RelayState,
    supervision: SupervisionRegistry,
    mut shutdown: watch::Receiver<bool>,
) {
    let snapshot = match read_environment_snapshot(&state_dir) {
        Ok(Some(snap)) if snap.unlinked_at.is_none() => snap,
        Ok(_) => {
            relay_state.set(RelayHealthState::Unconfigured);
            return;
        }
        Err(err) => {
            relay_state.set(RelayHealthState::Unknown);
            supervision.degrade(
                "environment_store",
                DegradedCapabilityCode::StoreDegraded,
                format!("Could not read environment.sqlite: {err}"),
                "sigo doctor",
            );
            return;
        }
    };

    let Some(pkcs8) = snapshot.identity_pkcs8 else {
        relay_state.set(RelayHealthState::Unconfigured);
        return;
    };

    let service_origin = match ServiceOrigin::parse(&snapshot.service_origin) {
        Ok(origin) => origin,
        Err(_) => {
            relay_state.set(RelayHealthState::Unconfigured);
            return;
        }
    };

    relay_state.set(RelayHealthState::Disconnected);
    tokio::spawn(async move {
        let signer = match EnvironmentSigner::from_pkcs8(&pkcs8) {
            Ok(signer) => signer,
            Err(err) => {
                supervision.degrade(
                    "relay",
                    DegradedCapabilityCode::CredentialUnavailable,
                    format!("Could not load Relay signing key: {err}"),
                    "sigo computer link",
                );
                return;
            }
        };

        let mut backoff = INITIAL_RECONNECT_DELAY;
        loop {
            if *shutdown.borrow() {
                break;
            }

            let connected = connect_and_hold(
                &service_origin,
                &snapshot.environment_id,
                &signer,
                &relay_state,
                &supervision,
                &mut shutdown,
            )
            .await;

            if *shutdown.borrow() {
                break;
            }

            relay_state.set(RelayHealthState::Disconnected);
            supervision.degrade(
                "relay",
                DegradedCapabilityCode::RelayDisconnected,
                "The Host daemon is not connected to Relay.",
                "sigo daemon logs",
            );

            if connected {
                backoff = INITIAL_RECONNECT_DELAY;
            }
            tokio::select! {
                _ = tokio::time::sleep(backoff) => {}
                _ = shutdown.wait_for(|&v| v) => break,
            }
            backoff = (backoff * 2).min(MAX_RECONNECT_DELAY);
        }
    });
}

async fn connect_and_hold(
    service_origin: &ServiceOrigin,
    environment_id: &str,
    signer: &EnvironmentSigner,
    relay_state: &RelayState,
    supervision: &SupervisionRegistry,
    shutdown: &mut watch::Receiver<bool>,
) -> bool {
    let Ok(client) = ServiceClient::with_timeout(service_origin.clone(), Duration::from_secs(5))
    else {
        return false;
    };
    let metadata = tokio::select! {
        res = client.discover() => match res {
            Ok(meta) => meta,
            Err(_) => return false,
        },
        _ = shutdown.wait_for(|&v| v) => return false,
    };
    let Ok(relay_origin) = ServiceOrigin::parse(&metadata.relay) else {
        return false;
    };

    let mut conn = tokio::select! {
        res = RelayHostConnection::connect(&relay_origin, environment_id, signer, false) => match res {
            Ok(conn) => conn,
            Err(_) => return false,
        },
        _ = shutdown.wait_for(|&v| v) => return false,
    };

    relay_state.set(RelayHealthState::Connected);
    supervision.recover("relay");

    loop {
        let should_close = tokio::select! {
            frame = conn.next_frame() => match frame {
                Ok(Some(_)) => false,
                Ok(None) | Err(_) => break,
            },
            _ = shutdown.wait_for(|&v| v) => true,
        };
        if should_close {
            let _ = conn.close().await;
            break;
        }
    }
    true
}
