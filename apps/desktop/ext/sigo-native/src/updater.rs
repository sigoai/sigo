//! In-app NSH Desktop updater and Sigo-owned signed minimum-version gate (ADR-0087 section 7).
//!
//! Fetches `latest.json` + `latest.json.sig` and sibling `minimum-version.json` anonymously over
//! HTTPS, verifies Ed25519 signatures exclusively via `sigo-release`, forbids `.nshpkg` OTA
//! packages, persists `0600` user preferences and restart handoff receipts in the app data
//! directory (never `SIGO_STATE_DIR`), and exposes a read-only acyclic `UpdaterSnapshot` signal
//! plus typed intents to NSH TSX.

use std::fs;
use std::io::Write as _;
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, SystemTime};

use nsh_core::prelude::JsObject;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use sigo_environment_client::UpdateStage;
use sigo_release::{
    DesktopMinimumVersion, DesktopVerifyOptions, NSH_DESKTOP_APP_ID, NshManifest, SemVer,
    SignedManifestEnvelope, verify_minimum_version, verify_nsh_manifest,
};
use thiserror::Error;
use tokio::sync::watch;
use url::Url;

use crate::power::PowerEventStream;
use crate::runtime::ShellRuntime;
use crate::state::{ShellStore, TrayItemProjection, tray_action, validate_external_url};
use crate::updater_schedule::{self, Attendance, STARTUP_CHECK_DELAY, Unattended, UpdateWork};

/// Production official R2 feed URL for Apple Silicon NSH Desktop updates.
pub const OFFICIAL_UPDATE_FEED_URL: &str = "https://updates.sigo.sh/nsh/stable/latest.json";

/// Compile-time pinned Ed25519 verifying key for production builds (43-char base64url or
/// 44-char base64). Set via `SIGO_DESKTOP_UPDATE_PUBLIC_KEY` during CI release builds.
pub const OFFICIAL_UPDATE_PUBLIC_KEY: Option<&str> = option_env!("SIGO_DESKTOP_UPDATE_PUBLIC_KEY");

// The packaging script uses the same version for the macOS bundle and updater.
pub(crate) const APP_VERSION: &str = match option_env!("SIGO_DESKTOP_RELEASE_VERSION") {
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

/// Discriminated updater lifecycle state name serialized into `UpdaterSnapshot.state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdaterStateKind {
    UpToDate,
    Checking,
    Available,
    Downloading,
    ReadyToRestart,
    UpdateComplete,
    MinimumVersionRequired,
    Paused,
    Error,
}

impl UpdaterStateKind {
    const ALL: [Self; 9] = [
        Self::UpToDate,
        Self::Checking,
        Self::Available,
        Self::Downloading,
        Self::ReadyToRestart,
        Self::UpdateComplete,
        Self::MinimumVersionRequired,
        Self::Paused,
        Self::Error,
    ];

    fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == name)
    }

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
    fn kind(&self) -> UpdaterStateKind {
        UpdaterStateKind::parse(&self.state).unwrap_or(UpdaterStateKind::Error)
    }
}

/// Acyclic, read-only updater view-model snapshot exposed as an NSH reactive signal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct UpdaterSnapshot {
    /// Lifecycle state: `upToDate` | `checking` | `available` | `downloading` | `readyToRestart`
    /// | `updateComplete` | `minimumVersionRequired` | `paused` | `error`.
    pub state: String,
    /// Running Desktop semantic version.
    pub current_version: String,
    /// Available or ready candidate version, or empty when none.
    pub available_version: String,
    /// Enforced minimum version when blocked, or empty when none.
    pub minimum_version: String,
    /// Release notes summary text, or empty.
    pub release_notes: String,
    /// Validated release notes URL, or empty.
    pub release_notes_url: String,
    /// Validated download URL for manual/required updates, or empty.
    pub download_url: String,
    /// Download completion percentage (`0..=100`).
    pub progress_percent: u32,
    /// Redacted user-facing error message, or empty.
    pub error_message: String,
    /// Whether verified updates check and download automatically in the background.
    pub auto_check: bool,
    /// Most recently dismissed candidate version, or empty.
    pub dismissed_version: String,
    /// Whether the non-blocking update toast should be shown.
    pub toast_visible: bool,
    /// Whether the non-dismissible minimum-version required banner must be shown.
    pub banner_required: bool,
    /// Whether the app is actively restarting to apply an update.
    pub restarting: bool,
    /// Whether transient daemon/core connection notices should be suppressed during update exit.
    pub suppress_connection_notices: bool,
    /// Synchronized label for the Sigo application menu and menu-bar tray update action.
    pub menu_label: String,
    /// Whether the menu/tray update action is currently clickable.
    pub menu_enabled: bool,
    /// Whether automatic updates are disabled by `SIGO_DISABLE_AUTO_UPDATE=1`.
    pub disabled: bool,
    /// Monotonically increasing snapshot revision.
    pub revision: u64,
}

impl Default for UpdaterSnapshot {
    fn default() -> Self {
        Self {
            state: UpdaterStateKind::UpToDate.as_str().to_owned(),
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

/// Window bounds persisted across an update relaunch (DP-125).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// `0600` handoff receipt persisted right before update relaunch and consumed once on next startup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct UpdateHandoffReceipt {
    /// Target version being installed.
    pub target_version: String,
    /// Validated release notes URL for the completion toast.
    pub release_notes_url: String,
    /// Last active route before restart.
    pub route: String,
    /// Last active tab identifier before restart.
    pub active_tab: String,
    /// Optional saved window placement.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_bounds: Option<WindowBounds>,
    /// Whether this restart was triggered silently (idle or window-closed).
    pub silent: bool,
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

/// Thread-safe updater controller shared between NSH signals, intents, and the automation seam.
#[derive(Clone)]
pub struct UpdaterStore {
    inner: Arc<RwLock<InnerUpdater>>,
    operation: Arc<tokio::sync::Mutex<()>>,
    snapshot_tx: watch::Sender<UpdaterSnapshot>,
    shell_store: ShellStore,
}

impl UpdaterStore {
    /// Initializes the updater store, loads `0600` preferences, and consumes any one-time
    /// `update-handoff.json` receipt matching `current_version`.
    pub fn new(config: UpdaterConfig, shell_store: ShellStore) -> Self {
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
            state: initial_state.as_str().to_owned(),
            current_version: config.current_version.clone(),
            available_version: if initial_state == UpdaterStateKind::UpdateComplete {
                config.current_version.clone()
            } else {
                String::new()
            },
            minimum_version: String::new(),
            release_notes: String::new(),
            release_notes_url,
            download_url: String::new(),
            progress_percent: 0,
            error_message: String::new(),
            auto_check: preferences.auto_check,
            dismissed_version: preferences.dismissed_version.clone().unwrap_or_default(),
            toast_visible: false,
            banner_required: false,
            restarting: false,
            suppress_connection_notices: false,
            menu_label: String::from("Check for Updates..."),
            menu_enabled: !config.disabled,
            disabled: config.disabled,
            revision: 0,
        };
        recompute_derived_fields(&mut snapshot);

        let (snapshot_tx, _) = watch::channel(snapshot.clone());
        let store = Self {
            operation: Arc::new(tokio::sync::Mutex::new(())),
            inner: Arc::new(RwLock::new(InnerUpdater {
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
            })),
            snapshot_tx,
            shell_store,
        };
        store.sync_tray_items(&snapshot);
        store
    }

    /// A store that never checks nor installs, for tests of other modules.
    #[cfg(test)]
    pub(crate) fn disabled(shell_store: ShellStore) -> Self {
        Self::new(
            UpdaterConfig {
                current_version: String::from("0.1.0"),
                feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
                public_key: None,
                data_dir: std::env::temp_dir().join("sigo-updater-disabled"),
                disabled: true,
                allow_loopback_http: false,
            },
            shell_store,
        )
    }

    /// Returns the latest updater view-model snapshot.
    pub fn snapshot(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
        Ok(guard.snapshot.clone())
    }

    /// Subscribes to future updater snapshot broadcasts.
    pub fn subscribe_snapshots(&self) -> watch::Receiver<UpdaterSnapshot> {
        self.snapshot_tx.subscribe()
    }

    /// Returns any restored handoff receipt from a just-completed update restart.
    pub fn restored_handoff(&self) -> Result<Option<UpdateHandoffReceipt>, UpdaterError> {
        let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
        Ok(guard.restored_handoff.clone())
    }

    /// Updates the current window placement / route / tab that will be saved in `update-handoff.json`.
    pub fn record_window_context(
        &self,
        route: String,
        active_tab: String,
        window_bounds: Option<WindowBounds>,
    ) -> Result<(), UpdaterError> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| UpdaterError::StatePoisoned)?;
        guard.active_route = route;
        guard.active_tab = active_tab;
        guard.window_placement = window_bounds;
        Ok(())
    }

