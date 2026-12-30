//! The Host daemon service of this computer as one state (ADR-0101).
//!
//! [`HostServiceStore`] is the only owner of that state. It converges the installed service on the
//! bundled runtime at launch, runs `Turn on` and `Turn off`, and publishes one [`HostService`]. The
//! workbench, the menu bar and TSX follow it; none of them compares versions.

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    Convergence, HostDaemonObservation, ServingDaemon, decide_convergence,
};
use sigo_types::BoxFuture;
use sigo_types::version::SemVer;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

/// Work that takes less than this shows only the loading shape (decision 0196).
const ANNOUNCE_AFTER: Duration = Duration::from_secs(1);

/// How often a blocked service looks whether macOS allows it now.
const PERMISSION_RECHECK: Duration = Duration::from_secs(3);

/// What this computer's service is doing, in the states of the `DeskComputer*` boards.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HostService {
    /// Sigo looks at the service, or works on it for less than a second.
    #[default]
    Loading,
    Starting,
    Updating,
    Running,
    /// It runs, but the other devices of the Account lost it.
    Unreachable {
        lost_at_ms: i64,
    },
    /// The bundled version did not take over.
    UpdateFailed {
        /// Whether the version that still runs can open terminals here.
        terminals_open: bool,
        details: String,
    },
    /// macOS does not let Sigo run in the background.
    Blocked {
        terminals_open: bool,
    },
    TurnedOff,
    StartFailed {
        attempts: u32,
        /// The bundled runtime failed verification, so only a new installation helps.
        damaged: bool,
        details: String,
    },
    /// A newer service runs that this app cannot use.
    UpdateDesktop,
}

impl HostService {
    /// Whether the workbench of this computer can open.
    #[must_use]
    pub const fn opens_workbench(&self) -> bool {
        match self {
            Self::Running | Self::Unreachable { .. } => true,
            Self::UpdateFailed { terminals_open, .. } | Self::Blocked { terminals_open } => {
                *terminals_open
            }
            Self::Loading
            | Self::Starting
            | Self::Updating
            | Self::TurnedOff
            | Self::StartFailed { .. }
            | Self::UpdateDesktop => false,
        }
    }
}

/// What the service manager lets the service do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServicePermission {
    Allowed,
    /// The person turned the service off.
    TurnedOff,
    /// macOS does not allow the background item.
    Blocked,
}

/// One look at the Host daemon and its service.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostObservation {
    pub serving: Option<ServingDaemon>,
    /// The serving daemon speaks a newer protocol than this app.
    pub needs_newer_desktop: bool,
    /// Whether the service runs the serving daemon. A child of Desktop 0.1.30 or one started by
    /// hand is not the service.
    pub service_owned: bool,
    pub permission: ServicePermission,
}

/// Why `sigo` does not run in a terminal, for Settings to explain. The installation of the runtime
/// installs the command too (ADR-0126).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum CommandIssue {
    #[default]
    None,
    /// Another program has the name, and Sigo keeps it.
    Occupied,
    Missing,
}

/// Why the last start failed, from the daemon's own health file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StartFailure {
    pub attempts: u32,
    pub damaged: bool,
    pub details: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum UpdateFailure {
    #[error("{} {}", sigo_os_service::ServiceError::Blocked, sigo_os_service::ServiceError::Blocked.next())]
    Blocked,
    #[error("{details}")]
    Failed { details: String },
}

