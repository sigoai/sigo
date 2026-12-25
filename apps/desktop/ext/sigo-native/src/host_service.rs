//! The Host daemon service of this computer as one state (ADR-0101).
//!
//! [`HostServiceStore`] is the only owner of that state. It converges the installed service on the
//! bundled runtime at launch, runs `Turn on` and `Turn off`, and publishes one [`HostService`]. The
//! workbench, the menu bar and TSX follow it; none of them compares versions.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    Convergence, HostDaemonObservation, ServingDaemon, decide_convergence,
};
use sigo_types::sync::MutexExt;
use sigo_types::version::SemVer;
use tokio::sync::{Mutex, Notify, watch};
use tokio::time::Instant;

/// Work that takes less than this shows only the loading shape (decision 0196).
const ANNOUNCE_AFTER: Duration = Duration::from_secs(1);

/// How often a blocked service looks whether macOS allows it now.
const PERMISSION_RECHECK: Duration = Duration::from_secs(3);

/// What this computer's service is doing, in the states of the `DeskComputer*` boards.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[prop(tag = "kind")]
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
pub(crate) enum ServicePermission {
    Allowed,
    /// The person turned the service off.
    TurnedOff,
    /// macOS does not allow the background item.
    Blocked,
}

/// One look at the Host daemon and its service.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HostObservation {
    pub(crate) serving: Option<ServingDaemon>,
    /// The serving daemon speaks a newer protocol than this app.
    pub(crate) needs_newer_desktop: bool,
    /// Whether the service runs the serving daemon. A child of Desktop 0.1.30 or one started by
    /// hand is not the service.
    pub(crate) service_owned: bool,
    pub(crate) permission: ServicePermission,
}

/// Why the last start failed, from the daemon's own health file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct StartFailure {
    pub(crate) attempts: u32,
    pub(crate) damaged: bool,
    pub(crate) details: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UpdateFailure {
    Blocked,
    Failed { details: String },
}

pub(crate) type PortFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The system around the store: the local socket, the service manager and the updater process.
pub(crate) trait HostServicePort: Send + Sync {
    /// The version of the bundled runtime, or `None` in a build that never changes the service.
    fn converges_on(&self) -> Option<SemVer>;
    fn observe(&self) -> PortFuture<'_, HostObservation>;
    /// What the service manager lets the service do, or `None` when it does not answer.
    fn permission(&self) -> PortFuture<'_, Option<ServicePermission>>;
    /// Installs the bundled runtime and moves the service to it. It never turns the service on.
    /// Returns when the workbench is connected again, or did not connect in time.
    fn update(&self) -> PortFuture<'_, Result<(), UpdateFailure>>;
    /// Returns when the daemon reports that no Bot turn runs.
    fn idle(&self) -> PortFuture<'_, ()>;
    /// Lets the service run and starts it, with the runtime that is installed, if there is one.
    fn turn_on(&self) -> PortFuture<'_, Result<(), UpdateFailure>>;
    /// Returns like [`Self::update`].
    fn restart(&self) -> PortFuture<'_, Result<(), UpdateFailure>>;
    fn turn_off(&self) -> PortFuture<'_, Result<(), UpdateFailure>>;
    fn remove(&self) -> PortFuture<'_, Result<(), UpdateFailure>>;
    /// Writes the `sigo` command that runs the installed runtime.
    fn install_command(&self) -> PortFuture<'_, Result<(), UpdateFailure>>;
    fn start_failure(&self) -> StartFailure;
}

struct Inner {
    port: Arc<dyn HostServicePort>,
    launched_at: Instant,
    /// Held while something works on the service, so two actions never overlap.
    operation: Mutex<()>,
    /// An update waits until the running Bot turns end.
    update_waits: Notify,
    /// When the Account lost this computer. It shows only while the service runs.
    lost_at_ms: std::sync::Mutex<Option<i64>>,
    state: watch::Sender<HostService>,
    /// Sigo itself is replacing the daemon, so a connection that ends now was not lost.
    restarts: watch::Sender<bool>,
}

