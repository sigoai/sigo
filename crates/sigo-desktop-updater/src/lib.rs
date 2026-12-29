//! In-app updates of Sigo Desktop and the signed minimum-version gate (ADR-0087 section 7).
//!
//! One task ([`UpdaterStore`] sends it commands) owns the state. A check reads the signed feed,
//! and a newer version is downloaded, unpacked and verified in the background, so that a restart
//! or a quit only has to rename. The schedule decides when that happens without being asked. The
//! app that embeds this crate replaces itself behind [`AppInstaller`].

mod actor;
mod device;
mod feed;
mod files;
mod install;
mod machine;
mod page;
mod relaunch;
mod remote_update;
mod schedule;
mod snapshot;
#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use sigo_environment_client::{EnvironmentClient, PowerEventStream};
use thiserror::Error;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;

use actor::{Actor, Command, Request};
pub use files::{UpdateHandoffReceipt, UpdatePreferences, WindowBounds};
use files::{consume_matching_handoff, default_app_data_dir, load_preferences};
#[cfg(any(test, feature = "automation", feature = "test-support"))]
pub use install::RecordedInstaller;
pub use install::{AppInstaller, InstallError, PreparedUpdate};
use machine::{Asked, Machine, WhileUnsynced, WindowContext};
pub use relaunch::{Relaunch, bundle_of};
pub use schedule::Attendance;
use schedule::{STARTUP_CHECK_DELAY, Unattended, UpdateWork};
pub use snapshot::{
    UnsyncedChanges, UpdateAction, UpdateItem, UpdateState, UpdateStep, UpdaterSnapshot,
};

/// Production official R2 feed URL for Apple Silicon NSH Desktop updates.
pub const OFFICIAL_UPDATE_FEED_URL: &str = "https://updates.sigo.sh/nsh/stable/latest.json";

/// Compile-time pinned Ed25519 verifying key for production builds (43-char base64url or
/// 44-char base64). Set via `SIGO_DESKTOP_UPDATE_PUBLIC_KEY` during CI release builds.
pub const OFFICIAL_UPDATE_PUBLIC_KEY: Option<&str> = option_env!("SIGO_DESKTOP_UPDATE_PUBLIC_KEY");

// The packaging script uses the same version for the macOS bundle and updater.
pub const APP_VERSION: &str = match option_env!("SIGO_DESKTOP_RELEASE_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

/// Production environment variable that disables all update checks and network requests (DP-129).
pub const DISABLE_AUTO_UPDATE_ENV: &str = "SIGO_DISABLE_AUTO_UPDATE";

/// Typed errors returned by updater operations.
#[derive(Debug, Error)]
pub enum UpdaterError {
    /// Invalid user-supplied update setting.
    #[error("Invalid update setting.")]
    InvalidSetting,

    /// No update is currently available or ready for the requested action.
    #[error("No update is available for this action.")]
    NotReady,

    /// External URL failed validation.
    #[error("Update URL must use https or http scheme.")]
    InvalidUrl,

    /// The system did not open the page.
    #[error("Could not open the Desktop download page.")]
    PageNotOpened,

    /// The user's choice could not be written.
    #[error("Could not save this setting. Please try again.")]
    NotSaved,

    /// The app on disk is as it was.
    #[error("Could not install the update. Please try again.")]
    InstallFailed,

    /// The owning runtime has stopped accepting commands.
    #[error("Desktop updates have stopped. Restart Sigo and try again.")]
    Stopped,
}

/// Runtime configuration for [`UpdaterStore`].
#[derive(Debug, Clone)]
pub struct UpdaterConfig {
    pub current_version: String,
    pub feed_url: String,
    pub public_key: Option<String>,
    pub data_dir: PathBuf,
    pub disabled: bool,
    pub allow_loopback_http: bool,
}

impl UpdaterConfig {
    /// Builds runtime configuration from production defaults (plus test overrides ONLY when
    /// `feature = "automation"` is compiled in).
    pub fn from_env() -> Self {
        let config = Self {
            current_version: APP_VERSION.to_owned(),
            feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
            public_key: OFFICIAL_UPDATE_PUBLIC_KEY.map(ToOwned::to_owned),
            data_dir: default_app_data_dir(),
            disabled: is_truthy_env(DISABLE_AUTO_UPDATE_ENV),
            allow_loopback_http: false,
        };
        #[cfg(feature = "automation")]
        let config = Self {
            current_version: non_empty_env("SIGO_TEST_APP_VERSION")
                .unwrap_or(config.current_version),
            feed_url: non_empty_env("SIGO_TEST_UPDATE_FEED_URL").unwrap_or(config.feed_url),
            public_key: non_empty_env("SIGO_TEST_UPDATE_PUBLIC_KEY").or(config.public_key),
            data_dir: non_empty_env("SIGO_TEST_UPDATE_DATA_DIR")
                .map_or(config.data_dir, PathBuf::from),
            allow_loopback_http: true,
            ..config
        };
        config
    }

    fn can_check(&self) -> bool {
        !self.disabled
            && self
                .public_key
                .as_deref()
                .is_some_and(|key| !key.trim().is_empty())
    }
}

/// What the updater asks of the shell. Calls keep the order of the snapshots that caused them.
pub trait UpdatePort: Send + Sync + 'static {
    fn publish(&self, snapshot: &UpdaterSnapshot);
    fn open_page(&self, url: &str) -> Result<(), UpdaterError>;
    fn request_app_quit(&self);
}

