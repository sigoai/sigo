//! Resident Host daemon lifecycle orchestrator (ADR-0062, ADR-0068, ADR-0072).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::environment::v1::{CoreDiagnostics, DegradedCapabilityCode};
use sigo_store::{AcquireOutcome, HolderRecord, InstanceLock, verify_existing_wal_database};
use tokio::sync::watch;

use crate::core_probe::{CoreConfig, probe_core};
use crate::health::{
    DaemonExitClass, StartupHealth, now_unix_ms, record_startup_failure, record_startup_serving,
    startup_retry_delay_ms,
};
use crate::loopback::start_loopback_listener;
use crate::relay_link::{RelayState, spawn_relay_supervisor};
use crate::rpc_server::{DaemonRpcState, LocalRpcListener, start_local_rpc_listener};
use crate::supervisor::SupervisionRegistry;

/// Non-core SQLite stores checked under per-module supervision at daemon startup.
///
/// A corrupt non-core store degrades ONLY its module (`DegradedCapabilityCode::StoreDegraded`)
/// and never terminates the Host daemon (ADR-0068, ADR-0072).
const SUPERVISED_NON_CORE_STORES: &[(&str, &str)] = &[
    ("bots_store", "bots.sqlite"),
    ("daemon_store", "daemon-state.sqlite"),
    ("workspace_replica", "workspace-replica.sqlite"),
];

/// Configuration for running the foreground Host daemon.
#[derive(Debug, Clone)]
pub struct DaemonOptions {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub host: String,
    pub port: u16,
    pub managed: bool,
    pub core_config: CoreConfig,
}

/// Live handle to a started in-process or foreground Host daemon.
pub struct RunningDaemon {
    pub origin: String,
    pub workbench_url: String,
    pub socket_path: PathBuf,
    pub holder: HolderRecord,
    pub core_config: CoreConfig,
    pub supervision: SupervisionRegistry,
    pub relay_state: RelayState,
    shutdown_tx: watch::Sender<bool>,
    rpc_listener: Option<LocalRpcListener>,
    instance_lock: InstanceLock,
}

impl RunningDaemon {
    /// Probes `herdr-core` on demand.
    pub async fn probe_core(&self) -> CoreDiagnostics {
        probe_core(&self.core_config, &self.supervision).await
    }

    /// Triggers graceful shutdown, waits for the Unix listener to stop, and releases the instance lock.
    pub async fn stop(mut self) {
        let _ = self.shutdown_tx.send(true);
        if let Some(listener) = self.rpc_listener.take() {
            listener.stop().await;
        }
        self.instance_lock.release();
    }
}

/// Outcome of attempting to start the Host daemon.
pub enum StartOutcome {
    Started(Box<RunningDaemon>),
    AlreadyRunning(HolderRecord),
    Failed {
        code: &'static str,
        message: String,
        exit_class: DaemonExitClass,
    },
}

