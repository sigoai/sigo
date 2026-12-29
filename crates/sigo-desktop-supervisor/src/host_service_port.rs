//! The local socket, launchd and the bundled updater behind [`HostServiceStore`].
//!
//! [`HostServiceStore`]: crate::host_service::HostServiceStore

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sigo_environment_client::{
    ChannelError, EnvironmentClient, EnvironmentClientError, EnvironmentClientOptions,
    HostActivity, ServingDaemon,
};
use sigo_host_state::{StartupHealth, installed_state_dir, read_startup_health};
pub use sigo_os_service::ServiceError;
use sigo_os_service::{
    CommandState, ServiceController, ServiceState, ServiceStatus, SigoCommand, daemon_registration,
    install_command, installed_runtime_version, remove_command,
};
use sigo_types::BoxFuture;
use sigo_types::update_lines::{UpdateErrorCode, UpdateLine};
use sigo_types::version::SemVer;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::time::Instant;

use crate::bundled_runtime::{BUILD, Build, BundledRuntime, VerifiedRuntime};
use crate::host_service::{
    CommandIssue, HostObservation, HostServicePort, ServicePermission, StartFailure, UpdateFailure,
};
use sigo_platform::worker::OwnedWorker as Worker;
use tokio::sync::watch;

/// How long a daemon may take from its start to its first answer.
const SERVE_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a build that does not own the service waits at launch for the daemon of its tooling.
const ATTACH_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the workbench may take to connect to a daemon that serves.
const REJOIN_TIMEOUT: Duration = Duration::from_secs(5);
const SERVE_POLL: Duration = Duration::from_millis(100);
const ACTIVITY_RETRY: Duration = Duration::from_secs(1);

/// What this build does with the Host daemon of its state directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ServiceRole {
    /// The installed app: it owns the service and converges it on this version.
    Converge(SemVer),
    /// Tooling owns the daemon, in a state directory of its own.
    Attach,
    /// Any other build in the installed state directory. It must not run at all.
    Refuse,
}

/// Only a signed release changes the service, and only the installed one (ADR-0101).
fn decide_role(build: Build, installed_directory: bool, app_version: &str) -> ServiceRole {
    match (build, installed_directory) {
        (Build::Release, true) => {
            SemVer::parse(app_version).map_or(ServiceRole::Attach, ServiceRole::Converge)
        }
        (Build::Preview | Build::Development, true) => ServiceRole::Refuse,
        (_, false) => ServiceRole::Attach,
    }
}

fn service_role(state_dir: &Path, app_version: &str) -> ServiceRole {
    let real = |path: &Path| path.canonicalize().unwrap_or_else(|_| path.into());
    decide_role(
        BUILD,
        real(state_dir) == real(&installed_state_dir()),
        app_version,
    )
}

/// Whether this build must stop before opening this directory.
#[must_use]
pub fn refuses_state_dir(state_dir: &Path, app_version: &str) -> bool {
    service_role(state_dir, app_version) == ServiceRole::Refuse
}

pub struct SystemHostService {
    os: Worker,
    role: ServiceRole,
    state_dir: PathBuf,
    environments: watch::Receiver<Option<EnvironmentClient>>,
    bundled_runtime: BundledRuntime,
    launching: AtomicBool,
}

impl SystemHostService {
    pub fn new(
        state_dir: PathBuf,
        environments: watch::Receiver<Option<EnvironmentClient>>,
        bundled_runtime: BundledRuntime,
        app_version: &str,
    ) -> Self {
        Self {
            // launchd and command installation use synchronous OS APIs and share one order.
            os: Worker::new("sigo-host-service", 4),
            role: service_role(&state_dir, app_version),
            state_dir,
            environments,
            bundled_runtime,
            launching: AtomicBool::new(true),
        }
    }

    const fn manages(&self) -> bool {
        matches!(self.role, ServiceRole::Converge(_))
    }