/// The system around the store: the local socket, the service manager and the updater process.
pub trait HostServicePort: Send + Sync {
    /// The version of the bundled runtime, or `None` in a build that never changes the service.
    fn converges_on(&self) -> Option<SemVer>;
    fn observe(&self) -> BoxFuture<'_, HostObservation>;
    /// What the service manager lets the service do, or `None` when it does not answer.
    fn permission(&self) -> BoxFuture<'_, Option<ServicePermission>>;
    /// Installs the bundled runtime and moves the service to it. It never turns the service on.
    /// Returns when the workbench is connected again, or did not connect in time.
    fn update(&self) -> BoxFuture<'_, Result<(), UpdateFailure>>;
    /// Returns when the daemon reports that no Bot turn runs.
    fn idle(&self) -> BoxFuture<'_, ()>;
    /// Lets the service run and starts it, with the runtime that is installed, if there is one.
    fn turn_on(&self) -> BoxFuture<'_, Result<(), UpdateFailure>>;
    /// Returns like [`Self::update`].
    fn restart(&self) -> BoxFuture<'_, Result<(), UpdateFailure>>;
    fn turn_off(&self) -> BoxFuture<'_, Result<(), UpdateFailure>>;
    fn remove(&self) -> BoxFuture<'_, Result<(), UpdateFailure>>;
    /// Installs the `sigo` command alone. Unlike [`Self::update`] it never restarts the service, so
    /// it does not end a Bot turn.
    fn install_command(&self) -> BoxFuture<'_, ()>;
    fn command_issue(&self) -> BoxFuture<'_, CommandIssue>;
    fn start_failure(&self) -> BoxFuture<'_, StartFailure>;
}

enum Request {
    Launch,
    Retry,
    Reconnect,
    TurnOn,
    TurnOff,
    Remove,
    InstallCommand,
    Look,
    LostSince(Option<i64>),
    #[cfg(test)]
    UpdateWhenIdle,
}

struct Command {
    request: Request,
    reply: oneshot::Sender<Result<(), UpdateFailure>>,
}

/// The service command queue waits for space on explicit requests. A state-directory hint can
/// be dropped when the queue is full: every outstanding operation already checks the service.
#[derive(Clone)]
pub struct HostServiceStore {
    commands: mpsc::Sender<Command>,
    state: watch::Receiver<HostService>,
    restarts: watch::Receiver<bool>,
    command_issue: watch::Receiver<CommandIssue>,
    port: Arc<dyn HostServicePort>,
}

/// The tracked task alone owns service convergence and the deferred update.
pub struct HostServiceTask {
    commands: mpsc::Receiver<Command>,
    port: Arc<dyn HostServicePort>,
    launched_at: Instant,
    waiting_for_idle: bool,
    lost_at_ms: Option<i64>,
    state: watch::Sender<HostService>,
    restarts: watch::Sender<bool>,
    command_issue: watch::Sender<CommandIssue>,
}

impl HostServiceStore {
    pub fn new(port: Arc<dyn HostServicePort>) -> (Self, HostServiceTask) {
        let (commands, inbox) = mpsc::channel(8);
        let (state, snapshot) = watch::channel(HostService::default());
        let (restarts, restart_state) = watch::channel(false);
        let (command_issue, issue) = watch::channel(CommandIssue::default());
        let task = HostServiceTask {
            commands: inbox,
            port: Arc::clone(&port),
            launched_at: Instant::now(),
            waiting_for_idle: false,
            lost_at_ms: None,
            state,
            restarts,
            command_issue,
        };
        (
            Self {
                commands,
                state: snapshot,
                restarts: restart_state,
                command_issue: issue,
                port,
            },
            task,
        )
    }