    /// Starts an asynchronous update check on the owned Tokio runtime.
    pub fn spawn_check(
        &self,
        runtime: &ShellRuntime,
        manual: bool,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let Ok(operation) = Arc::clone(&self.operation).try_lock_owned() else {
            return self.snapshot();
        };
        let current_snapshot = self.snapshot()?;
        if current_snapshot.disabled
            || current_snapshot.restarting
            || current_snapshot.kind() == UpdaterStateKind::ReadyToRestart
        {
            return Ok(current_snapshot);
        }
        let checking = self.begin_check(manual)?;
        let store = self.clone();
        runtime.spawn_tracked(async move {
            let _operation = operation;
            store.run_check_locked(manual, false).await;
        });
        Ok(checking)
    }

    /// Checks and explicitly downloads, regardless of the automatic preference.
    pub fn spawn_check_and_download(
        &self,
        runtime: &ShellRuntime,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let Ok(operation) = Arc::clone(&self.operation).try_lock_owned() else {
            return self.snapshot();
        };
        let current = self.snapshot()?;
        if current.disabled
            || current.restarting
            || current.kind() == UpdaterStateKind::ReadyToRestart
        {
            return Ok(current);
        }
        let checking = self.begin_check(true)?;
        let store = self.clone();
        runtime.spawn_tracked(async move {
            let _operation = operation;
            let checked = store.run_check_locked(true, true).await;
            if matches!(
                checked.state.as_str(),
                "available" | "minimumVersionRequired"
            ) {
                if store.open_download_url().is_err() {
                    let _ = store.mutate(|inner| {
                        inner.snapshot.error_message =
                            String::from("Could not open the Desktop download page.");
                    });
                }
            } else if checked.kind() == UpdaterStateKind::UpToDate {
                let _ = store.mutate(|inner| {
                    inner.snapshot.error_message =
                        String::from("No newer Desktop version is available.");
                });
            } else if checked.kind() == UpdaterStateKind::Paused {
                let _ = store.mutate(|inner| {
                    inner.snapshot.error_message =
                        String::from("Desktop updates are currently paused.");
                });
            }
        });
        Ok(checking)
    }

    /// Executes the full anonymous HTTP feed & minimum-version check asynchronously.
    pub async fn run_check(&self, manual: bool) -> UpdaterSnapshot {
        let Ok(_operation) = self.operation.try_lock() else {
            return self.snapshot_or_fallback();
        };
        let current = self.snapshot_or_fallback();
        if current.disabled
            || current.restarting
            || current.kind() == UpdaterStateKind::ReadyToRestart
        {
            return current;
        }
        let _ = self.begin_check(manual);
        self.run_check_locked(manual, false).await
    }

    /// Shows that a check runs. A background check changes nothing that the user can act on or has
    /// not read yet, such as an available update or the notice of a completed one.
    fn begin_check(&self, manual: bool) -> Result<UpdaterSnapshot, UpdaterError> {
        self.mutate(|inner| {
            if manual
                || matches!(
                    inner.snapshot.kind(),
                    UpdaterStateKind::UpToDate | UpdaterStateKind::Paused | UpdaterStateKind::Error
                )
            {
                UpdaterStateKind::Checking
                    .as_str()
                    .clone_into(&mut inner.snapshot.state);
                inner.snapshot.error_message.clear();
            }
        })
    }

    async fn run_check_locked(&self, manual: bool, download_requested: bool) -> UpdaterSnapshot {
        let config = match self.inner.read() {
            Ok(guard) => {
                if guard.config.disabled
                    || guard.snapshot.restarting
                    || guard.snapshot.kind() == UpdaterStateKind::ReadyToRestart
                {
                    return guard.snapshot.clone();
                }
                guard.config.clone()
            }
            Err(_) => {
                return UpdaterSnapshot {
                    state: UpdaterStateKind::Error.as_str().to_owned(),
                    current_version: APP_VERSION.to_owned(),
                    available_version: String::new(),
                    minimum_version: String::new(),
                    release_notes: String::new(),
                    release_notes_url: String::new(),
                    download_url: String::new(),
                    progress_percent: 0,
                    error_message: REDACTED_CHECK_ERROR.to_owned(),
                    auto_check: true,
                    dismissed_version: String::new(),
                    toast_visible: false,
                    banner_required: false,
                    restarting: false,
                    suppress_connection_notices: false,
                    menu_label: String::from("Check for Updates..."),
                    menu_enabled: true,
                    disabled: false,
                    revision: 0,
                };
            }
        };

        let Some(public_key) = config
            .public_key
            .as_deref()
            .filter(|k| !k.trim().is_empty())
        else {
            return self.finish_check_error(manual);
        };

        let Ok(current_semver) = SemVer::parse(&config.current_version) else {
            return self.finish_check_error(manual);
        };

        let Ok(feed_url) = parse_feed_url(&config.feed_url, config.allow_loopback_http) else {
            return self.finish_check_error(manual);
        };

        let Ok(client) = build_anonymous_http_client(MANIFEST_TIMEOUT) else {
            return self.finish_check_error(manual);
        };

        let verify_opts = DesktopVerifyOptions {
            now_unix_secs: None,
            allow_loopback_http: config.allow_loopback_http,
        };

        // 1. Fetch and verify Sigo-owned signed `minimum-version.json` beside `latest.json`.
        let min_policy =
            match fetch_minimum_version(&client, &feed_url, public_key, &verify_opts).await {
                Ok(policy) => policy,
                Err(err) => {
                    tracing::warn!(error = %err, "minimum-version policy verification failed");
                    return self.finish_check_error(manual);
                }
            };

        if let Some(policy) = min_policy
            && let Ok(min_semver) = SemVer::parse(&policy.minimum_version)
            && min_semver > current_semver
        {
            self.record_completed_check();
            return self
                .apply_minimum_version_required(policy)
                .unwrap_or_else(|_| self.snapshot_or_fallback());
        }

        // 2. Fetch and verify signed `latest.json` + `latest.json.sig`.
        let manifest =
            match fetch_signed_nsh_manifest(&client, &feed_url, public_key, &verify_opts).await {
                Ok(manifest) => manifest,
                Err(err) => {
                    tracing::warn!(error = %err, "desktop update manifest verification failed");
                    return self.finish_check_error(manual);
                }
            };

        let Ok(candidate_semver) = SemVer::parse(&manifest.version) else {
            return self.finish_check_error(manual);
        };
        self.record_completed_check();

        let offers_update =
            candidate_semver > current_semver && manifest.macos_arm64_asset().is_some();
        if !manual && !offers_update && self.shows_update_complete() {
            return self.snapshot_or_fallback();
        }

        if candidate_semver <= current_semver {
            return self
                .mutate(|inner| {
                    inner.candidate = None;
                    UpdaterStateKind::UpToDate
                        .as_str()
                        .clone_into(&mut inner.snapshot.state);
                    inner.snapshot.available_version.clear();
                    inner.snapshot.minimum_version.clear();
                    inner.snapshot.release_notes.clear();
                    inner.snapshot.release_notes_url.clear();
                    inner.snapshot.download_url.clear();
                    inner.snapshot.progress_percent = 0;
                    inner.snapshot.error_message.clear();
                    inner.snapshot.banner_required = false;
                    inner.snapshot.toast_visible = false;
                })
                .unwrap_or_else(|_| self.snapshot_or_fallback());
        }

        let Some(asset) = manifest.macos_arm64_asset().cloned() else {
            // Feed does not offer a macOS arm64 update (paused / withheld).
            return self
                .mutate(|inner| {
                    inner.candidate = None;
                    UpdaterStateKind::Paused
                        .as_str()
                        .clone_into(&mut inner.snapshot.state);
                    inner.snapshot.available_version.clear();
                    inner.snapshot.error_message.clear();
                    inner.snapshot.toast_visible = false;
                })
                .unwrap_or_else(|_| self.snapshot_or_fallback());
        };

        let resolved_asset_url = resolve_relative_url(&feed_url, &asset.url);
        let Ok(resolved_asset_url) = resolved_asset_url else {
            return self.finish_check_error(manual);
        };

        let release_notes_url = manifest.release_notes_url.clone().unwrap_or_else(|| {
            format!(
                "https://github.com/sigoai/sigo/releases/tag/desktop-v{}",
                manifest.version
            )
        });
        let download_url = if asset.sha256.is_some() {
            release_notes_url.clone()
        } else {
            resolved_asset_url.to_string()
        };
        let can_auto_download = asset.sha256.is_some();

        let candidate = CandidateRelease {
            version: manifest.version.clone(),
            release_notes_url: release_notes_url.clone(),
            download_url: download_url.clone(),
            archive_url: can_auto_download.then(|| resolved_asset_url.to_string()),
            archive_sha256: asset.sha256.clone(),
            archive_size: asset.size,
            staged_archive_path: None,
            install_failed: false,
        };

        let auto_check = match self.mutate(|inner| {
            inner.candidate = Some(candidate);
            UpdaterStateKind::Available
                .as_str()
                .clone_into(&mut inner.snapshot.state);
            inner.snapshot.available_version = manifest.version.clone();
            inner.snapshot.minimum_version.clear();
            inner.snapshot.release_notes = manifest.notes.clone().unwrap_or_default();
            inner.snapshot.release_notes_url = release_notes_url;
            inner.snapshot.download_url = download_url;
            inner.snapshot.progress_percent = 0;
            inner.snapshot.error_message.clear();
            inner.snapshot.banner_required = false;
            inner.snapshot.toast_visible =
                inner.preferences.dismissed_version.as_deref() != Some(manifest.version.as_str());
        }) {
            Ok(snap) => snap.auto_check,
            Err(_) => return self.snapshot_or_fallback(),
        };

        if (auto_check || download_requested) && can_auto_download {
            return self.run_download_locked().await;
        }

        self.snapshot_or_fallback()
    }

