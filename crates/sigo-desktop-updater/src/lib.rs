//! In-app NSH Desktop updater and Sigo-owned signed minimum-version gate (ADR-0087 section 7).
//!
//! Fetches `latest.json` + `latest.json.sig` and sibling `minimum-version.json` anonymously over
//! HTTPS, verifies Ed25519 signatures exclusively via `sigo-release`, forbids `.nshpkg` OTA
//! packages, persists `0600` user preferences and restart handoff receipts in the app data
//! directory (never `SIGO_STATE_DIR`), and exposes a read-only acyclic `UpdaterSnapshot` signal
//! plus typed intents to NSH TSX.

mod checks;
mod feed;
use feed::{
    build_anonymous_http_client, fetch_minimum_version, fetch_signed_nsh_manifest, parse_feed_url,
    resolve_relative_url,
};
mod snapshot;
mod updater_schedule;
pub use snapshot::{UpdateHandoffReceipt, UpdaterSnapshot, UpdaterStateKind, WindowBounds};
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, SystemTime};
pub use updater_schedule::Attendance;

use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use sigo_release::{
    DesktopMinimumVersion, DesktopVerifyOptions, NSH_DESKTOP_APP_ID, NshManifest, SemVer,
    SignedManifestEnvelope, verify_minimum_version, verify_nsh_manifest,
};
use sigo_types::hex_lower;
use thiserror::Error;
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;
use url::Url;

use sigo_environment_client::PowerEventStream;
mod install;
use crate::updater_schedule::{STARTUP_CHECK_DELAY, Unattended, UpdateWork};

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

const MANIFEST_TIMEOUT: Duration = Duration::from_secs(15);
const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_POLICY_BYTES: usize = 32 * 1024;
const MAX_MANIFEST_BYTES: usize = 64 * 1024;
const MAX_SIGNATURE_BYTES: usize = 512;
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;

const REDACTED_CHECK_ERROR: &str = "Could not check for updates. Please try again.";
const REDACTED_DOWNLOAD_ERROR: &str = "Could not download the update. Please try again.";
const REDACTED_INSTALL_ERROR: &str = "Could not install the update. Please try again.";

/// Typed errors returned by `sigo-native` updater operations.
#[derive(Debug, Error)]
pub enum UpdaterError {
    /// Invalid user-supplied update setting.
    #[error("Invalid update setting.")]
    InvalidSetting,

    /// Invalid semantic version supplied to a dismissal or state transition.
    #[error("Invalid update version.")]
    InvalidVersion,

    /// No update is currently available or ready for the requested action.
    #[error("No update is available for this action.")]
    NotReady,

    /// External URL failed validation.
    #[error("Update URL must use https or http scheme.")]
    InvalidUrl,

    /// Update check or download failed (redacted for UI presentation).
    #[error("{0}")]
    OperationFailed(String),

    /// Internal lock poisoned.
    #[error("updater state lock poisoned")]
    StatePoisoned,
}

impl UpdaterStateKind {
    /// Canonical camelCase state string exposed to NSH TSX and automation snapshots.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::UpToDate => "upToDate",
            Self::Checking => "checking",
            Self::Available => "available",
            Self::Downloading => "downloading",
            Self::ReadyToRestart => "readyToRestart",
            Self::UpdateComplete => "updateComplete",
            Self::MinimumVersionRequired => "minimumVersionRequired",
            Self::Paused => "paused",
            Self::Error => "error",
        }
    }
}

impl UpdaterSnapshot {
    /// The state behind its name. A name no state has is not something this app wrote.
    pub const fn kind(&self) -> UpdaterStateKind {
        self.state
    }
}

impl Default for UpdaterSnapshot {
    fn default() -> Self {
        Self {
            state: UpdaterStateKind::UpToDate,
            current_version: APP_VERSION.to_owned(),
            available_version: String::new(),
            minimum_version: String::new(),
            release_notes: String::new(),
            release_notes_url: String::new(),
            download_url: String::new(),
            progress_percent: 0,
            error_message: String::new(),
            auto_check: true,
            dismissed_version: String::new(),
            toast_visible: false,
            banner_required: false,
            restarting: false,
            suppress_connection_notices: false,
            menu_label: String::from("Check for Updates..."),
            menu_enabled: true,
            disabled: is_truthy_env(DISABLE_AUTO_UPDATE_ENV),
            revision: 0,
        }
    }
}

