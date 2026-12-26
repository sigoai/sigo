//! Runtime handoff, health probes and automatic rollback on failed activation.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use sigo_daemon_client::{LocalClientError, LocalDaemonClient};
use sigo_host_state::{ENV_HANDOFF_PATH, HANDOFF_STATE_FILE, record_startup_failure};
use sigo_os_service::{
    ServiceController, ServiceError, ServiceRegistration, daemon_registration, query_service_status,
};
use sigo_store::{is_process_alive, read_instance_holder_async};
use sigo_types::BoxFuture;
use sigo_types::time::{Clock, SystemClock};
use thiserror::Error;

use super::{
    DAEMON_STOP_GRACE, DEFAULT_CUTOVER_HEALTH_TIMEOUT, ENV_CUTOVER_FALLBACK_EXE,
    RuntimeStoreTransaction, UpdateError, worker,
};

/// Who runs the Host daemon after an update.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum DaemonOwner {
    /// Whatever runs it now. An update does not start a daemon that does not run.
    #[default]
    Unchanged,
    /// The OS service manager, which is the only owner of the installed Host daemon (ADR-0101).
    Service,
}

/// Options for activating a staged candidate release on the local Computer.
#[derive(Debug, Clone)]
pub struct CutoverOptions {
    pub health_timeout: Duration,
    pub owner: DaemonOwner,
    /// Optional fallback executable to respawn on rollback if `<runtime_store>/current` was unset.
    pub fallback_previous_executable: Option<PathBuf>,
}

impl Default for CutoverOptions {
    fn default() -> Self {
        let timeout = std::env::var("SIGO_CUTOVER_HEALTH_TIMEOUT_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&ms| ms >= 100)
            .map_or(DEFAULT_CUTOVER_HEALTH_TIMEOUT, Duration::from_millis);
        let fallback_previous_executable = std::env::var_os(ENV_CUTOVER_FALLBACK_EXE)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        Self {
            health_timeout: timeout,
            owner: DaemonOwner::default(),
            fallback_previous_executable,
        }
    }
}

/// Outcome of activating a candidate release.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivationOutcome {
    pub active: bool,
    pub new_pid: Option<u32>,
}

/// Narrow host port used to roll back a failed candidate activation against the filesystem,
/// process table, and `EnvironmentService/Hello` health probe. Production uses the real host;
/// virtual-time simulations inject an in-memory fake with zero real subprocesses.
pub trait ActivationRollbackPorts {
    fn remove_handoff(&self);
    fn record_failure_health(&self, candidate_version: &str, reason: &str);
    fn swap_current_link(&self, target_rel: &str);
    fn remove_current_link(&self);
    fn candidate_exists(&self, executable: &Path) -> bool;
    fn old_still_serving(&self, old_pid: u32) -> BoxFuture<'static, bool>;
    fn terminate_candidate(&self, pid: u32) -> BoxFuture<'static, ()>;
    fn wait_process_exit(&self, pid: u32) -> BoxFuture<'static, ()>;
    fn spawn_previous(
        &self,
        executable: &Path,
        state_dir: &Path,
        port: Option<u16>,
    ) -> Result<u32, std::io::Error>;
    fn wait_for_healthy(
        &self,
        old_pid: u32,
        expected_pid: u32,
        expected_version: Option<String>,
    ) -> BoxFuture<'static, bool>;
}

struct RealRollbackPorts<'a> {
    tx: &'a RuntimeStoreTransaction,
    state_dir: &'a Path,
    options: &'a CutoverOptions,
    supervision: &'a Supervision,
}