/// Owner of the service state of this computer. Clones share it.
#[derive(Clone)]
pub struct HostServiceStore {
    inner: Arc<Inner>,
}

impl HostServiceStore {
    pub(crate) fn new(port: Arc<dyn HostServicePort>) -> Self {
        Self {
            inner: Arc::new(Inner {
                port,
                launched_at: Instant::now(),
                operation: Mutex::new(()),
                update_waits: Notify::new(),
                lost_at_ms: std::sync::Mutex::new(None),
                state: watch::Sender::new(HostService::default()),
                restarts: watch::Sender::new(false),
            }),
        }
    }

    #[must_use]
    pub fn current(&self) -> HostService {
        self.inner.state.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<HostService> {
        self.inner.state.subscribe()
    }

    /// Whether Sigo restarts or updates the service right now.
    #[must_use]
    pub fn restarts(&self) -> bool {
        *self.inner.restarts.borrow()
    }

    #[must_use]
    pub(crate) fn subscribe_restarts(&self) -> watch::Receiver<bool> {
        self.inner.restarts.subscribe()
    }

    /// Announces a planned restart until the guard drops. Needs the operation lock.
    pub(crate) fn announce_restart(&self) -> impl Drop + use<> {
        struct Announced(watch::Sender<bool>);
        impl Drop for Announced {
            fn drop(&mut self) {
                self.0.send_replace(false);
            }
        }
        self.inner.restarts.send_replace(true);
        Announced(self.inner.restarts.clone())
    }

    /// Converges the service on the bundled runtime, then runs the updates that wait for a Bot. Run it
    /// once per launch: a failure is not tried again until the person asks for it.
    pub async fn run(&self) {
        self.converge_at_launch().await;
        loop {
            self.inner.update_waits.notified().await;
            self.update_when_idle().await;
        }
    }

    async fn converge_at_launch(&self) {
        let _operation = self.inner.operation.lock().await;
        self.converge(self.inner.launched_at + ANNOUNCE_AFTER).await;
    }

    /// `Try again`.
    pub(crate) async fn try_again(&self) {
        let _operation = self.inner.operation.lock().await;
        if !self.current().opens_workbench() {
            self.publish(HostService::Loading);
        }
        self.converge(Instant::now() + ANNOUNCE_AFTER).await;
    }

    /// Needs the operation lock, like every function that changes the service.
    async fn converge(&self, announce_at: Instant) {
        let observed = self.inner.port.observe().await;
        let work = match self.decide(&observed) {
            Convergence::Current | Convergence::DesktopOutdated { .. } => {
                return self.settle(&observed, None);
            }
            // The workbench opens, and nothing says that an update waits.
            Convergence::UpgradeWhenIdle => {
                self.settle(&observed, None);
                return self.inner.update_waits.notify_one();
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
        match self.inner.port.converges_on() {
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

    /// Updates a daemon that worked for a Bot when the store looked at it.
    async fn update_when_idle(&self) {
        loop {
            self.inner.port.idle().await;
            let _operation = self.inner.operation.lock().await;
            if !self.current().opens_workbench() {
                return;
            }
            let observed = self.inner.port.observe().await;
            match self.decide(&observed) {
                Convergence::UpgradeWhenIdle => {}
                Convergence::UpgradeNow | Convergence::InstallAndStart => {
                    return self.update(HostService::Updating, None).await;
                }
                Convergence::Current
                | Convergence::DesktopOutdated { .. }
                | Convergence::InstallOnly => return,
            }
        }
    }

    /// Runs the updater, and publishes `work` from `announce_at` on.
    async fn update(&self, work: HostService, announce_at: Option<Instant>) {
        let _announced = self.announce_restart();
        let mut update = self.inner.port.update();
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
    pub(crate) async fn turn_on(&self) -> Result<(), UpdateFailure> {
        let _operation = self.inner.operation.lock().await;
        self.publish(HostService::Starting);
        let result = self.inner.port.turn_on().await;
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
    pub async fn reconnect(&self) {
        let _operation = self.inner.operation.lock().await;
        let _announced = self.announce_restart();
        let result = self.inner.port.restart().await;
        self.look(result.err()).await;
    }

    /// `Turn off on this computer`. It stays off until [`Self::turn_on`].
    pub(crate) async fn turn_off(&self) -> Result<(), UpdateFailure> {
        let _operation = self.inner.operation.lock().await;
        let result = self.inner.port.turn_off().await;
        self.settle_off(result).await
    }

    /// `Remove Sigo`.
    pub(crate) async fn remove(&self) -> Result<(), UpdateFailure> {
        let _operation = self.inner.operation.lock().await;
        let result = self.inner.port.remove().await;
        self.settle_off(result).await
    }

    /// A request that failed may still have stopped the service, so only a look tells.
    async fn settle_off(&self, result: Result<(), UpdateFailure>) -> Result<(), UpdateFailure> {
        if result.is_ok() {
            self.publish(HostService::TurnedOff);
        } else {
            self.look(self.known_failure()).await;
        }
        result
    }

    /// `Install sigo command`. The command runs the installed runtime, so this waits for work on the
    /// service and never changes it.
    pub(crate) async fn install_command(&self) -> Result<(), UpdateFailure> {
        let _operation = self.inner.operation.lock().await;
        self.inner.port.install_command().await
    }

    /// Looks again after the connection was lost or the state directory changed. Work in progress
    /// settles the state by itself.
    pub async fn look_again(&self) {
        let Ok(_operation) = self.inner.operation.try_lock() else {
            return;
        };
        self.look(self.known_failure()).await;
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
        let observed = self.inner.port.observe().await;
        self.settle(&observed, failure);
    }

    /// Returns once macOS allows a service that it blocked: nothing reports that change.
    pub(crate) async fn wait_until_allowed(&self) {
        loop {
            tokio::time::sleep(PERMISSION_RECHECK).await;
            let permission = self.inner.port.permission().await;
            if permission.is_some_and(|permission| permission != ServicePermission::Blocked) {
                return;
            }
        }
    }

    /// Tells whether the other devices of the Account reach this computer.
    pub fn set_lost_since(&self, lost_at_ms: Option<i64>) {
        *self.inner.lost_at_ms.lock_unpoisoned() = lost_at_ms;
        self.change(|state| {
            matches!(
                state,
                HostService::Running | HostService::Unreachable { .. }
            )
            .then_some(HostService::Running)
        });
    }

    /// The state after an attempt, from what serves now and why the attempt failed.
    fn settle(&self, observed: &HostObservation, failure: Option<UpdateFailure>) {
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
                let start = self.inner.port.start_failure();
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
        self.change(|_| Some(next));
    }

    /// Replaces the state with what `next` makes of it. Nothing else can change the state in between.
    fn change(&self, next: impl FnOnce(&HostService) -> Option<HostService>) {
        self.inner.state.send_if_modified(|state| {
            let Some(next) = next(state) else {
                return false;
            };
            let next = match (next, *self.inner.lost_at_ms.lock_unpoisoned()) {
                (HostService::Running, Some(lost_at_ms)) => HostService::Unreachable { lost_at_ms },
                (next, _) => next,
            };
            let changed = *state != next;
            *state = next;
            changed
        });
    }
}

fn older_daemon_details(version: Option<SemVer>) -> String {
    let version = version.map_or_else(|| String::from("an unknown version"), |v| v.to_string());
    format!("The Host daemon is {version}, which this app cannot use.")
}

#[cfg(test)]
#[path = "host_service_tests.rs"]
mod tests;