/// Persisted `0600` updater user preferences stored in the app data directory (never `SIGO_STATE_DIR`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePreferences {
    /// Whether verified updates download automatically in the background.
    pub auto_check: bool,
    /// Optional version whose toast prompt the user dismissed with "Later".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dismissed_version: Option<String>,
}

impl Default for UpdatePreferences {
    fn default() -> Self {
        Self {
            auto_check: true,
            dismissed_version: None,
        }
    }
}

/// Typed intents dispatched from NSH TSX or the test-only automation seam.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum UpdaterIntent {
    /// Check the update feed and minimum-version policy.
    CheckForUpdates {
        /// `true` for user-triggered checks (surfaces redacted errors); `false` for silent background checks.
        manual: bool,
    },
    /// Download and verify the currently available complete-app archive.
    DownloadUpdate,
    /// Stage handoff receipt, suppress connection notices, and install & restart.
    InstallAndRestart,
    /// Dismiss the current update toast (persisted across restart; reappears for newer versions).
    DismissUpdatePrompt,
    /// Toggle automatic update check/download preference (persisted with `0600`).
    SetAutoCheckPreference { enabled: bool },
    /// Open the validated release notes URL in the system browser.
    OpenReleaseNotes,
    /// Open the validated manual download URL in the system browser.
    OpenDownloadUrl,
    /// Dismiss the one-time "Updated to `<version>`" completion notification.
    ClearUpdateComplete,
}

/// Test-only install behavior override compiled strictly under `--features automation`.
#[cfg(feature = "automation")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TestInstallBehavior {
    /// Succeed cleanly, persist handoff receipt, and request graceful app quit (simulating relaunch).
    #[default]
    SucceedAndQuit,
    /// Fail installation to exercise window restoration and redacted error recovery (DP-128).
    Fail,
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
        let disabled = is_truthy_env(DISABLE_AUTO_UPDATE_ENV);
        let default_version = APP_VERSION.to_owned();
        let default_data_dir = default_app_data_dir();

        #[cfg(feature = "automation")]
        {
            let current_version = non_empty_env("SIGO_TEST_APP_VERSION").unwrap_or(default_version);
            let feed_url = non_empty_env("SIGO_TEST_UPDATE_FEED_URL")
                .unwrap_or_else(|| OFFICIAL_UPDATE_FEED_URL.to_owned());
            let public_key = non_empty_env("SIGO_TEST_UPDATE_PUBLIC_KEY")
                .or_else(|| OFFICIAL_UPDATE_PUBLIC_KEY.map(ToOwned::to_owned));
            let data_dir =
                non_empty_env("SIGO_TEST_UPDATE_DATA_DIR").map_or(default_data_dir, PathBuf::from);
            Self {
                current_version,
                feed_url,
                public_key,
                data_dir,
                disabled,
                allow_loopback_http: true,
            }
        }

        #[cfg(not(feature = "automation"))]
        {
            Self {
                current_version: default_version,
                feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
                public_key: OFFICIAL_UPDATE_PUBLIC_KEY.map(ToOwned::to_owned),
                data_dir: default_data_dir,
                disabled,
                allow_loopback_http: false,
            }
        }
    }
}

#[derive(Debug, Clone)]
struct CandidateRelease {
    version: String,
    release_notes_url: String,
    download_url: String,
    archive_url: Option<String>,
    archive_sha256: Option<String>,
    archive_size: Option<u64>,
    staged_archive_path: Option<PathBuf>,
    /// An install failed, so only the user may start another one.
    install_failed: bool,
}

/// How Sigo comes back after an install.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Relaunch {
    /// In front, because the user asked for it.
    Front,
    /// With its window, but behind the app in use.
    Behind,
    /// In the menu bar only. Not coming back would stop the Host daemon that Desktop runs, and
    /// with it the phone's connection to this computer.
    Hidden,
    /// Not at all: the user quit.
    Never,
}