    #[must_use]
    pub fn current(&self) -> HostService {
        self.state.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<HostService> {
        self.state.clone()
    }

    #[must_use]
    pub fn restarts(&self) -> bool {
        *self.restarts.borrow()
    }

    #[must_use]
    pub fn subscribe_restarts(&self) -> watch::Receiver<bool> {
        self.restarts.clone()
    }

    #[must_use]
    pub fn command_issue(&self) -> CommandIssue {
        *self.command_issue.borrow()
    }

    #[must_use]
    pub fn subscribe_command_issue(&self) -> watch::Receiver<CommandIssue> {
        self.command_issue.clone()
    }

    async fn request(&self, request: Request) -> Result<(), UpdateFailure> {
        let stopped = || UpdateFailure::Failed {
            details: String::from("The service supervisor stopped. Reopen Sigo and try again."),
        };
        let (reply, result) = oneshot::channel();
        let command = Command { request, reply };
        if matches!(command.request, Request::Look) {
            if self.commands.try_send(command).is_err() {
                return Ok(());
            }
        } else {
            self.commands.send(command).await.map_err(|_| stopped())?;
        }
        result.await.map_err(|_| stopped())?
    }

    /// Converge once at launch. A failed update needs an explicit retry.
    pub async fn converge_at_launch(&self) {
        let _ = self.request(Request::Launch).await;
    }

    pub async fn try_again(&self) {
        let _ = self.request(Request::Retry).await;
    }

    pub async fn reconnect(&self) {
        let _ = self.request(Request::Reconnect).await;
    }

    pub async fn turn_on(&self) -> Result<(), UpdateFailure> {
        self.request(Request::TurnOn).await
    }

    pub async fn turn_off(&self) -> Result<(), UpdateFailure> {
        self.request(Request::TurnOff).await
    }

    pub async fn remove(&self) -> Result<(), UpdateFailure> {
        self.request(Request::Remove).await
    }

    /// `Try again` of the command. What still stands in the way is in [`Self::command_issue`].
    pub async fn install_command(&self) {
        let _ = self.request(Request::InstallCommand).await;
    }

    pub async fn look_again(&self) {
        let _ = self.request(Request::Look).await;
    }

    pub async fn set_lost_since(&self, lost_at_ms: Option<i64>) {
        let _ = self.request(Request::LostSince(lost_at_ms)).await;
    }

    #[cfg(test)]
    async fn update_when_idle(&self) {
        let _ = self.request(Request::UpdateWhenIdle).await;
    }

    /// Returns once macOS allows a service that it blocked: nothing reports that change.
    pub async fn wait_until_allowed(&self) {
        loop {
            tokio::time::sleep(PERMISSION_RECHECK).await;
            let permission = self.port.permission().await;
            if permission.is_some_and(|permission| permission != ServicePermission::Blocked) {
                return;
            }
        }
    }
}

impl HostServiceTask {
    /// A slow Bot must never hold up an explicit turn-off. Recheck the service only after idle.
    pub async fn run(mut self) {
        loop {
            let port = Arc::clone(&self.port);
            tokio::select! {
                biased;
                command = self.commands.recv() => {
                    let Some(command) = command else { return; };
                    let result = self.apply(command.request).await;
                    self.look_at_command().await;
                    let _ = command.reply.send(result);
                }
                () = port.idle(), if self.waiting_for_idle => {
                    self.update_when_idle().await;
                    self.look_at_command().await;
                }
            }
        }
    }

    async fn apply(&mut self, request: Request) -> Result<(), UpdateFailure> {
        match request {
            Request::Launch => self.converge(self.launched_at + ANNOUNCE_AFTER).await,
            Request::Retry => self.try_again().await,
            Request::Reconnect => self.reconnect().await,
            Request::TurnOn => return self.turn_on().await,
            Request::TurnOff => return self.turn_off().await,
            Request::Remove => return self.remove().await,
            Request::InstallCommand => self.port.install_command().await,
            Request::Look => self.look(self.known_failure()).await,
            Request::LostSince(at) => self.set_lost_since(at),
            #[cfg(test)]
            Request::UpdateWhenIdle => {
                self.port.idle().await;
                self.update_when_idle().await;
            }
        }
        Ok(())
    }

    fn current(&self) -> HostService {
        self.state.borrow().clone()
    }

    async fn look_at_command(&self) {
        let next = self.port.command_issue().await;
        self.command_issue
            .send_if_modified(|issue| std::mem::replace(issue, next) != next);
    }

    /// Announces a planned restart until the guard drops.
    fn announce_restart(&self) -> impl Drop + use<> {
        struct Announced(watch::Sender<bool>);
        impl Drop for Announced {
            fn drop(&mut self) {
                self.0.send_replace(false);
            }
        }
        self.restarts.send_replace(true);
        Announced(self.restarts.clone())
    }