impl ActivationRollbackPorts for RealRollbackPorts<'_> {
    fn remove_handoff(&self) {
        let _ = fs::remove_file(self.state_dir.join(HANDOFF_STATE_FILE));
    }

    fn record_failure_health(&self, candidate_version: &str, reason: &str) {
        let _ = record_startup_failure(
            self.state_dir,
            candidate_version,
            Some("upgrade_candidate_unhealthy"),
            reason,
            SystemClock.now().0,
        );
    }

    fn swap_current_link(&self, target_rel: &str) {
        let _ = self.tx.swap_current_link(target_rel);
    }

    fn remove_current_link(&self) {
        let _ = fs::remove_file(self.tx.current_link_path());
    }

    fn candidate_exists(&self, executable: &Path) -> bool {
        executable.is_file()
    }

    fn old_still_serving(&self, old_pid: u32) -> BoxFuture<'static, bool> {
        let state_dir = self.state_dir.to_path_buf();
        Box::pin(async move {
            is_process_alive(old_pid)
                && probe_daemon_hello(&state_dir, Duration::from_millis(400))
                    .await
                    .is_ok()
        })
    }

    fn terminate_candidate(&self, pid: u32) -> BoxFuture<'static, ()> {
        Box::pin(terminate_process_if_alive(pid))
    }

    fn wait_process_exit(&self, pid: u32) -> BoxFuture<'static, ()> {
        Box::pin(async move {
            wait_for_process_exit(pid, Duration::from_secs(3)).await;
        })
    }

    fn spawn_previous(
        &self,
        executable: &Path,
        state_dir: &Path,
        port: Option<u16>,
    ) -> Result<u32, std::io::Error> {
        match self.supervision {
            // `current` selects the previous release again, so the service launches it.
            Supervision::Service(reg) => run_selected_runtime(reg)
                .map(|status| status.pid.unwrap_or(0))
                .map_err(std::io::Error::other),
            Supervision::Detached => spawn_daemon_process(executable, state_dir, port),
        }
    }

    fn wait_for_healthy(
        &self,
        old_pid: u32,
        expected_pid: u32,
        expected_version: Option<String>,
    ) -> BoxFuture<'static, bool> {
        let state_dir = self.state_dir.to_path_buf();
        let timeout = self.options.health_timeout;
        Box::pin(async move {
            wait_for_healthy_daemon(
                &state_dir,
                old_pid,
                Some(expected_pid),
                expected_version.as_deref(),
                timeout,
            )
            .await
            .is_ok()
        })
    }
}

/// Deterministic rollback after a failed candidate activation (ADR-0068):
/// 1. remove stale `handoff.pb`,
/// 2. record `daemon-health.json` with `upgrade_candidate_unhealthy`,
/// 3. restore the previous `current` link (or remove it when none existed),
/// 4. keep a still-serving old daemon, otherwise wait for exit and relaunch the previous executable
///    (or fallback executable).
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub async fn rollback_failed_activation<P: ActivationRollbackPorts>(
    ports: &P,
    state_dir: &Path,
    candidate_version: &str,
    previous_rel: Option<&str>,
    previous_exe: Option<&Path>,
    fallback_previous_executable: Option<&Path>,
    previous_port: Option<u16>,
    old_pid: u32,
    failed_candidate_pid: Option<u32>,
    failure_reason: String,
) -> UpdateError {
    let previous_version = previous_rel
        .and_then(|rel| rel.strip_prefix("versions/"))
        .map(str::to_owned);

    if let Some(pid) = failed_candidate_pid {
        ports.terminate_candidate(pid).await;
    }
    ports.remove_handoff();
    ports.record_failure_health(candidate_version, &failure_reason);

    let mut previous_serves;
    if let Some(prev_rel) = previous_rel {
        ports.swap_current_link(prev_rel);
        previous_serves = ports.old_still_serving(old_pid).await;
        if !previous_serves {
            ports.wait_process_exit(old_pid).await;
            if let Some(prev_exe) = previous_exe
                && ports.candidate_exists(prev_exe)
                && let Ok(restored_pid) = ports.spawn_previous(prev_exe, state_dir, previous_port)
            {
                previous_serves = ports
                    .wait_for_healthy(0, restored_pid, previous_version.clone())
                    .await;
            }
        }
    } else {
        ports.remove_current_link();
        previous_serves = ports.old_still_serving(old_pid).await;
        if !previous_serves
            && let Some(fallback_exe) = fallback_previous_executable
            && ports.candidate_exists(fallback_exe)
        {
            ports.wait_process_exit(old_pid).await;
            if let Ok(restored_pid) = ports.spawn_previous(fallback_exe, state_dir, previous_port) {
                previous_serves = ports.wait_for_healthy(0, restored_pid, None).await;
            }
        }
    }

    UpdateError::CutoverFailed {
        candidate: candidate_version.to_owned(),
        rolled_back_to: previous_version,
        previous_serves,
        detail: failure_reason,
    }
}