/// Starts the Host daemon:
/// 1. Acquires the SQLite WAL `InstanceLock` (fatal if corrupt or already held).
/// 2. Binds the local Unix socket RPC server (`Hello`/`Status`/`Diagnostics`) FIRST — keeping
///    `aws-lc-rs` RNG seeding and keychain reads completely off the `hello` hot path!
/// 3. Binds the lightweight `127.0.0.1` loopback HTTP listener.
/// 4. Records `daemon-health.json` = `serving` (in managed mode).
/// 5. Spawns supervised non-core modules (store checks, Relay connector) in the background so a
///    failing non-core module degrades only its capability without taking down the daemon.
pub async fn start_daemon(options: DaemonOptions) -> StartOutcome {
    // 1. Single-instance lock (core invariant).
    let instance_lock = match InstanceLock::acquire(&options.state_dir, &options.host) {
        Ok(AcquireOutcome::Acquired(lock)) => lock,
        Ok(AcquireOutcome::Held(holder)) => return StartOutcome::AlreadyRunning(holder),
        Err(err) => {
            let code = if err.is_corrupt() {
                "store_corrupt"
            } else {
                "lock_failed"
            };
            return StartOutcome::Failed {
                code,
                message: err.to_string(),
                exit_class: DaemonExitClass::RestartableFailure,
            };
        }
    };

    let holder = instance_lock.holder().clone();
    let supervision = SupervisionRegistry::new();
    let relay_state = RelayState::new();
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    // 2. Bind loopback HTTP listener (fast, pure Tokio TCP bind, zero aws-lc-rs RNG).
    let (_addr, owner_info) = match start_loopback_listener(
        &options.state_dir,
        options.port,
        shutdown_rx.clone(),
    )
    .await
    {
        Ok(pair) => pair,
        Err(err) => {
            let mut lock = instance_lock;
            lock.release();
            return StartOutcome::Failed {
                code: "loopback_bind_failed",
                message: format!("Could not bind loopback listener: {err}"),
                exit_class: DaemonExitClass::RestartableFailure,
            };
        }
    };

    // 3. Bind local Unix socket RPC listener immediately so `hello` latency stays well under 50 ms.
    let rpc_state = Arc::new(DaemonRpcState {
        state_dir: options.state_dir.clone(),
        app_version: options.app_version.clone(),
        host: holder.host.clone(),
        pid: u64::from(holder.pid),
        started_at_ms: holder.started_at,
        features: vec!["diagnostics".to_owned(), "status".to_owned()],
        workbench_origin: owner_info.origin.clone(),
        core_config: options.core_config.clone(),
        relay_state: relay_state.clone(),
        supervision: supervision.clone(),
    });

    let rpc_listener = match start_local_rpc_listener(rpc_state, shutdown_rx.clone()) {
        Ok(listener) => listener,
        Err(err) => {
            let _ = shutdown_tx.send(true);
            let mut lock = instance_lock;
            lock.release();
            return StartOutcome::Failed {
                code: "socket_bind_failed",
                message: format!("Could not bind native Unix socket: {err}"),
                exit_class: DaemonExitClass::RestartableFailure,
            };
        }
    };

    let socket_path = rpc_listener.socket_path().to_path_buf();

    // 4. Record serving health in managed mode.
    if options.managed {
        let _ = record_startup_serving(&options.state_dir, &options.app_version, now_unix_ms());
    }

    // 5. Supervise non-core SQLite stores (e.g. closed WAL bots.sqlite without sidecars, or corrupt
    //    non-core stores) and Relay connector OFF the `hello` critical path.
    supervise_non_core_stores(&options.state_dir, &supervision);
    spawn_relay_supervisor(
        options.state_dir.clone(),
        relay_state.clone(),
        supervision.clone(),
        shutdown_rx,
    );

    let workbench_url = format!("{}/?token={}", owner_info.origin, owner_info.secret);
    StartOutcome::Started(Box::new(RunningDaemon {
        origin: owner_info.origin,
        workbench_url,
        socket_path,
        holder,
        core_config: options.core_config,
        supervision,
        relay_state,
        shutdown_tx,
        rpc_listener: Some(rpc_listener),
        instance_lock,
    }))
}

/// Validates existing non-core SQLite stores under per-module supervision.
///
/// Uses ADR-0068 read-write + `PRAGMA query_only = ON` so closed WAL databases without `-wal`/`-shm`
/// sidecars pass cleanly, while corrupt non-core stores degrade only their own module without
/// terminating the daemon.
pub fn supervise_non_core_stores(state_dir: &Path, supervision: &SupervisionRegistry) {
    for &(module, filename) in SUPERVISED_NON_CORE_STORES {
        let path = state_dir.join(filename);
        if !path.exists() {
            continue;
        }
        let recovery = format!("rm '{}' && sigo daemon restart", path.display());
        let _ = supervision.supervise_sync(
            module,
            DegradedCapabilityCode::StoreDegraded,
            &recovery,
            || verify_existing_wal_database(&path),
        );
    }
}

/// Records a managed startup failure and waits the ADR-0068 exponential backoff delay
/// (interruptible immediately by `shutdown`).
pub async fn record_failure_and_backoff(
    state_dir: &Path,
    version: &str,
    code: &str,
    message: &str,
    mut shutdown: watch::Receiver<bool>,
    on_backoff: impl FnOnce(u32, u64),
) {
    let Ok(StartupHealth::Failed {
        consecutive_failures,
        ..
    }) = record_startup_failure(state_dir, version, Some(code), message, now_unix_ms())
    else {
        return;
    };
    let wait_ms = startup_retry_delay_ms(consecutive_failures);
    if wait_ms == 0 {
        return;
    }
    on_backoff(consecutive_failures, wait_ms);
    tokio::select! {
        _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {}
        _ = shutdown.wait_for(|&v| v) => {}
    }
}