    /// `Try again`.
    async fn try_again(&mut self) {
        if !self.current().opens_workbench() {
            self.publish(HostService::Loading);
        }
        self.converge(Instant::now() + ANNOUNCE_AFTER).await;
    }

    async fn converge(&mut self, announce_at: Instant) {
        self.waiting_for_idle = false;
        let observed = self.port.observe().await;
        let work = match self.decide(&observed) {
            Convergence::Current | Convergence::DesktopOutdated { .. } => {
                return self.settle(&observed, None).await;
            }
            // The workbench opens, and nothing says that an update waits.
            Convergence::UpgradeWhenIdle => {
                self.settle(&observed, None).await;
                self.waiting_for_idle = true;
                return;
            }
            Convergence::UpgradeNow => HostService::Updating,
            Convergence::InstallAndStart => HostService::Starting,
            // The runtime is for the next `Turn on`.
            Convergence::InstallOnly => {
                if observed.serving.is_none() {
                    self.publish(HostService::TurnedOff);
                }
                HostService::Updating
            }
        };
        // A retry from Settings keeps the workbench that is open, and a service that is off stays off.
        let current = self.current();
        let quiet = current.opens_workbench() || current == HostService::TurnedOff;
        self.update(work, (!quiet).then_some(announce_at)).await;
    }

    fn decide(&self, observed: &HostObservation) -> Convergence {
        decide(self.port.converges_on(), observed)
    }

    /// A second turn can start between the idle report and the observation.
    async fn update_when_idle(&mut self) {
        self.waiting_for_idle = false;
        if !self.current().opens_workbench() {
            return;
        }
        let observed = self.port.observe().await;
        match self.decide(&observed) {
            Convergence::UpgradeWhenIdle => self.waiting_for_idle = true,
            Convergence::UpgradeNow | Convergence::InstallAndStart => {
                self.update(HostService::Updating, None).await;
            }
            Convergence::Current
            | Convergence::DesktopOutdated { .. }
            | Convergence::InstallOnly => {}
        }
    }

    /// Runs the updater, and publishes `work` from `announce_at` on.
    async fn update(&self, work: HostService, announce_at: Option<Instant>) {
        let _announced = self.announce_restart();
        let mut update = self.port.update();
        let result = match announce_at {
            None => update.await,
            Some(at) => tokio::select! {
                biased;
                result = &mut update => result,
                () = tokio::time::sleep_until(at) => {
                    self.publish(work);
                    update.await
                }
            },
        };
        if let Err(failure) = &result {
            tracing::warn!(?failure, "could not update the Host daemon");
        }
        self.look(result.err()).await;
    }

    /// `Turn on`. The installed runtime can be older than the bundled one, so this converges too.
    /// Fails when the service is still turned off.
    async fn turn_on(&mut self) -> Result<(), UpdateFailure> {
        self.publish(HostService::Starting);
        let result = self.port.turn_on().await;
        if result == Err(UpdateFailure::Blocked) {
            self.look(Some(UpdateFailure::Blocked)).await;
            return Ok(());
        }
        self.converge(Instant::now() + ANNOUNCE_AFTER).await;
        if self.current() == HostService::TurnedOff {
            return result;
        }
        Ok(())
    }

    /// `Reconnect`, when the other devices lost this computer.
    async fn reconnect(&self) {
        let _announced = self.announce_restart();
        let result = self.port.restart().await;
        self.look(result.err()).await;
    }

    /// `Turn off on this computer`. It stays off until [`Self::turn_on`].
    async fn turn_off(&mut self) -> Result<(), UpdateFailure> {
        let result = self.port.turn_off().await;
        self.settle_off(result).await
    }

    /// `Remove Sigo`.
    async fn remove(&mut self) -> Result<(), UpdateFailure> {
        let result = self.port.remove().await;
        self.settle_off(result).await
    }