#[derive(Debug)]
struct InnerUpdater {
    config: UpdaterConfig,
    preferences: UpdatePreferences,
    snapshot: UpdaterSnapshot,
    candidate: Option<CandidateRelease>,
    /// When the feed last answered, by the wall clock.
    last_check: Option<SystemTime>,
    /// Set from the start of an install until it fails.
    pending_handoff: Option<UpdateHandoffReceipt>,
    restored_handoff: Option<UpdateHandoffReceipt>,
    window_placement: Option<WindowBounds>,
    active_route: String,
    active_tab: String,
    #[cfg(feature = "automation")]
    test_install_behavior: TestInstallBehavior,
    #[cfg(feature = "automation")]
    install_attempts: u32,
}

/// Shell effects are ordered with the snapshot that caused them.
pub trait UpdatePort: Send + Sync + 'static {
    fn publish(&self, snapshot: &UpdaterSnapshot);
    fn open_page(&self, url: &str) -> Result<(), UpdaterError>;
    fn request_app_quit(&self);
}

/// The owning application tracks each updater task through shutdown.
pub trait UpdateTasks {
    fn spawn_tracked(&self, task: impl Future<Output = ()> + Send + 'static);
    fn shutdown_token(&self) -> tokio_util::sync::CancellationToken;
}

/// Thread-safe updater controller shared between NSH signals, intents, and the automation seam.
#[derive(Clone)]
pub struct UpdaterStore {
    state: Arc<UpdaterState>,
    worker: sigo_platform::worker::OwnedWorker,
    operation: Arc<tokio::sync::Mutex<()>>,
}

struct UpdaterState {
    inner: RwLock<InnerUpdater>,
    snapshot_tx: watch::Sender<UpdaterSnapshot>,
    port: Box<dyn UpdatePort>,
}

impl UpdaterStore {
    /// Initializes the updater store, loads `0600` preferences, and consumes any one-time
    /// `update-handoff.json` receipt matching `current_version`.
    pub fn new(config: UpdaterConfig, port: impl UpdatePort) -> Self {
        let preferences = load_preferences(&config.data_dir);
        let restored_handoff = consume_matching_handoff(&config.data_dir, &config.current_version);

        let (initial_state, release_notes_url) = match &restored_handoff {
            Some(receipt) => (
                UpdaterStateKind::UpdateComplete,
                receipt.release_notes_url.clone(),
            ),
            None => (UpdaterStateKind::UpToDate, String::new()),
        };

        let mut snapshot = UpdaterSnapshot {
            state: initial_state,
            current_version: config.current_version.clone(),
            available_version: if initial_state == UpdaterStateKind::UpdateComplete {
                config.current_version.clone()
            } else {
                String::new()
            },
            release_notes_url,
            auto_check: preferences.auto_check,
            dismissed_version: preferences.dismissed_version.clone().unwrap_or_default(),
            disabled: config.disabled,
            ..UpdaterSnapshot::default()
        };
        recompute_derived_fields(&mut snapshot);

        let (snapshot_tx, _) = watch::channel(snapshot.clone());
        let store = Self {
            operation: Arc::new(tokio::sync::Mutex::new(())),
            // The handoff, bundle swap and rollback must finish on one thread even if
            // the caller goes away. Only the state, never the worker, goes into each job.
            worker: sigo_platform::worker::OwnedWorker::new("sigo-desktop-updater", 4),
            state: Arc::new(UpdaterState {
                inner: RwLock::new(InnerUpdater {
                    config,
                    preferences,
                    snapshot: snapshot.clone(),
                    candidate: None,
                    last_check: None,
                    pending_handoff: None,
                    restored_handoff,
                    window_placement: None,
                    active_route: String::from("/computers/local"),
                    active_tab: String::from("main"),
                    #[cfg(feature = "automation")]
                    test_install_behavior: TestInstallBehavior::SucceedAndQuit,
                    #[cfg(feature = "automation")]
                    install_attempts: 0,
                }),
                snapshot_tx,
                port: Box::new(port),
            }),
        };
        store.state.port.publish(&snapshot);
        store
    }