    /// The daemon that answers on the local socket, and whether it needs a newer Desktop.
    async fn serving(&self) -> Option<Answer> {
        let connected = EnvironmentClient::connect_local(
            self.state_dir.clone(),
            EnvironmentClientOptions::default(),
        )
        .await;
        let client = match connected {
            Ok(client) => client,
            Err(EnvironmentClientError::Channel(ChannelError::VersionMismatch {
                update_desktop,
                daemon_version,
            })) => {
                return Some(Answer {
                    daemon: ServingDaemon {
                        version: daemon_version.and_then(|text| SemVer::parse(&text).ok()),
                        compatible: false,
                        activity: None,
                    },
                    pid: None,
                    needs_newer_desktop: update_desktop,
                });
            }
            Err(error) => {
                tracing::info!(%error, "no Host daemon answers");
                return None;
            }
        };
        let status = client.status().await;
        client.shutdown().await;
        let status = status
            .inspect_err(|error| tracing::warn!(%error, "the Host daemon sent no status"))
            .ok()?;
        let daemon = status.daemon.as_ref();
        Some(Answer {
            daemon: ServingDaemon {
                version: daemon.and_then(|daemon| SemVer::parse(&daemon.app_version).ok()),
                compatible: true,
                activity: status.activity,
            },
            pid: daemon.map(|daemon| daemon.pid),
            needs_newer_desktop: false,
        })
    }

    async fn serving_within(&self, timeout: Duration) -> Option<Answer> {
        let deadline = Instant::now() + timeout;
        loop {
            let answer = self.serving().await;
            if answer.is_some() || Instant::now() >= deadline {
                return answer;
            }
            tokio::time::sleep(SERVE_POLL).await;
        }
    }

    /// Runs one launchd request off the async threads.
    async fn service<T: Send + 'static>(
        &self,
        request: impl FnOnce(&ServiceController<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> Result<T, UpdateFailure> {
        let state_dir = self.state_dir.clone();
        self.os
            .run(move || {
                let registration = daemon_registration(&state_dir)?;
                request(&ServiceController::new(
                    &registration,
                    sigo_store::acquire_registration_lock,
                ))
            })
            .await
            .map_err(|error| failure(&error))?
            .map_err(|error| match error {
                ServiceError::Blocked => UpdateFailure::Blocked,
                error => failure(&error),
            })
    }

    /// Dials the replaced daemon now instead of after the pause of the client, and waits for it, so
    /// that the end of a planned restart does not look like a lost connection.
    async fn rejoin(&self) {
        let active = self.environments.borrow().clone();
        let Some(environment) = active else {
            return;
        };
        if environment.snapshot().connected {
            return;
        }
        environment.request_reconnect();
        let mut connection = environment.subscribe();
        let connected = connection.wait_for(|snapshot| snapshot.connected);
        let _ = tokio::time::timeout(REJOIN_TIMEOUT, connected).await;
    }

    async fn run_updater(&self) -> Result<(), UpdateFailure> {
        let runtime = self
            .bundled_runtime
            .verify()
            .await
            .map_err(|error| failure(&error))?;
        run_updater(&runtime, &self.state_dir).await
    }
}

struct Answer {
    daemon: ServingDaemon,
    pid: Option<u64>,
    needs_newer_desktop: bool,
}

fn failure(error: &impl std::fmt::Display) -> UpdateFailure {
    UpdateFailure::Failed {
        details: error.to_string(),
    }
}

/// Runs `update --bootstrap` and reads its typed lines. The updater leads its own process group, so
/// it finishes or rolls back even when Desktop quits first.
async fn run_updater(runtime: &VerifiedRuntime, state_dir: &Path) -> Result<(), UpdateFailure> {
    let mut command = tokio::process::Command::from(runtime.command(state_dir));
    command
        .args(["update", "--bootstrap", "--json"])
        .stdout(Stdio::piped());
    let mut child = command.spawn().map_err(|error| failure(&error))?;
    let mut last_error = None;
    if let Some(stdout) = child.stdout.take() {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            match UpdateLine::parse(&line) {
                Ok(UpdateLine::Error { error }) => last_error = Some(error),
                Ok(UpdateLine::UpdateProgress { stage, message }) => {
                    tracing::info!(?stage, message, "updating the Host daemon");
                }
                Ok(UpdateLine::RuntimeUpdate {
                    version, service, ..
                }) => tracing::info!(version, ?service, "updated the Host daemon"),
                Err(error) => tracing::debug!(%error, "skipped an updater line"),
            }
        }
    }
    let status = child.wait().await.map_err(|error| failure(&error))?;
    if status.success() {
        return Ok(());
    }
    Err(match last_error {
        Some(error) if error.code == UpdateErrorCode::ServiceBlocked => UpdateFailure::Blocked,
        Some(error) => UpdateFailure::Failed {
            details: format!("{} {}", error.message, error.next),
        },
        None => UpdateFailure::Failed {
            details: format!("The updater ended early ({status})."),
        },
    })
}