/// Activates a staged candidate release (`versions/<candidate_version>`).
///
/// - Switches `current` to the candidate and points an installed service definition at the
///   runtime launcher, so the next start runs the candidate.
/// - When no CLI-hosted daemon is serving, returns `active: false`.
/// - When the OS service manager supervises the serving daemon, restarts the service. Only the
///   service manager may replace its process: launchd and systemd kill processes the job leaves
///   behind and would not restart a daemon that handed off and exited successfully.
/// - When a detached daemon serves, triggers the SIGO-828 seamless `TerminalService/PrepareRestart`
///   handoff (`listener_fd` + `herdr-core` fds + 256 KiB resume rings). A daemon that cannot hand
///   off is stopped and the candidate started in its place; terminals live on in `herdr-core`.
/// - Verifies the replacement daemon passes `EnvironmentService/Hello` with the expected version.
/// - If the candidate crashes or fails health verification, terminates the unhealthy process,
///   cleans up any unconsumed `handoff.pb`, records the failure in `daemon-health.json`, rolls
///   `current` back to `previous_rel`, and restarts the previous version automatically.
pub(super) async fn activate_staged_candidate(
    tx: &RuntimeStoreTransaction,
    state_dir: &Path,
    candidate_version: &str,
    previous_rel: Option<&str>,
    options: &CutoverOptions,
) -> Result<ActivationOutcome, UpdateError> {
    let target_rel = format!("versions/{candidate_version}");
    let candidate_exe = tx.root().join(&target_rel).join("sigo");

    let live_holder = read_instance_holder_async(state_dir).await.ok().flatten();
    let Some(holder) = live_holder.filter(|h| h.host == "cli") else {
        tx.swap_current_link(&target_rel)?;
        refresh_service_definition(state_dir);
        return Ok(ActivationOutcome {
            active: false,
            new_pid: None,
        });
    };

    let old_pid = holder.pid;
    let previous_port: Option<u16> = None;
    let previous_exe = previous_rel.map(|rel| tx.root().join(rel).join("sigo"));
    let supervision = supervision_of(state_dir, old_pid).await;

    // 1. Atomically point `current` at the candidate before replacing the serving daemon.
    tx.swap_current_link(&target_rel)?;
    refresh_service_definition(state_dir);

    // 2. Replace the serving daemon the way its supervisor allows.
    let replaced = match &supervision {
        Supervision::Service(reg) => restart_supervised_daemon(reg.clone()).await,
        Supervision::Detached => {
            hand_off_or_relaunch(state_dir, old_pid, &candidate_exe, previous_port)
                .await
                .map(Some)
        }
    };

    let (failure_reason, failed_candidate_pid) = match replaced {
        Ok(new_pid) => {
            match wait_for_healthy_daemon(
                state_dir,
                old_pid,
                new_pid,
                Some(candidate_version),
                options.health_timeout,
            )
            .await
            {
                Ok(serving_pid) => {
                    return Ok(ActivationOutcome {
                        active: true,
                        new_pid: Some(serving_pid),
                    });
                }
                Err(reason) => (reason.to_string(), new_pid),
            }
        }
        Err(reason) => (reason.to_string(), None),
    };

    // 3. Candidate failed! Record failure health state and roll back automatically (ADR-0068).
    let ports = RealRollbackPorts {
        tx,
        state_dir,
        options,
        supervision: &supervision,
    };
    Err(rollback_failed_activation(
        &ports,
        state_dir,
        candidate_version,
        previous_rel,
        previous_exe.as_deref(),
        options.fallback_previous_executable.as_deref(),
        previous_port,
        old_pid,
        failed_candidate_pid,
        failure_reason,
    )
    .await)
}

/// Who may replace the serving Host daemon process.
enum Supervision {
    /// The OS service manager runs the daemon; only a service restart keeps it supervised.
    Service(ServiceRegistration),
    /// A foreground or detached daemon that the updater replaces itself.
    Detached,
}