/// The owning application tracks each updater task through shutdown.
pub trait UpdateTasks {
    fn spawn_tracked(&self, task: impl Future<Output = ()> + Send + 'static);
    fn shutdown_token(&self) -> CancellationToken;
}

/// Sends commands to the task that owns the updater. Readers use the last published value.
#[derive(Clone)]
pub struct UpdaterStore {
    commands: mpsc::Sender<Command>,
    snapshots: watch::Receiver<UpdaterSnapshot>,
    last_check: watch::Receiver<Option<SystemTime>>,
    restored_handoff: Option<UpdateHandoffReceipt>,
    can_check: bool,
    #[cfg(feature = "automation")]
    installer: Arc<dyn AppInstaller>,
}

impl UpdaterStore {
    /// Loads the preferences, consumes the one-time receipt of the update that led to this launch,
    /// and starts the owner.
    pub fn new(
        config: UpdaterConfig,
        port: impl UpdatePort,
        installer: Arc<dyn AppInstaller>,
        tasks: &impl UpdateTasks,
    ) -> Self {
        let restored_handoff = consume_matching_handoff(&config.data_dir, &config.current_version);
        let machine = Machine::new(
            config.current_version.clone(),
            config.disabled,
            load_preferences(&config.data_dir),
            restored_handoff.as_ref(),
        );
        let snapshot = machine.snapshot();
        port.publish(&snapshot);
        let can_check = config.can_check();
        let (commands, incoming) = mpsc::channel(actor::CAPACITY);
        let (snapshot_tx, snapshots) = watch::channel(snapshot);
        let (last_check_tx, last_check) = watch::channel(None);
        #[cfg(feature = "automation")]
        let recorded = Arc::clone(&installer);
        let actor = Actor::new(
            config,
            machine,
            Box::new(port),
            installer,
            snapshot_tx,
            last_check_tx,
        );
        tasks.spawn_tracked(actor.run(incoming, tasks.shutdown_token()));
        Self {
            commands,
            snapshots,
            last_check,
            restored_handoff,
            can_check,
            #[cfg(feature = "automation")]
            installer: recorded,
        }
    }

    /// A store that never checks nor installs, for tests of other modules.
    #[cfg(any(test, feature = "test-support"))]
    pub fn disabled(port: impl UpdatePort, tasks: &impl UpdateTasks) -> Self {
        let data_dir = std::env::temp_dir().join("sigo-updater-disabled");
        let installer = Arc::new(RecordedInstaller::new(&data_dir));
        Self::new(
            UpdaterConfig {
                current_version: String::from("0.1.0"),
                feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
                public_key: None,
                data_dir,
                disabled: true,
                allow_loopback_http: false,
            },
            port,
            installer,
            tasks,
        )
    }