    /// A store that never checks nor installs, for tests of other modules.
    #[cfg(any(test, feature = "test-support"))]
    pub fn disabled(port: impl UpdatePort) -> Self {
        Self::new(
            UpdaterConfig {
                current_version: String::from("0.1.0"),
                feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
                public_key: None,
                data_dir: std::env::temp_dir().join("sigo-updater-disabled"),
                disabled: true,
                allow_loopback_http: false,
            },
            port,
        )
    }

    /// Returns the latest updater view-model snapshot.
    pub fn snapshot(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        let guard = self.state.read()?;
        Ok(guard.snapshot.clone())
    }

    /// Subscribes to future updater snapshot broadcasts.
    pub fn subscribe_snapshots(&self) -> watch::Receiver<UpdaterSnapshot> {
        self.state.snapshot_tx.subscribe()
    }

    /// Returns any restored handoff receipt from a just-completed update restart.
    pub fn restored_handoff(&self) -> Result<Option<UpdateHandoffReceipt>, UpdaterError> {
        let guard = self.state.read()?;
        Ok(guard.restored_handoff.clone())
    }

    /// Updates the current window placement / route / tab that will be saved in `update-handoff.json`.
    pub fn record_window_context(
        &self,
        route: String,
        active_tab: String,
        window_bounds: Option<WindowBounds>,
    ) -> Result<(), UpdaterError> {
        let mut guard = self.state.write()?;
        guard.active_route = route;
        guard.active_tab = active_tab;
        guard.window_placement = window_bounds;
        Ok(())
    }

    /// Installs the staged verified update and restarts Sigo.
    pub async fn install_and_restart(&self, silent: bool) -> Result<UpdaterSnapshot, UpdaterError> {
        let Ok(operation) = Arc::clone(&self.operation).try_lock_owned() else {
            return self.snapshot();
        };
        let relaunch = if silent {
            Relaunch::Behind
        } else {
            Relaunch::Front
        };
        self.install(operation, silent, relaunch, || true).await
    }

    /// Applies a ready update while the user quits, without starting Sigo again. A failure only
    /// leaves the update for later: it never keeps the user from quitting.
    pub async fn apply_on_quit(&self) {
        if !self.can_install_unasked() {
            return;
        }
        // While an update is ready, only an install holds the lock. Exiting in the middle of one
        // could leave a broken app, so wait for it.
        let operation = Arc::clone(&self.operation).lock_owned().await;
        if !self.can_install_unasked() {
            return;
        }
        if let Err(error) = self
            .install(operation, true, Relaunch::Never, || true)
            .await
        {
            tracing::warn!(%error, "could not apply the desktop update while quitting");
        }
    }

    /// Whether a verified update waits, no install of it runs or is done, and none failed.
    fn can_install_unasked(&self) -> bool {
        self.state.inner.read().is_ok_and(|inner| {
            inner.snapshot.kind() == UpdaterStateKind::ReadyToRestart
                && inner.pending_handoff.is_none()
                && inner
                    .candidate
                    .as_ref()
                    .is_some_and(|candidate| !candidate.install_failed)
        })
    }
}

impl UpdaterStore {
    /// Starts the scheduled checks and the installs nobody has to ask for. Does nothing when
    /// updates are disabled or this build has no key to verify them with.
    pub fn start_background(
        &self,
        runtime: &impl UpdateTasks,
        power: PowerEventStream,
        attendance: Attendance,
    ) {
        let Some(task) = self.background_task(power, attendance, startup_check_delay()) else {
            return;
        };
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let _ = shutdown.run_until_cancelled(task).await;
        });
    }

    fn background_task(
        &self,
        power: PowerEventStream,
        attendance: Attendance,
        startup_delay: Duration,
    ) -> Option<impl Future<Output = ()> + Send + use<>> {
        let can_check = self.state.inner.read().is_ok_and(|inner| {
            !inner.config.disabled
                && inner
                    .config
                    .public_key
                    .as_deref()
                    .is_some_and(|key| !key.trim().is_empty())
        });
        can_check.then(|| {
            let work = BackgroundUpdates {
                store: self.clone(),
                attendance: Arc::new(attendance),
            };
            async move {
                let attendance = Arc::clone(&work.attendance);
                updater_schedule::run(&work, &attendance, power, startup_delay).await;
            }
        })
    }

    /// Dismisses the current optional update toast and persists the dismissed version with `0600`.
    pub async fn dismiss_update_prompt(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        let version = {
            let guard = self.state.read()?;
            if guard.snapshot.banner_required {
                // Minimum-version required banners are strictly non-dismissible (DP-122).
                return Ok(guard.snapshot.clone());
            }
            guard.snapshot.available_version.clone()
        };
        if version.is_empty() {
            return self.snapshot();
        }
        self.dismiss_version(&version).await
    }

    /// Persists dismissal of a specific validated semver string (`DP-121`, `DP-126`).
    pub async fn dismiss_version(&self, version: &str) -> Result<UpdaterSnapshot, UpdaterError> {
        let state = Arc::clone(&self.state);
        let version = version.to_owned();
        self.worker
            .run(move || state.dismiss_version(&version))
            .await
            .map_err(|_| UpdaterError::StatePoisoned)?
    }

    pub async fn set_auto_check_preference(
        &self,
        enabled: bool,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let state = Arc::clone(&self.state);
        self.worker
            .run(move || state.set_auto_check_preference(enabled))
            .await
            .map_err(|_| UpdaterError::StatePoisoned)?
    }
}