/// Finds whether the installed service for `state_dir` runs the daemon process `pid`.
async fn supervision_of(state_dir: &Path, pid: u32) -> Supervision {
    let state_dir = state_dir.to_path_buf();
    worker::run(move || {
        let reg = daemon_registration(&state_dir).ok()?;
        let status = query_service_status(&reg).ok()?;
        (status.pid == Some(pid)).then_some(reg)
    })
    .await
    .ok()
    .flatten()
    .map_or(Supervision::Detached, Supervision::Service)
}

/// Rewrites an installed service definition that predates this release's definition.
///
/// The rewritten definition launches the runtime that `current` selects, which the updater has
/// already verified, so no further signature check is needed. A missing definition stays missing:
/// installing the service is `sigo daemon install`'s decision.
fn refresh_service_definition(state_dir: &Path) {
    let Ok(reg) = daemon_registration(state_dir) else {
        return;
    };
    let service = ServiceController::new(&reg, sigo_store::acquire_registration_lock);
    if let Err(err) = service.refresh_definition() {
        tracing::warn!(error = %err, "could not refresh the Host daemon service definition");
    }
}

fn run_selected_runtime(
    reg: &ServiceRegistration,
) -> Result<sigo_os_service::ServiceStatus, ServiceError> {
    ServiceController::new(reg, sigo_store::acquire_registration_lock).run_selected_runtime()
}

/// Restarts the service so the service manager launches the selected runtime. Returns the new
/// process when the manager already reports it.
async fn restart_supervised_daemon(reg: ServiceRegistration) -> Result<Option<u32>, CutoverError> {
    worker::run(move || run_selected_runtime(&reg))
        .await
        .map_err(|err| CutoverError::ServiceRestart(err.to_string()))?
        .map(|status| status.pid)
        .map_err(|err| CutoverError::ServiceRestart(err.to_string()))
}

/// Hands the detached daemon's listener and terminal streams to the candidate. A daemon that does
/// not implement the handoff is stopped and the candidate started in its place.
pub(super) async fn hand_off_or_relaunch(
    state_dir: &Path,
    old_pid: u32,
    candidate_exe: &Path,
    port: Option<u16>,
) -> Result<u32, CutoverError> {
    match request_daemon_prepare_restart(state_dir, candidate_exe).await {
        Err(CutoverError::PrepareRestart(LocalClientError::UpdateDaemon { .. })) => {
            stop_process(old_pid, DAEMON_STOP_GRACE).await;
            spawn_daemon_process(candidate_exe, state_dir, port).map_err(CutoverError::Spawn)
        }
        handed_off => handed_off,
    }
}

/// What the last health probe of a replacement daemon observed.
#[derive(Debug, Error)]
pub(crate) enum ProbeFailure {
    #[error("timed out waiting for replacement daemon hello")]
    NoHello,

    #[error("still observing previous daemon PID {0}")]
    PreviousDaemon(u32),

    #[error("replacement daemon reported version '{reported}', expected '{expected}'")]
    WrongVersion { reported: String, expected: String },

    #[error(transparent)]
    Client(LocalClientError),
}