    /// Backpressure suspends the sender. Dropping the reply never cancels an accepted command.
    async fn request(&self, request: Request) -> Result<(), UpdaterError> {
        let (reply, result) = oneshot::channel();
        self.commands
            .send(Command { request, reply })
            .await
            .map_err(|_| UpdaterError::Stopped)?;
        result.await.map_err(|_| UpdaterError::Stopped)?
    }

    /// Returns the latest updater view-model snapshot.
    pub fn snapshot(&self) -> UpdaterSnapshot {
        self.snapshots.borrow().clone()
    }

    /// Subscribes to changes of what the updater shows.
    pub fn subscribe_snapshots(&self) -> watch::Receiver<UpdaterSnapshot> {
        self.snapshots.clone()
    }

    /// What the update restart that led to this launch asked to bring back.
    pub fn restored_handoff(&self) -> Option<UpdateHandoffReceipt> {
        self.restored_handoff.clone()
    }

    /// Updates the window placement, route and tab that an update restart brings back.
    pub async fn record_window_context(
        &self,
        route: String,
        active_tab: String,
        bounds: Option<WindowBounds>,
    ) -> Result<(), UpdaterError> {
        self.request(Request::Window(WindowContext {
            route,
            active_tab,
            bounds,
        }))
        .await
    }

    /// Checks because the user asked to. Returns once the check has started.
    pub async fn check_now(&self) -> Result<(), UpdaterError> {
        self.request(Request::Check(Asked::Check, None)).await
    }

    /// Gets the newest version because the user asked for it: downloads it, or opens its page when
    /// Sigo cannot replace itself. Returns once the work has started.
    pub async fn update_now(&self) -> Result<(), UpdaterError> {
        self.request(Request::Check(Asked::Update, None)).await
    }

    /// Checks as the schedule does. A version that may download by itself does so right away, and
    /// a failure shows nowhere. False when the check or the download failed.
    pub async fn check_quietly(&self) -> bool {
        let (done, worked) = oneshot::channel();
        if self
            .request(Request::Check(Asked::Nobody, Some(done)))
            .await
            .is_err()
        {
            return false;
        }
        worked
            .await
            .unwrap_or_else(|_| matches!(self.snapshot().state, UpdateState::Ready { .. }))
    }

    /// Installs the ready update and restarts Sigo, once every change is synced.
    pub async fn install_and_restart(&self, silent: bool) -> Result<(), UpdaterError> {
        let relaunch = if silent {
            Relaunch::Behind
        } else {
            Relaunch::Front
        };
        self.request(Request::Install {
            silent,
            relaunch,
            unsynced: WhileUnsynced::Wait,
        })
        .await
    }

    /// Installs the ready update and restarts Sigo, whatever is not synced yet.
    pub async fn install_anyway(&self) -> Result<(), UpdaterError> {
        self.request(Request::Install {
            silent: false,
            relaunch: Relaunch::Front,
            unsynced: WhileUnsynced::Install,
        })
        .await
    }

    /// Does what is next on the way to the newest version, because the user needs it: gets it, or
    /// installs it once it is ready.
    pub async fn take_next_step(&self) -> Result<(), UpdaterError> {
        if matches!(self.snapshot().state, UpdateState::Ready { .. }) {
            self.install_and_restart(false).await
        } else {
            self.update_now().await
        }
    }

    /// Takes the number of changes that the Service does not have yet. An update waits for them.
    pub async fn report_unsynced(&self, changes: UnsyncedChanges) -> Result<(), UpdaterError> {
        self.request(Request::Unsynced(changes)).await
    }

    /// Applies a ready update while the user quits, without starting Sigo again. A failure only
    /// leaves the update for later: it never keeps the user from quitting.
    pub async fn apply_on_quit(&self) {
        let install = Request::Install {
            silent: true,
            relaunch: Relaunch::Never,
            unsynced: WhileUnsynced::Skip,
        };
        match self.request(install).await {
            Ok(()) | Err(UpdaterError::NotReady) => {}
            Err(error) => tracing::warn!(%error, "could not apply the desktop update on quit"),
        }
    }