impl UpdaterState {
    fn dismiss_version(&self, version: &str) -> Result<UpdaterSnapshot, UpdaterError> {
        SemVer::parse(version).map_err(|_| UpdaterError::InvalidVersion)?;
        let (data_dir, prefs) = {
            let mut guard = self.write()?;
            if guard.snapshot.banner_required {
                return Ok(guard.snapshot.clone());
            }
            guard.preferences.dismissed_version = Some(version.to_owned());
            (guard.config.data_dir.clone(), guard.preferences.clone())
        };
        write_preferences(&data_dir, &prefs)
            .map_err(|_| UpdaterError::OperationFailed(REDACTED_CHECK_ERROR.to_owned()))?;
        self.mutate(|inner| {
            version.clone_into(&mut inner.snapshot.dismissed_version);
            if inner.snapshot.available_version == version {
                inner.snapshot.toast_visible = false;
            }
        })
    }

    /// Updates `autoCheck` preference and persists it to `<data_dir>/update-preferences.json` (`0600`).
    fn set_auto_check_preference(&self, enabled: bool) -> Result<UpdaterSnapshot, UpdaterError> {
        let (data_dir, prefs) = {
            let mut guard = self.write()?;
            guard.preferences.auto_check = enabled;
            (guard.config.data_dir.clone(), guard.preferences.clone())
        };
        write_preferences(&data_dir, &prefs)
            .map_err(|_| UpdaterError::OperationFailed(REDACTED_CHECK_ERROR.to_owned()))?;
        self.mutate(|inner| {
            inner.snapshot.auto_check = enabled;
        })
    }
}

impl UpdaterStore {
    /// Clears the one-time "Updated to `<version>`" completion banner.
    pub fn clear_update_complete(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        self.state.mutate(|inner| {
            if inner.snapshot.kind() == UpdaterStateKind::UpdateComplete {
                inner.snapshot.state = UpdaterStateKind::UpToDate;
                inner.snapshot.available_version.clear();
                inner.snapshot.release_notes_url.clear();
            }
        })
    }

    /// Opens the validated release notes URL via the shell external URL handler.
    pub fn open_release_notes(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        let url = {
            let guard = self.state.read()?;
            guard.snapshot.release_notes_url.clone()
        };
        self.open_url_internal(&url)
    }

    /// Opens the validated manual download URL via the shell external URL handler.
    pub fn open_download_url(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        let url = {
            let guard = self.state.read()?;
            if guard.snapshot.download_url.is_empty() {
                guard.snapshot.release_notes_url.clone()
            } else {
                guard.snapshot.download_url.clone()
            }
        };
        self.open_url_internal(&url)
    }