    fn record_completed_check(&self) {
        if let Ok(mut inner) = self.inner.write() {
            inner.last_check = Some(SystemTime::now());
        }
    }

    fn shows_update_complete(&self) -> bool {
        self.snapshot_or_fallback().kind() == UpdaterStateKind::UpdateComplete
    }

    /// Starts downloading the currently available archive asynchronously on the owned runtime.
    pub fn spawn_download(&self, runtime: &ShellRuntime) -> Result<UpdaterSnapshot, UpdaterError> {
        let Ok(operation) = Arc::clone(&self.operation).try_lock_owned() else {
            return self.snapshot();
        };
        let (has_archive, download_url) = {
            let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
            if guard.snapshot.restarting
                || guard.snapshot.kind() == UpdaterStateKind::ReadyToRestart
            {
                return Ok(guard.snapshot.clone());
            }
            match &guard.candidate {
                Some(candidate) => (
                    candidate.archive_url.is_some() && candidate.archive_sha256.is_some(),
                    candidate.download_url.clone(),
                ),
                None => return Err(UpdaterError::NotReady),
            }
        };
        if !has_archive {
            return self.open_url_internal(&download_url);
        }
        let downloading = self.mutate(|inner| {
            UpdaterStateKind::Downloading
                .as_str()
                .clone_into(&mut inner.snapshot.state);
            inner.snapshot.progress_percent = 0;
            inner.snapshot.error_message.clear();
        })?;
        let store = self.clone();
        runtime.spawn_tracked(async move {
            let _operation = operation;
            store.run_download_locked().await;
        });
        Ok(downloading)
    }

    /// Downloads and verifies the complete-app `.tar.gz` update archive by exact size & SHA-256.
    pub async fn run_download(&self) -> UpdaterSnapshot {
        let Ok(_operation) = self.operation.try_lock() else {
            return self.snapshot_or_fallback();
        };
        let current = self.snapshot_or_fallback();
        if current.disabled
            || current.restarting
            || current.kind() == UpdaterStateKind::ReadyToRestart
        {
            return current;
        }
        self.run_download_locked().await
    }