    /// Runs the updates that other devices ask for through `environments`, the scheduled checks and
    /// the installs nobody has to ask for. Nothing is scheduled when updates are disabled or this
    /// build has no key to verify them with.
    pub fn start_background(
        &self,
        tasks: &impl UpdateTasks,
        power: PowerEventStream,
        attendance: Attendance,
        environments: watch::Receiver<Option<EnvironmentClient>>,
    ) {
        let attendance = Arc::new(attendance);
        let seen = Arc::clone(&attendance);
        remote_update::follow_requests(tasks, environments, self.clone(), move || {
            (seen.open_windows)() > 0
        });
        if !self.can_check {
            return;
        }
        let shutdown = tasks.shutdown_token();
        let store = self.clone();
        tasks.spawn_tracked(async move {
            let work = schedule::run(&store, &attendance, power, startup_check_delay());
            let _ = shutdown.run_until_cancelled(work).await;
        });
    }

    /// Remembers that the user was told about the version in the current state.
    pub async fn mark_announced(&self) -> Result<(), UpdaterError> {
        self.request(Request::MarkAnnounced).await
    }

    /// Remembers that the user was told that Sigo is updated.
    pub async fn clear_just_updated(&self) -> Result<(), UpdaterError> {
        self.request(Request::ClearJustUpdated).await
    }

    /// Updates the `autoCheck` preference and persists it (`0600`).
    pub async fn set_auto_check_preference(&self, enabled: bool) -> Result<(), UpdaterError> {
        self.request(Request::AutoCheck(enabled)).await
    }

    /// Opens the notes of the newer version, or of this one right after its update.
    pub async fn open_release_notes(&self) -> Result<(), UpdaterError> {
        self.request(Request::OpenNotes).await
    }

    /// Opens the page where the user gets the newer version by hand.
    pub async fn open_download_page(&self) -> Result<(), UpdaterError> {
        self.request(Request::OpenDownloadPage).await
    }

    /// Makes the next prepared update fail to install, or work again.
    #[cfg(feature = "automation")]
    pub fn set_test_install_fails(&self, fails: bool) {
        self.installer.set_test_failure(fails);
    }
}

impl UpdateWork for UpdaterStore {
    fn now(&self) -> SystemTime {
        SystemTime::now()
    }

    fn last_check(&self) -> Option<SystemTime> {
        *self.last_check.borrow()
    }

    async fn check(&self) -> bool {
        self.check_quietly().await
    }

    async fn ready(&self) {
        let mut snapshots = self.subscribe_snapshots();
        // Without automatic updates, a ready update waits for the user or for a quit.
        let ready = |snapshot: &UpdaterSnapshot| {
            let is_held = snapshot.unsynced_changes > 0 && !snapshot.sync_stopped;
            snapshot.auto_check && !is_held && matches!(snapshot.state, UpdateState::Ready { .. })
        };
        if snapshots.wait_for(ready).await.is_err() {
            std::future::pending::<()>().await;
        }
    }

    async fn install(&self, reason: Unattended) {
        let install = Request::Install {
            silent: true,
            relaunch: match reason {
                Unattended::NoWindow => Relaunch::Hidden,
                Unattended::IdleWindow => Relaunch::Behind,
            },
            unsynced: WhileUnsynced::Skip,
        };
        if let Err(error) = self.request(install).await {
            tracing::warn!(%error, "could not install the desktop update in the background");
        }
    }
}

/// The startup delay, which automation builds may shorten.
fn startup_check_delay() -> Duration {
    #[cfg(feature = "automation")]
    if let Some(ms) =
        non_empty_env("SIGO_TEST_UPDATE_STARTUP_DELAY_MS").and_then(|raw| raw.parse().ok())
    {
        return Duration::from_millis(ms);
    }
    STARTUP_CHECK_DELAY
}

fn is_truthy_env(name: &str) -> bool {
    std::env::var(name).is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

#[cfg(feature = "automation")]
fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}