    /// Configures test-only install behavior under `--features automation`.
    #[cfg(feature = "automation")]
    pub fn set_test_install_behavior(
        &self,
        behavior: TestInstallBehavior,
    ) -> Result<(), UpdaterError> {
        let mut guard = self.state.write()?;
        guard.test_install_behavior = behavior;
        Ok(())
    }

    /// Returns the count of install attempts made in this session (automation seam only).
    #[cfg(feature = "automation")]
    pub fn test_install_attempts(&self) -> Result<u32, UpdaterError> {
        let guard = self.state.read()?;
        Ok(guard.install_attempts)
    }

    fn open_url_internal(&self, url: &str) -> Result<UpdaterSnapshot, UpdaterError> {
        if url.trim().is_empty() {
            return Err(UpdaterError::InvalidUrl);
        }
        if !url.trim().starts_with("https://") && !url.trim().starts_with("http://") {
            return Err(UpdaterError::InvalidUrl);
        }
        self.state.port.open_page(url)?;
        self.snapshot()
    }

    fn apply_minimum_version_required(
        &self,
        policy: DesktopMinimumVersion,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let release_notes_url = policy
            .release_notes_url
            .unwrap_or_else(|| policy.download_url.clone());
        self.state.mutate(|inner| {
            inner.candidate = None;
            inner.snapshot.state = UpdaterStateKind::MinimumVersionRequired;
            inner.snapshot.minimum_version = policy.minimum_version;
            inner.snapshot.available_version.clear();
            inner.snapshot.release_notes = policy.reason.unwrap_or_default();
            inner.snapshot.release_notes_url = release_notes_url;
            inner.snapshot.download_url = policy.download_url;
            inner.snapshot.progress_percent = 0;
            inner.snapshot.error_message.clear();
            inner.snapshot.banner_required = true;
            // Suppress optional toast when required banner is visible (DP-122).
            inner.snapshot.toast_visible = false;
        })
    }

    fn finish_check_error(&self, manual: bool) -> UpdaterSnapshot {
        self.state
            .mutate(|inner| {
                if manual {
                    inner.snapshot.state = UpdaterStateKind::Error;
                    REDACTED_CHECK_ERROR.clone_into(&mut inner.snapshot.error_message);
                } else {
                    // Background failures remain silent (DP-126).
                    if inner.snapshot.kind() == UpdaterStateKind::Checking {
                        inner.snapshot.state = UpdaterStateKind::UpToDate;
                    }
                    inner.snapshot.error_message.clear();
                }
            })
            .unwrap_or_else(|_| self.snapshot_or_fallback())
    }

    fn finish_download_error(&self) -> UpdaterSnapshot {
        self.state
            .mutate(|inner| {
                inner.snapshot.state = UpdaterStateKind::Error;
                inner.snapshot.progress_percent = 0;
                REDACTED_DOWNLOAD_ERROR.clone_into(&mut inner.snapshot.error_message);
            })
            .unwrap_or_else(|_| self.snapshot_or_fallback())
    }
}

impl UpdaterState {
    fn read(&self) -> Result<std::sync::RwLockReadGuard<'_, InnerUpdater>, UpdaterError> {
        self.inner.read().map_err(|_| UpdaterError::StatePoisoned)
    }

    fn write(&self) -> Result<std::sync::RwLockWriteGuard<'_, InnerUpdater>, UpdaterError> {
        self.inner.write().map_err(|_| UpdaterError::StatePoisoned)
    }

    fn mutate(&self, f: impl FnOnce(&mut InnerUpdater)) -> Result<UpdaterSnapshot, UpdaterError> {
        let mut guard = self.write()?;
        f(&mut guard);
        recompute_derived_fields(&mut guard.snapshot);
        guard.snapshot.revision = guard.snapshot.revision.saturating_add(1);
        let updated = guard.snapshot.clone();
        // Synchronize the tray before publishing the snapshot while still holding the write
        // lock, so observers that wake on the snapshot watch always see matching tray labels
        // and concurrent mutations cannot apply tray updates out of order.
        self.port.publish(&updated);
        let _ = self.snapshot_tx.send(updated.clone());
        Ok(updated)
    }
}