/// Returns when the daemon behind `environment` reports that it is idle. It follows the connection
/// generations of the client and never dials (ADR-0093).
async fn idle_on(environment: &EnvironmentClient) {
    while let Ok(generation) = environment.next_generation(None).await {
        if let Ok(mut activity) = environment.watch_activity().await {
            while let Ok(Some(activity)) = activity.next().await {
                if activity == HostActivity::Idle {
                    return;
                }
            }
        }
        // The watch ended with its channel, or on one that stays.
        tokio::select! {
            _ = environment.next_generation(Some(generation)) => {}
            () = tokio::time::sleep(ACTIVITY_RETRY) => {}
        }
    }
    // No channel comes back to this client. Another client can take its place.
    std::future::pending::<()>().await;
}

const fn permission_of(state: ServiceState) -> ServicePermission {
    match state {
        ServiceState::TurnedOff => ServicePermission::TurnedOff,
        ServiceState::Blocked => ServicePermission::Blocked,
        _ => ServicePermission::Allowed,
    }
}

/// What launchd says, and whether its process is the one that serves.
fn read_status(status: &ServiceStatus, serving_pid: Option<u64>) -> (ServicePermission, bool) {
    let owned = status
        .pid
        .is_some_and(|pid| serving_pid == Some(u64::from(pid)));
    (permission_of(status.state), owned)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
}

fn look_at_command(home: &Path) -> CommandIssue {
    if installed_runtime_version(home).is_none() {
        return CommandIssue::None;
    }
    match SigoCommand::of_home(home).state() {
        Ok(CommandState::Installed) => CommandIssue::None,
        Ok(CommandState::Occupied) => CommandIssue::Occupied,
        Ok(CommandState::Outdated | CommandState::Missing) => CommandIssue::Missing,
        Err(error) => {
            tracing::warn!(%error, "could not look at the sigo command");
            CommandIssue::Missing
        }
    }
}

#[expect(
    clippy::redundant_closure_for_method_calls,
    reason = "the worker borrows a fresh service controller; method items fix its lifetime too early"
)]
impl HostServicePort for SystemHostService {
    fn converges_on(&self) -> Option<SemVer> {
        match self.role {
            ServiceRole::Converge(version) => Some(version),
            ServiceRole::Attach | ServiceRole::Refuse => None,
        }
    }