    /// A request that failed may still have stopped the service, so only a look tells.
    async fn settle_off(&mut self, result: Result<(), UpdateFailure>) -> Result<(), UpdateFailure> {
        if result.is_ok() {
            self.waiting_for_idle = false;
            self.publish(HostService::TurnedOff);
        } else {
            self.look(self.known_failure()).await;
        }
        result
    }

    /// A daemon that came back does not undo a failed update.
    fn known_failure(&self) -> Option<UpdateFailure> {
        match self.current() {
            HostService::UpdateFailed { details, .. } => Some(UpdateFailure::Failed { details }),
            _ => None,
        }
    }

    /// Settles on what serves now.
    async fn look(&self, failure: Option<UpdateFailure>) {
        let observed = self.port.observe().await;
        self.settle(&observed, failure).await;
    }

    /// Tells whether the other devices of the Account reach this computer.
    fn set_lost_since(&mut self, lost_at_ms: Option<i64>) {
        self.lost_at_ms = lost_at_ms;
        if matches!(
            self.current(),
            HostService::Running | HostService::Unreachable { .. }
        ) {
            self.publish(HostService::Running);
        }
    }

    /// The state after an attempt, from what serves now and why the attempt failed.
    async fn settle(&self, observed: &HostObservation, failure: Option<UpdateFailure>) {
        let blocked = failure == Some(UpdateFailure::Blocked)
            || (observed.permission == ServicePermission::Blocked && !observed.service_owned);
        let next = match &observed.serving {
            Some(_) if observed.needs_newer_desktop => HostService::UpdateDesktop,
            Some(serving) if blocked => HostService::Blocked {
                terminals_open: serving.compatible,
            },
            None if blocked => HostService::Blocked {
                terminals_open: false,
            },
            Some(serving) => match failure {
                Some(UpdateFailure::Failed { details }) => HostService::UpdateFailed {
                    terminals_open: serving.compatible,
                    details,
                },
                _ if serving.compatible => HostService::Running,
                _ => HostService::UpdateFailed {
                    terminals_open: false,
                    details: older_daemon_details(serving.version),
                },
            },
            None if observed.permission == ServicePermission::TurnedOff => HostService::TurnedOff,
            None => {
                let start = self.port.start_failure().await;
                let details = match failure {
                    Some(UpdateFailure::Failed { details }) if start.details.is_empty() => details,
                    Some(UpdateFailure::Failed { details }) => {
                        format!("{details}\n{}", start.details)
                    }
                    _ => start.details,
                };
                HostService::StartFailed {
                    attempts: start.attempts,
                    damaged: start.damaged,
                    details,
                }
            }
        };
        self.publish(next);
    }

    fn publish(&self, next: HostService) {
        let next = match (next, self.lost_at_ms) {
            (HostService::Running, Some(lost_at_ms)) => HostService::Unreachable { lost_at_ms },
            (next, _) => next,
        };
        self.state.send_if_modified(|state| {
            if *state == next {
                return false;
            }
            *state = next;
            true
        });
    }
}

fn decide(bundled: Option<SemVer>, observed: &HostObservation) -> Convergence {
    match bundled {
        Some(bundled) if !observed.needs_newer_desktop => decide_convergence(
            bundled,
            &HostDaemonObservation {
                serving: observed.serving.clone(),
                service_owned: observed.service_owned,
                turned_off: observed.permission == ServicePermission::TurnedOff,
            },
        ),
        // This build uses what serves, or the daemon speaks a protocol that is still to come.
        _ => Convergence::Current,
    }
}

fn older_daemon_details(version: Option<SemVer>) -> String {
    let version = version.map_or_else(|| String::from("an unknown version"), |v| v.to_string());
    format!("The Host daemon is {version}, which this app cannot use.")
}

#[cfg(test)]
#[path = "host_service_tests.rs"]
mod tests;