impl UpdaterStore {
    fn snapshot_or_fallback(&self) -> UpdaterSnapshot {
        self.snapshot().unwrap_or(UpdaterSnapshot {
            state: UpdaterStateKind::Error,
            error_message: REDACTED_CHECK_ERROR.to_owned(),
            disabled: false,
            ..UpdaterSnapshot::default()
        })
    }
}

/// The store as the background schedule drives it.
struct BackgroundUpdates {
    store: UpdaterStore,
    attendance: Arc<Attendance>,
}

impl UpdateWork for BackgroundUpdates {
    fn now(&self) -> SystemTime {
        SystemTime::now()
    }

    fn last_check(&self) -> Option<SystemTime> {
        self.store.state.inner.read().ok()?.last_check
    }

    async fn check(&self) {
        let _ = self.store.run_check(false).await;
    }

    async fn ready(&self) {
        let mut snapshots = self.store.subscribe_snapshots();
        // Without automatic updates, a ready update waits for the user or for a quit.
        while !(self.store.can_install_unasked() && snapshots.borrow_and_update().auto_check) {
            if snapshots.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    }

    async fn install(&self, reason: Unattended) {
        let Ok(operation) = Arc::clone(&self.store.operation).try_lock_owned() else {
            return;
        };
        let attendance = Arc::clone(&self.attendance);
        let relaunch = match reason {
            Unattended::NoWindow => Relaunch::Hidden,
            Unattended::IdleWindow => Relaunch::Behind,
        };
        if let Err(error) = self
            .store
            .install(operation, true, relaunch, move || {
                attendance.unattended() == Some(reason)
            })
            .await
        {
            tracing::warn!(%error, "could not install the desktop update in the background");
        }
    }
}

fn install_error() -> UpdaterError {
    UpdaterError::OperationFailed(REDACTED_INSTALL_ERROR.to_owned())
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

fn recompute_derived_fields(snapshot: &mut UpdaterSnapshot) {
    if snapshot.disabled {
        snapshot.menu_label = String::from("Check for Updates...");
        snapshot.menu_enabled = false;
        snapshot.toast_visible = false;
        return;
    }
    match snapshot.kind() {
        UpdaterStateKind::Checking => {
            snapshot.menu_label = String::from("Checking for Updates...");
            snapshot.menu_enabled = false;
        }
        UpdaterStateKind::Available => {
            snapshot.menu_label = format!("Download Update (v{})...", snapshot.available_version);
            snapshot.menu_enabled = true;
        }
        UpdaterStateKind::Downloading => {
            snapshot.menu_label = format!("Downloading Update ({}%)...", snapshot.progress_percent);
            snapshot.menu_enabled = false;
        }
        UpdaterStateKind::ReadyToRestart => {
            snapshot.menu_label = format!("Restart to Update (v{})...", snapshot.available_version);
            snapshot.menu_enabled = true;
        }
        UpdaterStateKind::MinimumVersionRequired => {
            snapshot.menu_label = format!("Update Required (v{})...", snapshot.minimum_version);
            snapshot.menu_enabled = true;
            snapshot.banner_required = true;
            snapshot.toast_visible = false;
        }
        _ => {
            snapshot.menu_label = String::from("Check for Updates...");
            snapshot.menu_enabled = true;
        }
    }
}

fn default_app_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join(NSH_DESKTOP_APP_ID);
    }
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(xdg).join(NSH_DESKTOP_APP_ID);
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join(NSH_DESKTOP_APP_ID);
    }
    std::env::temp_dir().join(NSH_DESKTOP_APP_ID)
}

fn preferences_path(data_dir: &Path) -> PathBuf {
    data_dir.join("update-preferences.json")
}

fn handoff_path(data_dir: &Path) -> PathBuf {
    data_dir.join("update-handoff.json")
}

fn load_preferences(data_dir: &Path) -> UpdatePreferences {
    let Ok(text) = fs::read_to_string(preferences_path(data_dir)) else {
        return UpdatePreferences::default();
    };
    serde_json::from_str::<UpdatePreferences>(&text).unwrap_or_default()
}