    fn observe(&self) -> BoxFuture<'_, HostObservation> {
        Box::pin(async {
            let launching = self.launching.swap(false, Ordering::AcqRel);
            let answer = if launching && !self.manages() {
                self.serving_within(ATTACH_TIMEOUT).await
            } else {
                self.serving().await
            };
            let pid = answer.as_ref().and_then(|answer| answer.pid);
            let (permission, service_owned) = match self.role {
                ServiceRole::Attach | ServiceRole::Refuse => (ServicePermission::Allowed, true),
                ServiceRole::Converge(_) => match self.service(|service| service.status()).await {
                    Ok(status) => read_status(&status, pid),
                    Err(error) => {
                        // The updater would fail on the same question, so an unknown owner is no
                        // reason to run it. It asks again before it changes anything.
                        tracing::warn!(?error, "could not read the Host daemon service");
                        (ServicePermission::Allowed, true)
                    }
                },
            };
            HostObservation {
                needs_newer_desktop: answer
                    .as_ref()
                    .is_some_and(|answer| answer.needs_newer_desktop),
                serving: answer.map(|answer| answer.daemon),
                service_owned,
                permission,
            }
        })
    }

    fn permission(&self) -> BoxFuture<'_, Option<ServicePermission>> {
        Box::pin(async {
            let status = self.service(|service| service.status()).await.ok()?;
            Some(permission_of(status.state))
        })
    }

    fn update(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        Box::pin(async {
            let result = self.run_updater().await;
            self.rejoin().await;
            result
        })
    }

    fn idle(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {
            let mut environments = self.environments.clone();
            loop {
                let Some(environment) = environments.borrow_and_update().clone() else {
                    if environments.changed().await.is_err() {
                        return std::future::pending().await;
                    }
                    continue;
                };
                tokio::select! {
                    () = idle_on(&environment) => return,
                    _ = environments.changed() => {}
                }
            }
        })
    }

    fn turn_on(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        Box::pin(async {
            if self.manages() && self.service(|service| service.status()).await?.installed {
                self.service(|service| service.start()).await?;
                let _ = self.serving_within(SERVE_TIMEOUT).await;
            }
            Ok(())
        })
    }

    fn restart(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        Box::pin(async {
            if self.manages() {
                self.service(|service| service.restart()).await?;
                let _ = self.serving_within(SERVE_TIMEOUT).await;
                self.rejoin().await;
            }
            Ok(())
        })
    }

    fn turn_off(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        Box::pin(async {
            if self.manages() {
                self.service(|service| service.stop()).await?;
            }
            Ok(())
        })
    }

    fn remove(&self) -> BoxFuture<'_, Result<(), UpdateFailure>> {
        Box::pin(async {
            if !self.manages() {
                return Ok(());
            }
            // First, so that a failure leaves a service that still runs and can be removed again.
            self.os
                .run(|| home_dir().map_or(Ok(()), |home| remove_command(&home)))
                .await
                .map_err(|error| failure(&error))?
                .map_err(|error| UpdateFailure::Failed {
                    details: format!(
                        "Could not remove the sigo command: {error}. Delete ~/.local/bin/sigo, then try again."
                    ),
                })?;
            if self.service(|service| service.status()).await?.installed {
                self.service(|service| service.uninstall()).await?;
            }
            Ok(())
        })
    }

    fn install_command(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {
            if !self.manages() {
                return;
            }
            let installed = self
                .os
                .run(|| install_command(&home_dir()?))
                .await
                .map_err(|error| error.to_string());
            tracing::info!(?installed, "installed the sigo command");
        })
    }

    fn command_issue(&self) -> BoxFuture<'_, CommandIssue> {
        Box::pin(async {
            if !self.manages() {
                return CommandIssue::None;
            }
            let look = || home_dir().map_or(CommandIssue::None, |home| look_at_command(&home));
            let issue = self.os.run(look).await.unwrap_or_default();
            if issue == CommandIssue::None {
                return issue;
            }
            // `Remove Sigo` takes the command away on purpose.
            match self.service(|service| service.status()).await {
                Ok(status) if !status.installed => CommandIssue::None,
                _ => issue,
            }
        })
    }

    fn start_failure(&self) -> BoxFuture<'_, StartFailure> {
        Box::pin(async {
            if self.bundled_runtime.is_rejected() {
                return StartFailure {
                    damaged: true,
                    ..StartFailure::default()
                };
            }
            let dir = self.state_dir.clone();
            match self.os.run(move || read_startup_health(&dir)).await {
                Ok(Ok(Some(StartupHealth::Failed {
                    version,
                    code,
                    message,
                    consecutive_failures,
                    ..
                }))) => StartFailure {
                    attempts: consecutive_failures,
                    damaged: false,
                    details: format!(
                        "Sigo {version} did not start: {message} ({})",
                        code.as_deref().unwrap_or("no code")
                    ),
                },
                _ => StartFailure::default(),
            }
        })
    }
}

#[cfg(test)]
#[path = "host_service_port_tests.rs"]
mod tests;