/// Why handing off to a replacement daemon failed.
#[derive(Debug, Error)]
pub(crate) enum CutoverError {
    #[error("Could not connect to running Host daemon for handoff: {0}")]
    Connect(#[source] LocalClientError),

    #[error("PrepareRestart RPC failed: {0}")]
    PrepareRestart(#[source] LocalClientError),

    #[error("Invalid replacement daemon PID.")]
    InvalidPid,

    #[error("Could not restart the Host daemon service: {0}")]
    ServiceRestart(String),

    #[error("Could not start the replacement daemon: {0}")]
    Spawn(#[source] std::io::Error),

    #[error("Replacement daemon process (PID {0}) exited before serving.")]
    Exited(u32),

    #[error("Replacement daemon did not pass health check within {}ms ({last})", timeout.as_millis())]
    Unhealthy {
        timeout: Duration,
        last: ProbeFailure,
    },
}

async fn request_daemon_prepare_restart(
    state_dir: &Path,
    candidate_exe: &Path,
) -> Result<u32, CutoverError> {
    let client = LocalDaemonClient::connect(state_dir, Duration::from_secs(3))
        .await
        .map_err(CutoverError::Connect)?;
    let resp = client
        .prepare_restart(
            Some(candidate_exe.to_string_lossy().into_owned()),
            Duration::from_secs(10),
        )
        .await
        .map_err(CutoverError::PrepareRestart)?;
    client.close();
    u32::try_from(resp.new_pid).map_err(|_| CutoverError::InvalidPid)
}

pub(crate) async fn probe_daemon_hello(
    state_dir: &Path,
    timeout: Duration,
) -> Result<(u32, String), LocalClientError> {
    let client = LocalDaemonClient::connect(state_dir, timeout).await?;
    let hello = client
        .hello("0.0.0", vec!["status".to_owned()], timeout)
        .await?;
    client.close();
    // A pid outside `u32` is not a real process id, so it reads as unknown (0).
    let pid = hello
        .daemon
        .as_ref()
        .and_then(|d| u32::try_from(d.pid).ok())
        .unwrap_or(0);
    let version = hello
        .daemon
        .as_ref()
        .map(|d| d.app_version.as_str())
        .filter(|v| !v.is_empty())
        .unwrap_or(hello.app_version.as_str())
        .to_owned();
    Ok((pid, version))
}

pub(crate) async fn wait_for_healthy_daemon(
    state_dir: &Path,
    old_pid: u32,
    expected_pid: Option<u32>,
    expected_version: Option<&str>,
    timeout: Duration,
) -> Result<u32, CutoverError> {
    let deadline = Instant::now() + timeout;
    let mut last = ProbeFailure::NoHello;

    while Instant::now() < deadline {
        if let Some(pid) = expected_pid
            && pid > 0
            && !is_process_alive(pid)
        {
            // One final check in case the launcher exec'd or handed off to a healthy child before exiting.
            if let Ok((serving_pid, version)) =
                probe_daemon_hello(state_dir, Duration::from_millis(250)).await
                && serving_pid != old_pid
                && serving_pid > 0
                && expected_version.is_none_or(|exp| exp == version)
            {
                return Ok(serving_pid);
            }
            return Err(CutoverError::Exited(pid));
        }

        match probe_daemon_hello(state_dir, Duration::from_millis(400)).await {
            Ok((serving_pid, version)) => {
                if serving_pid == 0 || serving_pid == old_pid {
                    last = ProbeFailure::PreviousDaemon(serving_pid);
                } else if let Some(exp) = expected_version
                    && !exp.is_empty()
                    && version != exp
                {
                    last = ProbeFailure::WrongVersion {
                        reported: version,
                        expected: exp.to_owned(),
                    };
                } else {
                    return Ok(serving_pid);
                }
            }
            Err(err) => {
                last = ProbeFailure::Client(err);
            }
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    Err(CutoverError::Unhealthy { timeout, last })
}

fn spawn_daemon_process(
    executable: &Path,
    state_dir: &Path,
    port: Option<u16>,
) -> Result<u32, std::io::Error> {
    let mut cmd = Command::new(executable);
    cmd.args(["daemon", "run"])
        .env_remove(ENV_HANDOFF_PATH)
        .env("SIGO_STATE_DIR", state_dir)
        .env("SIGO_DAEMON_HOST", "cli")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(p) = port {
        cmd.env("SIGO_PORT", p.to_string());
    }
    let child = cmd.spawn()?;
    Ok(child.id())
}

pub(super) async fn terminate_process_if_alive(pid: u32) {
    stop_process(pid, Duration::from_secs(1)).await;
}

/// Asks `pid` to exit, and kills it once `grace` has passed.
pub(crate) async fn stop_process(pid: u32, grace: Duration) {
    if pid == 0 || !is_process_alive(pid) {
        return;
    }
    #[cfg(unix)]
    {
        use sigo_platform::process::{Signal, signal_process};

        let _ = signal_process(pid, Signal::Terminate);
        if wait_for_process_exit(pid, grace).await {
            return;
        }
        let _ = signal_process(pid, Signal::Kill);
        let _ = wait_for_process_exit(pid, Duration::from_secs(1)).await;
    }
}

async fn wait_for_process_exit(pid: u32, timeout: Duration) -> bool {
    if pid == 0 {
        return true;
    }
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if !is_process_alive(pid) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    !is_process_alive(pid)
}