fn write_preferences(data_dir: &Path, prefs: &UpdatePreferences) -> Result<(), std::io::Error> {
    let json = serde_json::to_string_pretty(prefs).map_err(std::io::Error::other)?;
    write_private_json_atomic(data_dir, &preferences_path(data_dir), &json)
}

fn write_handoff_receipt(
    data_dir: &Path,
    receipt: &UpdateHandoffReceipt,
) -> Result<(), std::io::Error> {
    let json = serde_json::to_string_pretty(receipt).map_err(std::io::Error::other)?;
    write_private_json_atomic(data_dir, &handoff_path(data_dir), &json)
}

fn consume_matching_handoff(
    data_dir: &Path,
    current_version: &str,
) -> Option<UpdateHandoffReceipt> {
    let path = handoff_path(data_dir);
    let text = fs::read_to_string(&path).ok()?;
    let receipt = serde_json::from_str::<UpdateHandoffReceipt>(&text).ok()?;
    if receipt.target_version == current_version {
        let _ = fs::remove_file(&path);
        return Some(receipt);
    }
    None
}

fn write_private_json_atomic(dir: &Path, dest: &Path, content: &str) -> Result<(), std::io::Error> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    sigo_platform::private_file::write_private_file(dest, format!("{content}\n").as_bytes())
}

#[cfg(not(feature = "automation"))]
fn apply_packaged_macos_update(
    archive_path: &Path,
    relaunch: Relaunch,
    still_wanted: &dyn Fn() -> bool,
) -> Result<bool, UpdaterError> {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;

        let exe = std::env::current_exe().map_err(|_| install_error())?;
        let app_bundle = exe
            .parent()
            .and_then(Path::parent)
            .and_then(Path::parent)
            .filter(|p| p.extension().is_some_and(|e| e == "app"))
            .ok_or_else(install_error)?;
        let parent = app_bundle.parent().ok_or_else(install_error)?;

        let stage_dir = parent.join(format!(".sigo-update-stage-{}", std::process::id()));
        let _ = fs::remove_dir_all(&stage_dir);
        fs::create_dir_all(&stage_dir).map_err(|_| install_error())?;

        let extract_ok = Command::new("/usr/bin/tar")
            .arg("-xzf")
            .arg(archive_path)
            .arg("-C")
            .arg(&stage_dir)
            .status()
            .is_ok_and(|s| s.success());
        let new_app = stage_dir.join("Sigo.app");
        if !extract_ok || !new_app.is_dir() {
            let _ = fs::remove_dir_all(&stage_dir);
            return Err(install_error());
        }

        // Verify the extracted bundle's full deep code signature before swapping Contents.
        let verified = Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(&new_app)
            .status()
            .is_ok_and(|s| s.success());
        if !verified {
            let _ = fs::remove_dir_all(&stage_dir);
            return Err(install_error());
        }

        if !still_wanted() {
            let _ = fs::remove_dir_all(&stage_dir);
            return Ok(false);
        }

        // Swap Contents in place so pinned macOS Dock tiles remain bound to the same .app inode.
        let current_contents = app_bundle.join("Contents");
        let backup_contents = stage_dir.join("Contents.old");
        let new_contents = new_app.join("Contents");
        if fs::rename(&current_contents, &backup_contents).is_err() {
            let _ = fs::remove_dir_all(&stage_dir);
            return Err(install_error());
        }
        if fs::rename(&new_contents, &current_contents).is_err() {
            let _ = fs::rename(&backup_contents, &current_contents);
            let _ = fs::remove_dir_all(&stage_dir);
            return Err(install_error());
        }
        let _ = fs::remove_dir_all(&stage_dir);
        let mut open = Command::new("/usr/bin/open");
        open.arg("-n");
        match relaunch {
            Relaunch::Never => return Ok(true),
            Relaunch::Front => open.arg(app_bundle),
            Relaunch::Behind => open.arg("-g").arg(app_bundle),
            Relaunch::Hidden => open.arg("-g").arg(app_bundle).args(["--args", "--hidden"]),
        };
        let _ = open.spawn();
        Ok(true)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (archive_path, relaunch, still_wanted);
        Err(install_error())
    }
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

#[cfg(test)]
mod tests;