    async fn run_download_locked(&self) -> UpdaterSnapshot {
        let (candidate, data_dir, allow_loopback_http) = match self.inner.read() {
            Ok(guard) => match &guard.candidate {
                Some(candidate) => (
                    candidate.clone(),
                    guard.config.data_dir.clone(),
                    guard.config.allow_loopback_http,
                ),
                None => return guard.snapshot.clone(),
            },
            Err(_) => return self.snapshot_or_fallback(),
        };

        let (Some(archive_url_str), Some(expected_sha256)) = (
            candidate.archive_url.as_deref(),
            candidate.archive_sha256.as_deref(),
        ) else {
            return self.snapshot_or_fallback();
        };

        let _ = self.mutate(|inner| {
            UpdaterStateKind::Downloading
                .as_str()
                .clone_into(&mut inner.snapshot.state);
            inner.snapshot.progress_percent = 0;
            inner.snapshot.error_message.clear();
        });

        let Ok(archive_url) = parse_feed_url(archive_url_str, allow_loopback_http) else {
            return self.finish_download_error();
        };
        let Ok(client) = build_anonymous_http_client(ARCHIVE_TIMEOUT) else {
            return self.finish_download_error();
        };

        let mut response = match client.get(archive_url).send().await {
            Ok(resp) if resp.status().is_success() => resp,
            _ => return self.finish_download_error(),
        };

        let staged_dir = data_dir.join("staged");
        if fs::create_dir_all(&staged_dir).is_err() {
            return self.finish_download_error();
        }
        let dest_path = staged_dir.join(format!("Sigo-{}-macos-aarch64.tar.gz", candidate.version));
        let tmp_path = staged_dir.join(format!(
            "Sigo-{}-macos-aarch64.tar.gz.part",
            candidate.version
        ));

        let Ok(mut file) = create_private_file(&tmp_path) else {
            return self.finish_download_error();
        };

        let total_expected = candidate
            .archive_size
            .or_else(|| response.content_length())
            .unwrap_or(0);
        let max_bytes = candidate
            .archive_size
            .unwrap_or(MAX_ARCHIVE_BYTES)
            .min(MAX_ARCHIVE_BYTES);

        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut last_reported_pct: u32 = 0;

        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    downloaded = downloaded.saturating_add(chunk.len() as u64);
                    if downloaded > max_bytes {
                        let _ = fs::remove_file(&tmp_path);
                        return self.finish_download_error();
                    }
                    if file.write_all(&chunk).is_err() {
                        let _ = fs::remove_file(&tmp_path);
                        return self.finish_download_error();
                    }
                    hasher.update(&chunk);
                    if let Some(raw_pct) =
                        downloaded.saturating_mul(100).checked_div(total_expected)
                    {
                        let pct = raw_pct.min(99) as u32;
                        if pct > last_reported_pct {
                            last_reported_pct = pct;
                            let _ = self.mutate(|inner| {
                                inner.snapshot.progress_percent = pct;
                            });
                        }
                    }
                }
                Ok(None) => break,
                Err(_) => {
                    let _ = fs::remove_file(&tmp_path);
                    return self.finish_download_error();
                }
            }
        }

        if file.flush().is_err() {
            let _ = fs::remove_file(&tmp_path);
            return self.finish_download_error();
        }
        drop(file);

        if let Some(expected_size) = candidate.archive_size
            && downloaded != expected_size
        {
            let _ = fs::remove_file(&tmp_path);
            return self.finish_download_error();
        }

        let actual_sha256 = hex_lower(&hasher.finalize());
        if actual_sha256 != expected_sha256.to_ascii_lowercase() {
            tracing::warn!(
                expected = expected_sha256,
                actual = actual_sha256,
                "downloaded desktop update archive SHA-256 mismatch"
            );
            let _ = fs::remove_file(&tmp_path);
            return self.finish_download_error();
        }

        if fs::rename(&tmp_path, &dest_path).is_err() {
            let _ = fs::remove_file(&tmp_path);
            return self.finish_download_error();
        }

        self.mutate(|inner| {
            if let Some(c) = &mut inner.candidate {
                c.staged_archive_path = Some(dest_path);
            }
            UpdaterStateKind::ReadyToRestart
                .as_str()
                .clone_into(&mut inner.snapshot.state);
            inner.snapshot.progress_percent = 100;
            inner.snapshot.error_message.clear();
            inner.snapshot.toast_visible =
                inner.preferences.dismissed_version.as_deref() != Some(candidate.version.as_str());
        })
        .unwrap_or_else(|_| self.snapshot_or_fallback())
    }

    /// Installs the staged verified update and restarts Sigo.
    pub fn install_and_restart(&self, silent: bool) -> Result<UpdaterSnapshot, UpdaterError> {
        let Ok(_operation) = self.operation.try_lock() else {
            return self.snapshot();
        };
        let relaunch = if silent {
            Relaunch::Behind
        } else {
            Relaunch::Front
        };
        self.install_locked(silent, relaunch, &|| true)
    }

    /// Checks, downloads and installs without waiting for a moment when nobody uses Sigo, because
    /// another device asked for it (ADR-0108). `report` gets each stage. Terminals go on in
    /// `herdr-core` while Sigo restarts.
    pub(crate) async fn update_for_device(
        &self,
        has_window: bool,
        report: impl Fn(UpdateStage) + Send + Sync,
    ) {
        let operation = Arc::clone(&self.operation).lock_owned().await;
        let checked_before = self.last_check();
        if self.snapshot_or_fallback().kind() != UpdaterStateKind::ReadyToRestart {
            let _ = self.begin_check(false);
            let mut snapshots = self.subscribe_snapshots();
            let mut check = std::pin::pin!(self.run_check_locked(false, true));
            // Without the snapshot, which must not be held while the check goes on.
            let downloads = async {
                let _ = snapshots
                    .wait_for(|now| now.kind() == UpdaterStateKind::Downloading)
                    .await;
            };
            tokio::select! {
                _ = &mut check => {}
                () = downloads => {
                    report(UpdateStage::Downloading);
                    check.await;
                }
            }
        }
        match self.snapshot_or_fallback().kind() {
            UpdaterStateKind::ReadyToRestart => {}
            // A silent check that failed looks the same, but the feed did not answer it.
            UpdaterStateKind::UpToDate | UpdaterStateKind::UpdateComplete
                if self.last_check() != checked_before =>
            {
                return report(UpdateStage::UpToDate);
            }
            _ => return report(UpdateStage::Failed),
        }
        report(UpdateStage::Installing);
        let relaunch = if has_window {
            Relaunch::Behind
        } else {
            Relaunch::Hidden
        };
        let store = self.clone();
        let installed = tokio::task::spawn_blocking(move || {
            let _operation = operation;
            store.install_locked(true, relaunch, &|| true)
        })
        .await;
        if !matches!(installed, Ok(Ok(_))) {
            report(UpdateStage::Failed);
        }
    }

    /// When the update feed last answered.
    fn last_check(&self) -> Option<SystemTime> {
        self.inner.read().ok()?.last_check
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
        let store = self.clone();
        let result = tokio::task::spawn_blocking(move || {
            let _operation = operation;
            store.install_locked(true, Relaunch::Never, &|| true)
        })
        .await;
        if let Ok(Err(error)) = result {
            tracing::warn!(%error, "could not apply the desktop update while quitting");
        }
    }

    /// Whether a verified update waits, no install of it runs or is done, and none failed.
    fn can_install_unasked(&self) -> bool {
        self.inner.read().is_ok_and(|inner| {
            inner.snapshot.kind() == UpdaterStateKind::ReadyToRestart
                && inner.pending_handoff.is_none()
                && inner
                    .candidate
                    .as_ref()
                    .is_some_and(|candidate| !candidate.install_failed)
        })
    }

    /// Installs the staged update. `still_wanted` decides once more after the slow preparation,
    /// right before the app is replaced; `false` leaves everything as it was.
    fn install_locked(
        &self,
        silent: bool,
        relaunch: Relaunch,
        still_wanted: &dyn Fn() -> bool,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let (receipt, staged_archive, data_dir) = {
            let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
            if guard.snapshot.kind() != UpdaterStateKind::ReadyToRestart
                || guard.pending_handoff.is_some()
            {
                return Err(UpdaterError::NotReady);
            }
            let Some(candidate) = &guard.candidate else {
                return Err(UpdaterError::NotReady);
            };
            let receipt = UpdateHandoffReceipt {
                target_version: candidate.version.clone(),
                release_notes_url: candidate.release_notes_url.clone(),
                route: guard.active_route.clone(),
                active_tab: guard.active_tab.clone(),
                window_bounds: guard.window_placement.clone(),
                silent,
            };
            (
                receipt,
                candidate.staged_archive_path.clone(),
                guard.config.data_dir.clone(),
            )
        };

        // Mark restarting and suppress transient connection notices through exit (DP-128).
        let installing = self.mutate(|inner| {
            inner.pending_handoff = Some(receipt.clone());
            inner.snapshot.restarting = relaunch != Relaunch::Never;
            inner.snapshot.suppress_connection_notices = true;
            inner.snapshot.error_message.clear();
            #[cfg(feature = "automation")]
            {
                inner.install_attempts = inner.install_attempts.saturating_add(1);
            }
        })?;

        let installed = staged_archive
            .filter(|path| path.is_file())
            .ok_or_else(install_error)
            .and_then(|archive| {
                write_handoff_receipt(&data_dir, &receipt).map_err(|_| install_error())?;
                self.apply_update(&archive, relaunch, still_wanted)
            });
        if matches!(installed, Ok(true)) {
            if relaunch != Relaunch::Never {
                // Skip quit confirmation dialogs and terminate cleanly so the new bundle runs.
                self.shell_store.request_app_quit();
            }
            return Ok(installing);
        }

        let _ = fs::remove_file(handoff_path(&data_dir));
        let restored = self.mutate(|inner| {
            inner.pending_handoff = None;
            inner.snapshot.restarting = false;
            inner.snapshot.suppress_connection_notices = false;
            if installed.is_err() {
                if let Some(candidate) = &mut inner.candidate {
                    candidate.install_failed = true;
                }
                REDACTED_INSTALL_ERROR.clone_into(&mut inner.snapshot.error_message);
                inner.snapshot.toast_visible = true;
            }
        })?;
        installed.map(|_| restored)
    }

    #[cfg(not(feature = "automation"))]
    #[expect(
        clippy::unused_self,
        reason = "the automation build reads the scripted install behavior from the store"
    )]
    fn apply_update(
        &self,
        archive: &Path,
        relaunch: Relaunch,
        still_wanted: &dyn Fn() -> bool,
    ) -> Result<bool, UpdaterError> {
        apply_packaged_macos_update(archive, relaunch, still_wanted)
    }

    /// Records the install in `test-installs.log` instead of replacing the app under test, so a
    /// spec can read it after the app is gone.
    #[cfg(feature = "automation")]
    fn apply_update(
        &self,
        _archive: &Path,
        relaunch: Relaunch,
        still_wanted: &dyn Fn() -> bool,
    ) -> Result<bool, UpdaterError> {
        let (behavior, data_dir) = {
            let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
            (guard.test_install_behavior, guard.config.data_dir.clone())
        };
        if behavior == TestInstallBehavior::Fail {
            return Err(install_error());
        }
        if !still_wanted() {
            return Ok(false);
        }
        let mut log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(data_dir.join("test-installs.log"))
            .map_err(|_| install_error())?;
        writeln!(log, "{relaunch:?}").map_err(|_| install_error())?;
        Ok(true)
    }

    /// Starts the scheduled checks and the installs nobody has to ask for. Does nothing when
    /// updates are disabled or this build has no key to verify them with.
    pub fn start_background(
        &self,
        runtime: &ShellRuntime,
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
        let can_check = self.inner.read().is_ok_and(|inner| {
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
    pub fn dismiss_update_prompt(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        let version = {
            let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
            if guard.snapshot.banner_required {
                // Minimum-version required banners are strictly non-dismissible (DP-122).
                return Ok(guard.snapshot.clone());
            }
            guard.snapshot.available_version.clone()
        };
        if version.is_empty() {
            return self.snapshot();
        }
        self.dismiss_version(&version)
    }

    /// Persists dismissal of a specific validated semver string (`DP-121`, `DP-126`).
    pub fn dismiss_version(&self, version: &str) -> Result<UpdaterSnapshot, UpdaterError> {
        SemVer::parse(version).map_err(|_| UpdaterError::InvalidVersion)?;
        let (data_dir, prefs) = {
            let mut guard = self
                .inner
                .write()
                .map_err(|_| UpdaterError::StatePoisoned)?;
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
    pub fn set_auto_check_preference(
        &self,
        enabled: bool,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let (data_dir, prefs) = {
            let mut guard = self
                .inner
                .write()
                .map_err(|_| UpdaterError::StatePoisoned)?;
            guard.preferences.auto_check = enabled;
            (guard.config.data_dir.clone(), guard.preferences.clone())
        };
        write_preferences(&data_dir, &prefs)
            .map_err(|_| UpdaterError::OperationFailed(REDACTED_CHECK_ERROR.to_owned()))?;
        self.mutate(|inner| {
            inner.snapshot.auto_check = enabled;
        })
    }

    /// Clears the one-time "Updated to `<version>`" completion banner.
    pub fn clear_update_complete(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        self.mutate(|inner| {
            if inner.snapshot.kind() == UpdaterStateKind::UpdateComplete {
                UpdaterStateKind::UpToDate
                    .as_str()
                    .clone_into(&mut inner.snapshot.state);
                inner.snapshot.available_version.clear();
                inner.snapshot.release_notes_url.clear();
            }
        })
    }

    /// Opens the validated release notes URL via the shell external URL handler.
    pub fn open_release_notes(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        let url = {
            let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
            guard.snapshot.release_notes_url.clone()
        };
        self.open_url_internal(&url)
    }

    /// Opens the validated manual download URL via the shell external URL handler.
    pub fn open_download_url(&self) -> Result<UpdaterSnapshot, UpdaterError> {
        let url = {
            let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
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
        let mut guard = self
            .inner
            .write()
            .map_err(|_| UpdaterError::StatePoisoned)?;
        guard.test_install_behavior = behavior;
        Ok(())
    }

    /// Returns the count of install attempts made in this session (automation seam only).
    #[cfg(feature = "automation")]
    pub fn test_install_attempts(&self) -> Result<u32, UpdaterError> {
        let guard = self.inner.read().map_err(|_| UpdaterError::StatePoisoned)?;
        Ok(guard.install_attempts)
    }

    fn open_url_internal(&self, url: &str) -> Result<UpdaterSnapshot, UpdaterError> {
        if url.trim().is_empty() {
            return Err(UpdaterError::InvalidUrl);
        }
        validate_external_url(url).map_err(|_| UpdaterError::InvalidUrl)?;
        self.shell_store
            .dispatch(crate::state::ShellIntent::OpenExternal {
                url: url.to_owned(),
            })
            .map_err(|_| {
                UpdaterError::OperationFailed(String::from(
                    "Could not open the Desktop download page.",
                ))
            })?;
        #[cfg(not(test))]
        if !self
            .shell_store
            .snapshot()
            .map_err(|_| UpdaterError::StatePoisoned)?
            .automation_active
        {
            crate::account::open_in_os_browser(url).map_err(|_| {
                UpdaterError::OperationFailed(String::from(
                    "Could not open the Desktop download page.",
                ))
            })?;
        }
        self.snapshot()
    }

    fn apply_minimum_version_required(
        &self,
        policy: DesktopMinimumVersion,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let release_notes_url = policy
            .release_notes_url
            .unwrap_or_else(|| policy.download_url.clone());
        self.mutate(|inner| {
            inner.candidate = None;
            UpdaterStateKind::MinimumVersionRequired
                .as_str()
                .clone_into(&mut inner.snapshot.state);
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
        self.mutate(|inner| {
            if manual {
                UpdaterStateKind::Error
                    .as_str()
                    .clone_into(&mut inner.snapshot.state);
                REDACTED_CHECK_ERROR.clone_into(&mut inner.snapshot.error_message);
            } else {
                // Background failures remain silent (DP-126).
                if inner.snapshot.kind() == UpdaterStateKind::Checking {
                    UpdaterStateKind::UpToDate
                        .as_str()
                        .clone_into(&mut inner.snapshot.state);
                }
                inner.snapshot.error_message.clear();
            }
        })
        .unwrap_or_else(|_| self.snapshot_or_fallback())
    }

    fn finish_download_error(&self) -> UpdaterSnapshot {
        self.mutate(|inner| {
            UpdaterStateKind::Error
                .as_str()
                .clone_into(&mut inner.snapshot.state);
            inner.snapshot.progress_percent = 0;
            REDACTED_DOWNLOAD_ERROR.clone_into(&mut inner.snapshot.error_message);
        })
        .unwrap_or_else(|_| self.snapshot_or_fallback())
    }

    fn mutate(&self, f: impl FnOnce(&mut InnerUpdater)) -> Result<UpdaterSnapshot, UpdaterError> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| UpdaterError::StatePoisoned)?;
        f(&mut guard);
        recompute_derived_fields(&mut guard.snapshot);
        guard.snapshot.revision = guard.snapshot.revision.saturating_add(1);
        let updated = guard.snapshot.clone();
        // Synchronize the tray before publishing the snapshot while still holding the write
        // lock, so observers that wake on the snapshot watch always see matching tray labels
        // and concurrent mutations cannot apply tray updates out of order.
        self.sync_tray_items(&updated);
        let _ = self.snapshot_tx.send(updated.clone());
        Ok(updated)
    }

    fn sync_tray_items(&self, snapshot: &UpdaterSnapshot) {
        let tray_update = match snapshot.kind() {
            UpdaterStateKind::Available if !snapshot.available_version.is_empty() => Some((
                format!("Download Update (v{})", snapshot.available_version),
                true,
                tray_action::UPDATE_DOWNLOAD,
            )),
            UpdaterStateKind::Downloading => Some((
                format!("Downloading Update ({}%)...", snapshot.progress_percent),
                false,
                tray_action::UPDATE_DOWNLOAD,
            )),
            UpdaterStateKind::ReadyToRestart if !snapshot.available_version.is_empty() => Some((
                format!("Restart to Update (v{})", snapshot.available_version),
                true,
                tray_action::UPDATE_INSTALL,
            )),
            UpdaterStateKind::MinimumVersionRequired if !snapshot.minimum_version.is_empty() => {
                Some((
                    format!("Update Required (v{})", snapshot.minimum_version),
                    true,
                    tray_action::UPDATE_OPEN_DOWNLOAD,
                ))
            }
            _ => None,
        };
        let _ = self.shell_store.with_tray_mut(|tray| {
            let mut items = if tray.items.is_empty() {
                vec![
                    TrayItemProjection {
                        id: String::from("open-sigo"),
                        label: String::from("Open Sigo"),
                        enabled: true,
                        action: String::from(tray_action::OPEN_WINDOW),
                    },
                    TrayItemProjection {
                        id: String::from("quit-sigo"),
                        label: String::from("Quit Sigo"),
                        enabled: true,
                        action: String::from(tray_action::QUIT),
                    },
                ]
            } else {
                tray.items
                    .iter()
                    .filter(|item| item.id != "desktop-update-action")
                    .cloned()
                    .collect()
            };
            if let Some((label, enabled, action)) = tray_update {
                let insert_at = items
                    .iter()
                    .position(|item| item.id == "open-sigo")
                    .map_or(0, |idx| idx + 1);
                items.insert(
                    insert_at,
                    TrayItemProjection {
                        id: String::from("desktop-update-action"),
                        label,
                        enabled,
                        action: String::from(action),
                    },
                );
            }
            let labels = items
                .iter()
                .filter(|item| item.enabled || item.id == "desktop-update-action")
                .map(|item| item.label.clone())
                .collect();
            tray.items = items;
            tray.labels = labels;
        });
    }

    fn snapshot_or_fallback(&self) -> UpdaterSnapshot {
        self.snapshot().unwrap_or(UpdaterSnapshot {
            state: UpdaterStateKind::Error.as_str().to_owned(),
            current_version: APP_VERSION.to_owned(),
            available_version: String::new(),
            minimum_version: String::new(),
            release_notes: String::new(),
            release_notes_url: String::new(),
            download_url: String::new(),
            progress_percent: 0,
            error_message: REDACTED_CHECK_ERROR.to_owned(),
            auto_check: true,
            dismissed_version: String::new(),
            toast_visible: false,
            banner_required: false,
            restarting: false,
            suppress_connection_notices: false,
            menu_label: String::from("Check for Updates..."),
            menu_enabled: true,
            disabled: false,
            revision: 0,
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
        self.store.last_check()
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
        let store = self.store.clone();
        let attendance = Arc::clone(&self.attendance);
        let relaunch = match reason {
            Unattended::NoWindow => Relaunch::Hidden,
            Unattended::IdleWindow => Relaunch::Behind,
        };
        let result = tokio::task::spawn_blocking(move || {
            let _operation = operation;
            store.install_locked(true, relaunch, &|| attendance.unattended() == Some(reason))
        })
        .await;
        if let Ok(Err(error)) = result {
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

/// Internal typed errors for anonymous feed HTTP/TLS/parsing operations (never exposed raw to UI).
#[derive(Debug, Error)]
enum FeedError {
    #[error("TLS configuration error: {0}")]
    Tls(String),
    #[error("HTTP client error: {0}")]
    Http(String),
    #[error("invalid update feed URL: {0}")]
    Url(String),
    #[error("unexpected HTTP status {0}")]
    HttpStatus(u16),
    #[error("update response exceeded size limit")]
    ResponseTooLarge,
    #[error("required update feed file not found: {0}")]
    NotFound(&'static str),
    #[error("invalid UTF-8 signature payload")]
    InvalidUtf8,
    #[error("invalid update JSON payload")]
    InvalidJson,
    #[error(transparent)]
    Release(#[from] sigo_release::ReleaseError),
}

#[derive(Debug, Clone, Error)]
#[error("TLS configuration error: {0}")]
struct TlsInitError(String);

fn rustls_client_config() -> Result<rustls::ClientConfig, FeedError> {
    static CONFIG: OnceLock<Result<rustls::ClientConfig, TlsInitError>> = OnceLock::new();
    let config = CONFIG.get_or_init(|| {
        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|err| TlsInitError(err.to_string()))
            .map(|builder| {
                builder
                    .with_root_certificates(root_store)
                    .with_no_client_auth()
            })
    });
    config.clone().map_err(|err| FeedError::Tls(err.0))
}

fn build_anonymous_http_client(timeout: Duration) -> Result<reqwest::Client, FeedError> {
    let tls_config = rustls_client_config()?;
    reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(timeout)
        .use_preconfigured_tls(tls_config)
        .build()
        .map_err(|err| FeedError::Http(err.to_string()))
}

async fn fetch_bounded_bytes(
    client: &reqwest::Client,
    url: Url,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, FeedError> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|err| FeedError::Http(err.to_string()))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(FeedError::HttpStatus(response.status().as_u16()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| FeedError::Http(err.to_string()))?
    {
        if body.len().saturating_add(chunk.len()) > max_bytes {
            return Err(FeedError::ResponseTooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}

async fn fetch_minimum_version(
    client: &reqwest::Client,
    feed_url: &Url,
    public_key: &str,
    options: &DesktopVerifyOptions,
) -> Result<Option<DesktopMinimumVersion>, FeedError> {
    let policy_url = feed_url
        .join("minimum-version.json")
        .map_err(|err| FeedError::Url(err.to_string()))?;
    let Some(bytes) = fetch_bounded_bytes(client, policy_url, MAX_POLICY_BYTES).await? else {
        return Ok(None);
    };
    let envelope: SignedManifestEnvelope =
        serde_json::from_slice(&bytes).map_err(|_| FeedError::InvalidJson)?;
    verify_minimum_version(&envelope, public_key, options)
        .map(Some)
        .map_err(FeedError::Release)
}

async fn fetch_signed_nsh_manifest(
    client: &reqwest::Client,
    feed_url: &Url,
    public_key: &str,
    options: &DesktopVerifyOptions,
) -> Result<NshManifest, FeedError> {
    let Some(manifest_bytes) =
        fetch_bounded_bytes(client, feed_url.clone(), MAX_MANIFEST_BYTES).await?
    else {
        return Err(FeedError::NotFound("latest.json"));
    };
    let sig_url = feed_url
        .join("latest.json.sig")
        .map_err(|err| FeedError::Url(err.to_string()))?;
    let Some(sig_bytes) = fetch_bounded_bytes(client, sig_url, MAX_SIGNATURE_BYTES).await? else {
        return Err(FeedError::NotFound("latest.json.sig"));
    };
    let sig_text = std::str::from_utf8(&sig_bytes).map_err(|_| FeedError::InvalidUtf8)?;
    verify_nsh_manifest(&manifest_bytes, sig_text, public_key, options).map_err(FeedError::Release)
}

fn parse_feed_url(raw: &str, allow_loopback_http: bool) -> Result<Url, FeedError> {
    let url = Url::parse(raw.trim()).map_err(|err| FeedError::Url(err.to_string()))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(FeedError::Url(
            "update URL must not carry credentials".to_owned(),
        ));
    }
    if url.scheme() == "https" {
        return Ok(url);
    }
    if allow_loopback_http
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
    {
        return Ok(url);
    }
    Err(FeedError::Url("update URL must use https".to_owned()))
}

fn resolve_relative_url(base: &Url, target: &str) -> Result<Url, FeedError> {
    base.join(target)
        .map_err(|err| FeedError::Url(err.to_string()))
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
    let tmp = dir.join(format!(
        ".{}.{}.tmp",
        dest.file_name().and_then(|n| n.to_str()).unwrap_or("sigo"),
        std::process::id()
    ));
    let mut file = create_private_file(&tmp)?;
    file.write_all(content.as_bytes())?;
    file.write_all(b"\n")?;
    file.flush()?;
    drop(file);
    #[cfg(unix)]
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    fs::rename(&tmp, dest)?;
    Ok(())
}

fn create_private_file(path: &Path) -> Result<fs::File, std::io::Error> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    opts.mode(0o600);
    opts.open(path)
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

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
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
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::io::Read as _;
    use std::net::TcpListener;
    use std::sync::Mutex;

    use sigo_release::{
        MINIMUM_VERSION_SCHEMA_VERSION, NSH_MACOS_ARM64_PLATFORM, NshPlatformAsset, ReleaseKeyPair,
        format_rfc3339_utc, now_unix_secs, sha256_hex, sign_minimum_version_with_options,
        sign_nsh_manifest,
    };

    type RecordedRequests = Arc<Mutex<Vec<(String, Vec<String>)>>>;

    struct TestFeedServer {
        origin: String,
        requests: RecordedRequests,
        shutdown: Arc<std::sync::atomic::AtomicBool>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for TestFeedServer {
        fn drop(&mut self) {
            self.shutdown
                .store(true, std::sync::atomic::Ordering::Release);
            let _ = std::net::TcpStream::connect(self.origin.trim_start_matches("http://"));
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    fn spawn_test_server(routes: BTreeMap<String, (u16, String, Vec<u8>)>) -> TestFeedServer {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let origin = format!("http://127.0.0.1:{}", addr.port());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let shutdown = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let req_clone = Arc::clone(&requests);
        let shut_clone = Arc::clone(&shutdown);

        let handle = std::thread::spawn(move || {
            for stream in listener.incoming() {
                if shut_clone.load(std::sync::atomic::Ordering::Acquire) {
                    break;
                }
                let Ok(mut stream) = stream else {
                    break;
                };
                let mut buf = [0u8; 4096];
                let Ok(n) = stream.read(&mut buf) else {
                    continue;
                };
                if n == 0 {
                    continue;
                }
                let raw = String::from_utf8_lossy(&buf[..n]);
                let mut lines = raw.lines();
                let first = lines.next().unwrap_or("");
                let path = first.split_whitespace().nth(1).unwrap_or("/").to_owned();
                let headers: Vec<String> = lines
                    .take_while(|line| !line.is_empty())
                    .map(str::to_ascii_lowercase)
                    .collect();
                req_clone.lock().unwrap().push((path.clone(), headers));

                let (status, content_type, body) =
                    routes.get(&path).cloned().unwrap_or_else(|| {
                        (
                            404,
                            "application/json".to_owned(),
                            b"{\"error\":\"not_found\"}".to_vec(),
                        )
                    });
                let status_text = match status {
                    200 => "OK",
                    404 => "Not Found",
                    500 => "Internal Server Error",
                    _ => "Error",
                };
                let response_head = format!(
                    "HTTP/1.1 {status} {status_text}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(response_head.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });

        TestFeedServer {
            origin,
            requests,
            shutdown,
            handle: Some(handle),
        }
    }

    fn temp_data_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sigo-updater-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn tray_projection_tracks_actionable_update_changes_without_revision_noise() {
        let shell = ShellStore::new();
        let mut rx = shell.subscribe_tray_projection();
        let dir = temp_data_dir("tray-projection");
        let store = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.1.0".to_owned(),
                feed_url: String::from("https://updates.sigo.sh/nsh/stable/latest.json"),
                public_key: None,
                data_dir: dir.clone(),
                disabled: false,
                allow_loopback_http: false,
            },
            shell.clone(),
        );
        assert!(!rx.has_changed().unwrap());

        store
            .mutate(|inner| {
                inner.snapshot.state = UpdaterStateKind::Available.as_str().to_owned();
                inner.snapshot.available_version = String::from("0.2.0");
                inner.snapshot.release_notes_url =
                    String::from("https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0");
            })
            .unwrap();
        assert!(rx.has_changed().unwrap());
        let available = rx.borrow_and_update().clone();
        let update_item = available
            .items
            .iter()
            .find(|item| item.id == "desktop-update-action")
            .expect("available update item");
        assert_eq!(update_item.label, "Download Update (v0.2.0)");
        assert_eq!(update_item.action, "update-download");

        // Menu status sync preserves the updater action and publishes only the status change.
        let menu = crate::menu_bar::MenuBarController::new(shell);
        menu.sync_tray(&crate::host_service::HostService::Running, true, false)
            .unwrap();
        assert!(rx.has_changed().unwrap());
        let online = rx.borrow_and_update().clone();
        assert_eq!(online.status, "Online");
        let update_item = online
            .items
            .iter()
            .find(|item| item.id == "desktop-update-action")
            .expect("preserved update item");
        assert_eq!(update_item.label, "Download Update (v0.2.0)");
        assert_eq!(update_item.action, "update-download");
        menu.sync_tray(&crate::host_service::HostService::Running, true, false)
            .unwrap();
        assert!(!rx.has_changed().unwrap());

        // Revision and dismissal diagnostics do not change the displayed menu projection.
        let revision = store.snapshot().unwrap().revision;
        store.dismiss_update_prompt().unwrap();
        assert!(store.snapshot().unwrap().revision > revision);
        assert!(!rx.has_changed().unwrap());

        store
            .mutate(|inner| {
                inner.snapshot.state = UpdaterStateKind::ReadyToRestart.as_str().to_owned();
                inner.snapshot.progress_percent = 100;
            })
            .unwrap();
        assert!(rx.has_changed().unwrap());
        let ready = rx.borrow_and_update().clone();
        let update_item = ready
            .items
            .iter()
            .find(|item| item.id == "desktop-update-action")
            .expect("ready update item");
        assert_eq!(update_item.label, "Restart to Update (v0.2.0)");
        assert_eq!(update_item.action, "update-install");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A feed that offers 0.2.0.
    fn spawn_release_server(keypair: &ReleaseKeyPair) -> TestFeedServer {
        let archive_bytes = b"fake-signed-complete-app-tar-gz-payload".to_vec();
        let archive_sha = sha256_hex(&archive_bytes);

        let mut platforms = BTreeMap::new();
        platforms.insert(
            NSH_MACOS_ARM64_PLATFORM.to_owned(),
            NshPlatformAsset {
                url: "releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz".to_owned(),
                sha256: Some(archive_sha),
                size: Some(archive_bytes.len() as u64),
            },
        );
        let manifest = NshManifest {
            id: NSH_DESKTOP_APP_ID.to_owned(),
            version: "0.2.0".to_owned(),
            notes: Some("Native updater release".to_owned()),
            release_notes_url: Some(
                "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0".to_owned(),
            ),
            platforms,
            package: None,
        };
        let manifest_bytes = serde_json::to_vec(&manifest).unwrap();
        let sig = sign_nsh_manifest(&manifest_bytes, keypair);

        let mut routes = BTreeMap::new();
        routes.insert(
            "/latest.json".to_owned(),
            (200, "application/json".to_owned(), manifest_bytes),
        );
        routes.insert(
            "/latest.json.sig".to_owned(),
            (200, "text/plain".to_owned(), sig.into_bytes()),
        );
        routes.insert(
            "/releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz".to_owned(),
            (200, "application/gzip".to_owned(), archive_bytes),
        );
        spawn_test_server(routes)
    }

    #[test]
    fn a_device_gets_every_stage_of_the_update_it_asked_for() {
        let rt = ShellRuntime::new().unwrap();
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let server = spawn_release_server(&keypair);
        let ask = |current: &str, feed: &str| {
            let dir = temp_data_dir("for-device");
            let store = UpdaterStore::new(
                UpdaterConfig {
                    current_version: current.to_owned(),
                    feed_url: format!("{}/{feed}", server.origin),
                    public_key: Some(keypair.public_key_base64url()),
                    data_dir: dir.clone(),
                    disabled: false,
                    allow_loopback_http: true,
                },
                ShellStore::new(),
            );
            // The person chose to be asked, and the device asks on purpose.
            store.set_auto_check_preference(false).unwrap();
            let stages = std::sync::Mutex::new(Vec::new());
            rt.handle()
                .block_on(store.update_for_device(false, |stage| {
                    stages.lock().unwrap().push(stage);
                }));
            let _ = fs::remove_dir_all(&dir);
            stages.into_inner().unwrap()
        };
        assert_eq!(ask("0.2.0", "latest.json"), [UpdateStage::UpToDate]);
        assert_eq!(ask("0.1.0", "missing.json"), [UpdateStage::Failed]);
        let mut updated = vec![UpdateStage::Downloading, UpdateStage::Installing];
        // The test program is not an app bundle, so only the scripted install succeeds.
        if cfg!(not(feature = "automation")) {
            updated.push(UpdateStage::Failed);
        }
        assert_eq!(ask("0.1.0", "latest.json"), updated);
    }

    #[test]
    fn anonymous_check_downloads_verifies_archive_and_transitions_to_ready() {
        let rt = ShellRuntime::new().unwrap();
        let dir = temp_data_dir("auto-download");
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let server = spawn_release_server(&keypair);

        let shell = ShellStore::new();
        let store = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.1.0".to_owned(),
                feed_url: format!("{}/latest.json", server.origin),
                public_key: Some(keypair.public_key_base64url()),
                data_dir: dir.clone(),
                disabled: false,
                allow_loopback_http: true,
            },
            shell.clone(),
        );

        store.set_auto_check_preference(false).unwrap();
        let initial = store.spawn_check_and_download(&rt).unwrap();
        assert_eq!(initial.state, "checking");
        let _ = store.spawn_check(&rt, true).unwrap();
        let _ = store.spawn_check_and_download(&rt).unwrap();
        let snap = rt.handle().block_on(async {
            let mut snapshots = store.subscribe_snapshots();
            tokio::time::timeout(Duration::from_secs(10), async {
                loop {
                    let snapshot = snapshots.borrow_and_update().clone();
                    if snapshot.state == "readyToRestart" || snapshot.state == "error" {
                        break snapshot;
                    }
                    snapshots.changed().await.unwrap();
                }
            })
            .await
            .unwrap()
        });
        assert_eq!(snap.state, "readyToRestart");
        assert_eq!(snap.available_version, "0.2.0");
        assert_eq!(snap.progress_percent, 100);
        assert_eq!(snap.menu_label, "Restart to Update (v0.2.0)...");
        assert!(snap.toast_visible);

        // Verify anonymous requests (zero Authorization, Cookie, or x-sigo-* headers).
        let recorded = server.requests.lock().unwrap();
        assert_eq!(
            recorded
                .iter()
                .filter(|(path, _)| path == "/latest.json")
                .count(),
            1
        );
        assert_eq!(
            recorded
                .iter()
                .filter(|(path, _)| path.ends_with(".tar.gz"))
                .count(),
            1
        );
        assert!(recorded.len() >= 3);
        for (_path, headers) in recorded.iter() {
            assert!(!headers.iter().any(|h| h.starts_with("authorization:")));
            assert!(!headers.iter().any(|h| h.starts_with("cookie:")));
            assert!(!headers.iter().any(|h| h.starts_with("x-sigo-")));
        }

        // Verify tray synchronization includes Restart to Update right after Open Sigo.
        let tray_labels = shell.with_hooks(|h| h.tray.labels.clone()).unwrap();
        assert_eq!(
            tray_labels,
            vec!["Open Sigo", "Restart to Update (v0.2.0)", "Quit Sigo"]
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_pages_open_over_http_only() {
        let shell = ShellStore::new();
        let store = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.1.0".to_owned(),
                feed_url: String::new(),
                public_key: None,
                data_dir: std::env::temp_dir()
                    .join(format!("sigo-updater-{}", uuid::Uuid::new_v4())),
                disabled: true,
                allow_loopback_http: false,
            },
            shell.clone(),
        );
        assert!(matches!(
            store.open_url_internal("mailto:a@b.c"),
            Err(UpdaterError::InvalidUrl)
        ));
        assert_eq!(
            shell.with_hooks(|hooks| hooks.opened_urls.len()).unwrap(),
            0
        );
    }

    #[test]
    fn signed_minimum_version_blocks_without_toast_and_rejects_tampered_policy() {
        let rt = ShellRuntime::new().unwrap();
        let dir = temp_data_dir("min-version");
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let now = now_unix_secs();

        let policy = DesktopMinimumVersion {
            schema_version: MINIMUM_VERSION_SCHEMA_VERSION,
            channel: "stable".to_owned(),
            minimum_version: "0.2.0".to_owned(),
            published_at: format_rfc3339_utc(now - 60),
            expires_at: format_rfc3339_utc(now + 86_400),
            download_url: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0".to_owned(),
            release_notes_url: Some(
                "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0".to_owned(),
            ),
            reason: Some("Required upgrade".to_owned()),
        };
        let envelope = sign_minimum_version_with_options(&policy, &keypair, false).unwrap();

        let mut routes = BTreeMap::new();
        routes.insert(
            "/minimum-version.json".to_owned(),
            (
                200,
                "application/json".to_owned(),
                serde_json::to_vec(&envelope).unwrap(),
            ),
        );
        let server = spawn_test_server(routes);

        let shell = ShellStore::new();
        let store = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.1.0".to_owned(),
                feed_url: format!("{}/latest.json", server.origin),
                public_key: Some(keypair.public_key_base64url()),
                data_dir: dir.clone(),
                disabled: false,
                allow_loopback_http: true,
            },
            shell.clone(),
        );

        let snap = rt.handle().block_on(store.run_check(true));
        assert_eq!(snap.state, "minimumVersionRequired");
        assert_eq!(snap.minimum_version, "0.2.0");
        assert!(snap.banner_required);
        assert!(!snap.toast_visible);
        store.spawn_check_and_download(&rt).unwrap();
        rt.handle().block_on(async {
            tokio::time::timeout(Duration::from_secs(10), async {
                while shell.snapshot().unwrap().last_external_url.is_empty() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        });
        assert_eq!(
            shell.snapshot().unwrap().last_external_url,
            "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0"
        );

        // Dismiss attempt is ignored for required minimum version.
        let after_dismiss = store.dismiss_update_prompt().unwrap();
        assert!(after_dismiss.banner_required);
        assert_eq!(after_dismiss.state, "minimumVersionRequired");

        // Tampered policy signature is rejected cleanly.
        let mut tampered = envelope;
        tampered.signature = "A".repeat(86);
        let mut bad_routes = BTreeMap::new();
        bad_routes.insert(
            "/minimum-version.json".to_owned(),
            (
                200,
                "application/json".to_owned(),
                serde_json::to_vec(&tampered).unwrap(),
            ),
        );
        let bad_server = spawn_test_server(bad_routes);
        let bad_store = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.1.0".to_owned(),
                feed_url: format!("{}/latest.json", bad_server.origin),
                public_key: Some(keypair.public_key_base64url()),
                data_dir: dir.clone(),
                disabled: false,
                allow_loopback_http: true,
            },
            ShellStore::new(),
        );
        let bad_snap = rt.handle().block_on(bad_store.run_check(true));
        assert_eq!(bad_snap.state, "error");
        assert!(!bad_snap.banner_required);
        assert_eq!(bad_snap.error_message, REDACTED_CHECK_ERROR);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disabled_auto_update_makes_zero_network_requests_and_persists_0600_prefs() {
        let rt = ShellRuntime::new().unwrap();
        let dir = temp_data_dir("disabled-prefs");
        let server = spawn_test_server(BTreeMap::new());
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();

        let store = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.1.0".to_owned(),
                feed_url: format!("{}/latest.json", server.origin),
                public_key: Some(keypair.public_key_base64url()),
                data_dir: dir.clone(),
                disabled: true,
                allow_loopback_http: true,
            },
            ShellStore::new(),
        );

        let snap = rt.handle().block_on(store.run_check(true));
        assert!(snap.disabled);
        assert_eq!(server.requests.lock().unwrap().len(), 0);

        let updated = store.set_auto_check_preference(false).unwrap();
        assert!(!updated.auto_check);
        let prefs_file = preferences_path(&dir);
        assert!(prefs_file.is_file());
        #[cfg(unix)]
        {
            let mode = fs::metadata(&prefs_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Reloading preferences from the same data dir preserves autoCheck=false.
        let reloaded = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.1.0".to_owned(),
                feed_url: format!("{}/latest.json", server.origin),
                public_key: Some(keypair.public_key_base64url()),
                data_dir: dir.clone(),
                disabled: false,
                allow_loopback_http: true,
            },
            ShellStore::new(),
        );
        assert!(!reloaded.snapshot().unwrap().auto_check);

        // Invalid semver dismissal returns stable generic error.
        assert!(matches!(
            reloaded.dismiss_version("not-a-semver"),
            Err(UpdaterError::InvalidVersion)
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn handoff_receipt_announces_update_complete_once_and_clears_file() {
        let dir = temp_data_dir("handoff-once");
        let receipt = UpdateHandoffReceipt {
            target_version: "0.2.0".to_owned(),
            release_notes_url: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0"
                .to_owned(),
            route: "/computers/local".to_owned(),
            active_tab: "BBBB-tab".to_owned(),
            window_bounds: Some(WindowBounds {
                x: 41,
                y: 53,
                width: 1000,
                height: 740,
            }),
            silent: false,
        };
        write_handoff_receipt(&dir, &receipt).unwrap();
        #[cfg(unix)]
        {
            let mode = fs::metadata(handoff_path(&dir))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Launch 1 on 0.2.0 consumes receipt and announces UpdateComplete once.
        let first = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.2.0".to_owned(),
                feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
                public_key: None,
                data_dir: dir.clone(),
                disabled: true,
                allow_loopback_http: false,
            },
            ShellStore::new(),
        );
        assert_eq!(first.snapshot().unwrap().state, "updateComplete");
        assert_eq!(first.restored_handoff().unwrap(), Some(receipt));
        assert!(!handoff_path(&dir).exists());

        // Launch 2 on 0.2.0 starts UpToDate (never announces twice).
        let second = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.2.0".to_owned(),
                feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
                public_key: None,
                data_dir: dir.clone(),
                disabled: true,
                allow_loopback_http: false,
            },
            ShellStore::new(),
        );
        assert_eq!(second.snapshot().unwrap().state, "upToDate");
        assert_eq!(second.restored_handoff().unwrap(), None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn background_errors_are_silent_while_manual_errors_are_redacted() {
        let rt = ShellRuntime::new().unwrap();
        let dir = temp_data_dir("errors");
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();

        let mut routes = BTreeMap::new();
        routes.insert(
            "/latest.json".to_owned(),
            (
                500,
                "application/json".to_owned(),
                b"{\"error\":\"internal_secret_backend_failure\"}".to_vec(),
            ),
        );
        let server = spawn_test_server(routes);

        let store = UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.1.0".to_owned(),
                feed_url: format!("{}/latest.json", server.origin),
                public_key: Some(keypair.public_key_base64url()),
                data_dir: dir.clone(),
                disabled: false,
                allow_loopback_http: true,
            },
            ShellStore::new(),
        );

        let bg = rt.handle().block_on(store.run_check(false));
        assert_eq!(bg.state, "upToDate");
        assert_eq!(bg.error_message, "");

        let manual = rt.handle().block_on(store.run_check(true));
        assert_eq!(manual.state, "error");
        assert_eq!(manual.error_message, REDACTED_CHECK_ERROR);
        assert!(
            !manual
                .error_message
                .contains("internal_secret_backend_failure")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    fn offline_config(dir: &Path) -> UpdaterConfig {
        UpdaterConfig {
            current_version: "0.2.0".to_owned(),
            feed_url: "http://127.0.0.1:9/latest.json".to_owned(),
            public_key: Some("unused".to_owned()),
            data_dir: dir.to_owned(),
            disabled: false,
            allow_loopback_http: true,
        }
    }

    /// A store whose verified update 0.3.0 waits for a restart.
    fn ready_store(dir: &Path) -> UpdaterStore {
        let store = UpdaterStore::new(offline_config(dir), ShellStore::new());
        let archive = dir.join("Sigo-0.3.0.tar.gz");
        fs::write(&archive, b"archive").unwrap();
        store
            .mutate(|inner| {
                inner.candidate = Some(CandidateRelease {
                    version: "0.3.0".to_owned(),
                    release_notes_url: String::new(),
                    download_url: String::new(),
                    archive_url: None,
                    archive_sha256: None,
                    archive_size: None,
                    staged_archive_path: Some(archive),
                    install_failed: false,
                });
                inner.snapshot.state = "readyToRestart".to_owned();
                inner.snapshot.available_version = "0.3.0".to_owned();
            })
            .unwrap();
        store
    }

    fn attendance(windows: usize) -> Attendance {
        Attendance {
            open_windows: Box::new(move || windows),
            idle: Box::new(|| Duration::ZERO),
        }
    }

    #[test]
    fn a_disabled_or_keyless_updater_has_no_background_work() {
        let dir = temp_data_dir("background-off");
        let has_task = |config| {
            let power = crate::power::PowerEvents::new().subscribe();
            UpdaterStore::new(config, ShellStore::new())
                .background_task(power, attendance(1), Duration::ZERO)
                .is_some()
        };
        assert!(has_task(offline_config(&dir)));
        assert!(!has_task(UpdaterConfig {
            disabled: true,
            ..offline_config(&dir)
        }));
        assert!(!has_task(UpdaterConfig {
            public_key: None,
            ..offline_config(&dir)
        }));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_background_check_keeps_the_notice_of_a_completed_update() {
        let rt = ShellRuntime::new().unwrap();
        let dir = temp_data_dir("background-notice");
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let receipt = UpdateHandoffReceipt {
            target_version: "0.2.0".to_owned(),
            release_notes_url: "https://github.com/sigoai/sigo/releases".to_owned(),
            route: "/computers/local".to_owned(),
            active_tab: String::new(),
            window_bounds: None,
            silent: true,
        };
        write_handoff_receipt(&dir, &receipt).unwrap();

        // The feed offers the running version.
        let manifest = NshManifest {
            id: NSH_DESKTOP_APP_ID.to_owned(),
            version: "0.2.0".to_owned(),
            notes: None,
            release_notes_url: None,
            platforms: BTreeMap::new(),
            package: None,
        };
        let bytes = serde_json::to_vec(&manifest).unwrap();
        let signature = sign_nsh_manifest(&bytes, &keypair);
        let json = "application/json".to_owned();
        let server = spawn_test_server(BTreeMap::from([
            ("/latest.json".to_owned(), (200, json.clone(), bytes)),
            (
                "/latest.json.sig".to_owned(),
                (200, json, signature.into_bytes()),
            ),
        ]));
        let store = UpdaterStore::new(
            UpdaterConfig {
                feed_url: format!("{}/latest.json", server.origin),
                public_key: Some(keypair.public_key_base64url()),
                ..offline_config(&dir)
            },
            ShellStore::new(),
        );
        assert!(store.inner.read().unwrap().last_check.is_none());

        let after = rt.handle().block_on(store.run_check(false));
        assert_eq!(after.state, "updateComplete");
        assert_eq!(after.release_notes_url, receipt.release_notes_url);
        assert!(store.inner.read().unwrap().last_check.is_some());

        let after = rt.handle().block_on(store.run_check(true));
        assert_eq!(after.state, "upToDate");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_check_does_not_count_as_completed_and_keeps_an_available_update() {
        let rt = ShellRuntime::new().unwrap();
        let dir = temp_data_dir("background-offline");
        let store = UpdaterStore::new(offline_config(&dir), ShellStore::new());
        store
            .mutate(|inner| inner.snapshot.state = "available".to_owned())
            .unwrap();
        let after = rt.handle().block_on(store.run_check(false));
        assert_eq!(after.state, "available");
        assert!(store.inner.read().unwrap().last_check.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_install_is_not_tried_again_unasked() {
        let dir = temp_data_dir("install-failed");
        let store = ready_store(&dir);
        let candidate_archive = dir.join("Sigo-0.3.0.tar.gz");
        fs::remove_file(candidate_archive).unwrap();
        assert!(store.can_install_unasked());
        assert!(store.install_and_restart(true).is_err());
        assert!(!store.can_install_unasked());
        let snapshot = store.snapshot().unwrap();
        assert_eq!(snapshot.state, "readyToRestart");
        assert!(!snapshot.restarting);
        assert!(!handoff_path(&dir).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(feature = "automation")]
    #[test]
    fn quitting_applies_a_ready_update_once_without_starting_sigo_again() {
        let rt = ShellRuntime::new().unwrap();
        let dir = temp_data_dir("install-on-quit");
        let store = ready_store(&dir);
        rt.handle().block_on(async {
            store.apply_on_quit().await;
            store.apply_on_quit().await;
        });
        let log = fs::read_to_string(dir.join("test-installs.log")).unwrap();
        assert_eq!(log, "Never\n");
        let receipt = consume_matching_handoff(&dir, "0.3.0").unwrap();
        assert!(receipt.silent);
        assert!(!store.snapshot().unwrap().restarting);
        assert!(!*store.shell_store.subscribe_quit().borrow());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(feature = "automation")]
    #[test]
    fn a_background_install_stops_when_the_user_comes_back() {
        let dir = temp_data_dir("install-abandoned");
        let store = ready_store(&dir);
        let after = store
            .install_locked(true, Relaunch::Behind, &|| false)
            .unwrap();
        assert_eq!(after.state, "readyToRestart");
        assert_eq!(after.error_message, "");
        assert!(!after.restarting);
        assert!(!handoff_path(&dir).exists());
        assert!(!dir.join("test-installs.log").exists());
        assert!(store.can_install_unasked());
        let _ = fs::remove_dir_all(&dir);
    }
}
