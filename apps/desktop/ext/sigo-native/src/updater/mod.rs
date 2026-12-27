//! In-app updates of Sigo Desktop and the signed minimum-version gate (ADR-0087 section 7).
//!
//! [`UpdaterStore`] owns one [`UpdateState`]. A check reads the signed feed (`feed`), and a newer
//! version is downloaded, unpacked and verified in the background (`install`), so that a restart
//! or a quit only has to rename. `schedule` decides when that happens without being asked.

mod feed;
mod files;
mod install;
mod schedule;
mod state;
#[cfg(test)]
mod tests;

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, SystemTime};

use thiserror::Error;
use tokio::sync::{Mutex, OwnedMutexGuard, watch};

use crate::power::PowerEventStream;
use crate::runtime::ShellRuntime;
use crate::state::{
    ShellIntent, ShellStore, TrayItemProjection, tray_action, validate_external_url,
};

use feed::{Feed, FeedError, Release, RequiredVersion};
pub use files::{UpdateHandoffReceipt, UpdatePreferences, WindowBounds};
use files::{
    consume_matching_handoff, default_app_data_dir, downloads_dir, handoff_path, load_preferences,
    write_handoff_receipt, write_preferences,
};
use install::{Installer, PreparedUpdate, Relaunch};
pub(crate) use schedule::Attendance;
use schedule::{STARTUP_CHECK_DELAY, Unattended, UpdateWork};
use state::UpdateItem;
pub use state::{UpdateState, UpdateStep, UpdaterSnapshot};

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

/// Typed errors returned by `sigo-native` updater operations.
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

    /// Internal lock poisoned.
    #[error("updater state lock poisoned")]
    StatePoisoned,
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

/// What the main window shows, for the restart to bring back.
#[derive(Debug, Clone)]
struct WindowContext {
    route: String,
    active_tab: String,
    bounds: Option<WindowBounds>,
}

#[derive(Debug)]
struct Inner {
    preferences: UpdatePreferences,
    state: UpdateState,
    required: Option<RequiredVersion>,
    release: Option<Release>,
    /// There exactly while the state is `Ready`.
    prepared: Option<PreparedUpdate>,
    /// A version that did not install. Only the user may try it again.
    failed_version: Option<String>,
    just_updated: bool,
    /// When the feed last answered, by the wall clock.
    last_check: Option<SystemTime>,
    restored_handoff: Option<UpdateHandoffReceipt>,
    window: WindowContext,
}

/// Thread-safe updater controller shared between NSH signals, intents, and the automation seam.
#[derive(Clone)]
pub struct UpdaterStore {
    config: Arc<UpdaterConfig>,
    inner: Arc<RwLock<Inner>>,
    /// Held by the one check, download or install that runs.
    operation: Arc<Mutex<()>>,
    /// Looked up in the background, because it touches the disk and clears what a crash left there.
    installer: Arc<OnceLock<Option<Installer>>>,
    snapshot_tx: watch::Sender<UpdaterSnapshot>,
    shell_store: ShellStore,
}

impl UpdaterStore {
    /// Initializes the updater store, loads `0600` preferences, and consumes any one-time
    /// `update-handoff.json` receipt matching `current_version`.
    pub fn new(config: UpdaterConfig, shell_store: ShellStore) -> Self {
        let restored_handoff = consume_matching_handoff(&config.data_dir, &config.current_version);
        let inner = Inner {
            preferences: load_preferences(&config.data_dir),
            state: UpdateState::UpToDate { confirmed: false },
            required: None,
            release: None,
            prepared: None,
            failed_version: None,
            just_updated: restored_handoff.is_some(),
            last_check: None,
            restored_handoff,
            window: WindowContext {
                route: String::from("/computers/local"),
                active_tab: String::from("main"),
                bounds: None,
            },
        };
        #[cfg(any(test, feature = "automation"))]
        let installer = OnceLock::from(Some(Installer::recorded(&config.data_dir)));
        #[cfg(not(any(test, feature = "automation")))]
        let installer = OnceLock::new();
        let snapshot = snapshot_of(&config, &inner);
        let store = Self {
            snapshot_tx: watch::channel(snapshot).0,
            config: Arc::new(config),
            inner: Arc::new(RwLock::new(inner)),
            operation: Arc::new(Mutex::new(())),
            installer: Arc::new(installer),
            shell_store,
        };
        store.sync_tray_item(None);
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
    #[must_use]
    pub fn snapshot(&self) -> UpdaterSnapshot {
        self.snapshot_tx.borrow().clone()
    }

    /// Subscribes to changes of what the updater shows.
    pub fn subscribe_snapshots(&self) -> watch::Receiver<UpdaterSnapshot> {
        self.snapshot_tx.subscribe()
    }

    /// Returns any restored handoff receipt from a just-completed update restart.
    pub fn restored_handoff(&self) -> Result<Option<UpdateHandoffReceipt>, UpdaterError> {
        Ok(self.read()?.restored_handoff.clone())
    }

    /// Updates the window placement, route and tab that `update-handoff.json` will save.
    pub fn record_window_context(
        &self,
        route: String,
        active_tab: String,
        bounds: Option<WindowBounds>,
    ) -> Result<(), UpdaterError> {
        self.write()?.window = WindowContext {
            route,
            active_tab,
            bounds,
        };
        Ok(())
    }

    /// Checks because the user asked to.
    pub fn check_now(&self, runtime: &ShellRuntime) {
        let store = self.clone();
        runtime.spawn_tracked(async move { store.check(true).await });
    }

    /// Gets the newest version because the user asked for it: downloads it, or opens its page when
    /// Sigo cannot replace itself.
    pub fn update_now(&self, runtime: &ShellRuntime) {
        let store = self.clone();
        runtime.spawn_tracked(async move { store.download_newest().await });
    }

    /// Reads the feed. A version that may download by itself does so right away. A failure shows
    /// only when the user asked.
    pub(crate) async fn check(&self, manual: bool) {
        let Some(_operation) = self.begin_operation() else {
            return;
        };
        let Some(release) = self.read_feed(manual).await else {
            return;
        };
        let unasked = self.read().is_ok_and(|inner| {
            inner.preferences.auto_check
                && inner.failed_version.as_deref() != Some(release.version.as_str())
        });
        if unasked && self.can_replace_itself(&release) {
            self.download(release).await;
        } else {
            self.offer(release);
        }
    }

    pub(crate) async fn download_newest(&self) {
        let Some(_operation) = self.begin_operation() else {
            return;
        };
        let known = self.read().ok().and_then(|inner| {
            matches!(
                inner.state,
                UpdateState::Available { .. } | UpdateState::Failed { .. }
            )
            .then(|| inner.release.clone())
            .flatten()
        });
        let release = match known {
            Some(release) => Some(release),
            None => self.read_feed(true).await,
        };
        match release {
            Some(release) if self.can_replace_itself(&release) => {
                let _ = self.mutate(|inner| {
                    inner.failed_version = None;
                    // Whoever asks for it also hears when it is ready.
                    inner.preferences.dismissed_version = None;
                });
                self.download(release).await;
            }
            Some(release) => {
                self.offer(release);
                self.open_download_page_or_log();
            }
            // The version that must be installed is not in the feed.
            None if self.snapshot().required_version.is_some() => self.open_download_page_or_log(),
            None => {}
        }
    }

    /// Nothing starts while updates are off, another operation runs, or an update waits already.
    fn begin_operation(&self) -> Option<OwnedMutexGuard<()>> {
        let operation = Arc::clone(&self.operation).try_lock_owned().ok()?;
        let settled = matches!(
            self.read().ok()?.state,
            UpdateState::Ready { .. } | UpdateState::Restarting { .. }
        );
        (!self.config.disabled && !settled).then_some(operation)
    }

    fn installer(&self) -> Option<&Installer> {
        self.installer.get_or_init(Installer::current).as_ref()
    }

    fn can_replace_itself(&self, release: &Release) -> bool {
        release.archive.is_some() && self.installer().is_some()
    }

    fn offer(&self, release: Release) {
        let state = UpdateState::Available {
            version: release.version.clone(),
            self_install: self.can_replace_itself(&release),
        };
        let _ = self.mutate(|inner| {
            inner.release = Some(release);
            inner.state = state;
        });
    }

    /// A newer version, or `None` once the state says why there is none.
    async fn read_feed(&self, manual: bool) -> Option<Release> {
        let before = self.read().ok()?.state.clone();
        // A check in the background keeps an offer in place that the user may be about to take.
        if manual || !matches!(before, UpdateState::Available { .. }) {
            let _ = self.mutate(|inner| inner.state = UpdateState::Checking);
        }
        match self.query_feed().await {
            Ok(Some(release)) => return Some(release),
            Ok(None) => {
                let _ = self.mutate(|inner| {
                    inner.release = None;
                    inner.state = UpdateState::UpToDate { confirmed: true };
                });
            }
            Err(error) => {
                tracing::warn!(%error, "desktop update check failed");
                let _ = self.mutate(|inner| {
                    inner.state = if manual {
                        UpdateState::Failed {
                            step: UpdateStep::Check,
                        }
                    } else {
                        before
                    };
                });
            }
        }
        None
    }

    async fn query_feed(&self) -> Result<Option<Release>, FeedError> {
        let feed = Feed::new(&self.config)?;
        let required = feed.required_version().await?;
        let _ = self.mutate(|inner| inner.required = required);
        let release = feed.newer_release().await?;
        if let Ok(mut inner) = self.write() {
            inner.last_check = Some(SystemTime::now());
        }
        Ok(release)
    }

    /// Downloads, verifies and unpacks `release`, up to the moment when a restart installs it.
    async fn download(&self, release: Release) {
        let version = release.version.clone();
        let _ = self.mutate(|inner| {
            inner.release = Some(release.clone());
            inner.state = UpdateState::Downloading {
                version: version.clone(),
                percent: 0,
            };
        });
        let prepared = self.download_and_prepare(&release).await;
        let _ = fs::remove_dir_all(downloads_dir(&self.config.data_dir));
        let _ = self.mutate(|inner| match prepared {
            Ok(prepared) => {
                inner.prepared = Some(prepared);
                inner.state = UpdateState::Ready { version };
            }
            Err(error) => {
                tracing::warn!(%error, "desktop update download failed");
                inner.state = UpdateState::Failed {
                    step: UpdateStep::Download,
                };
            }
        });
    }

    async fn download_and_prepare(&self, release: &Release) -> Result<PreparedUpdate, FeedError> {
        let (Some(archive), Some(installer)) = (&release.archive, self.installer().cloned()) else {
            return Err(nsh_updater::Error::Install("Sigo cannot replace itself".into()).into());
        };
        let version = &release.version;
        let path = Feed::new(&self.config)?
            .download(archive, &downloads_dir(&self.config.data_dir), |percent| {
                let _ = self.mutate(|inner| {
                    inner.state = UpdateState::Downloading {
                        version: version.clone(),
                        percent,
                    };
                });
            })
            .await?;
        let _ = self.mutate(|inner| {
            inner.state = UpdateState::Preparing {
                version: version.clone(),
            };
        });
        let prepared = tokio::task::spawn_blocking(move || installer.prepare(&path))
            .await
            .map_err(std::io::Error::other)?;
        Ok(prepared?)
    }

    /// Installs the ready update and restarts Sigo.
    pub async fn install_and_restart(&self, silent: bool) -> Result<(), UpdaterError> {
        let relaunch = if silent {
            Relaunch::Behind
        } else {
            Relaunch::Front
        };
        self.install(silent, relaunch).await
    }

    /// Applies a ready update while the user quits, without starting Sigo again. A failure only
    /// leaves the update for later: it never keeps the user from quitting.
    pub async fn apply_on_quit(&self) {
        match self.install(true, Relaunch::Never).await {
            Ok(()) | Err(UpdaterError::NotReady) => {}
            Err(error) => tracing::warn!(%error, "could not apply the desktop update on quit"),
        }
    }

    async fn install(&self, silent: bool, relaunch: Relaunch) -> Result<(), UpdaterError> {
        // A download may hold the lock for minutes. Then nothing is ready, and nobody waits for it.
        if !matches!(self.snapshot().state, UpdateState::Ready { .. }) {
            return Err(UpdaterError::NotReady);
        }
        let operation = Arc::clone(&self.operation).lock_owned().await;
        let store = self.clone();
        tokio::task::spawn_blocking(move || {
            let _operation = operation;
            store.install_now(silent, relaunch)
        })
        .await
        .map_err(|_| UpdaterError::InstallFailed)?
    }

    fn install_now(&self, silent: bool, relaunch: Relaunch) -> Result<(), UpdaterError> {
        let (prepared, receipt) = {
            let mut inner = self.write()?;
            let (Some(prepared), Some(release)) = (inner.prepared.take(), &inner.release) else {
                return Err(UpdaterError::NotReady);
            };
            let receipt = UpdateHandoffReceipt {
                target_version: release.version.clone(),
                release_notes_url: release.notes_url.clone(),
                route: inner.window.route.clone(),
                active_tab: inner.window.active_tab.clone(),
                window_bounds: inner.window.bounds.clone(),
                silent,
            };
            (prepared, receipt)
        };
        let version = receipt.target_version.clone();
        self.mutate(|inner| {
            inner.state = UpdateState::Restarting {
                version: version.clone(),
            };
        })?;
        let installed = write_handoff_receipt(&self.config.data_dir, &receipt)
            .map_err(nsh_updater::Error::from)
            .and_then(|()| prepared.install(relaunch));
        if let Err(error) = installed {
            tracing::warn!(%error, "could not install the desktop update");
            let _ = fs::remove_file(handoff_path(&self.config.data_dir));
            self.mutate(|inner| {
                inner.failed_version = Some(version);
                inner.state = UpdateState::Failed {
                    step: UpdateStep::Install,
                };
            })?;
            return Err(UpdaterError::InstallFailed);
        }
        if relaunch != Relaunch::Never {
            self.shell_store.request_app_quit();
        }
        Ok(())
    }

    /// Starts the scheduled checks and the installs nobody has to ask for. Does nothing when
    /// updates are disabled or this build has no key to verify them with.
    pub(crate) fn start_background(
        &self,
        runtime: &ShellRuntime,
        power: PowerEventStream,
        attendance: Attendance,
    ) {
        if !self.config.can_check() {
            return;
        }
        let shutdown = runtime.shutdown_token();
        let store = self.clone();
        runtime.spawn_tracked(async move {
            // An earlier run may have ended in the middle of a download or of unpacking it.
            let cleaned = store.clone();
            let clean = move || {
                let _ = fs::remove_dir_all(downloads_dir(&cleaned.config.data_dir));
                cleaned.installer();
            };
            let _ = tokio::task::spawn_blocking(clean).await;
            let work = schedule::run(&store, &attendance, power, startup_check_delay());
            let _ = shutdown.run_until_cancelled(work).await;
        });
    }

    /// Remembers that the user was told about the version in the current state.
    pub fn mark_announced(&self) -> Result<(), UpdaterError> {
        let preferences = {
            let mut inner = self.write()?;
            let Some(version) = announced_version(&inner.state).map(ToOwned::to_owned) else {
                return Ok(());
            };
            inner.preferences.dismissed_version = Some(version);
            inner.preferences.clone()
        };
        self.mutate(|_| {})?;
        write_preferences(&self.config.data_dir, &preferences).map_err(|_| UpdaterError::NotSaved)
    }

    /// Remembers that the user was told that Sigo is updated.
    pub fn clear_just_updated(&self) -> Result<(), UpdaterError> {
        self.mutate(|inner| inner.just_updated = false)
    }

    /// Updates the `autoCheck` preference and persists it (`0600`).
    pub fn set_auto_check_preference(&self, enabled: bool) -> Result<(), UpdaterError> {
        let preferences = {
            let mut inner = self.write()?;
            inner.preferences.auto_check = enabled;
            inner.preferences.clone()
        };
        self.mutate(|_| {})?;
        write_preferences(&self.config.data_dir, &preferences).map_err(|_| UpdaterError::NotSaved)
    }

    /// Opens the notes of the newer version, or of this one right after its update.
    pub fn open_release_notes(&self) -> Result<(), UpdaterError> {
        let url = {
            let inner = self.read()?;
            let newer = inner.release.as_ref().map(|r| &r.notes_url);
            let required = inner.required.as_ref().map(|r| &r.release_notes_url);
            let installed = inner
                .restored_handoff
                .as_ref()
                .map(|r| &r.release_notes_url);
            newer.or(required).or(installed).cloned()
        };
        self.open_url(&url.ok_or(UpdaterError::NotReady)?)
    }

    /// Opens the page where the user gets the newer version by hand.
    pub fn open_download_page(&self) -> Result<(), UpdaterError> {
        let url = {
            let inner = self.read()?;
            let newer = inner.release.as_ref().map(|r| &r.download_url);
            let required = inner.required.as_ref().map(|r| &r.download_url);
            newer.or(required).cloned()
        };
        self.open_url(&url.ok_or(UpdaterError::NotReady)?)
    }

    fn open_download_page_or_log(&self) {
        if let Err(error) = self.open_download_page() {
            tracing::warn!(%error, "could not open the desktop download page");
        }
    }

    fn open_url(&self, url: &str) -> Result<(), UpdaterError> {
        validate_external_url(url).map_err(|_| UpdaterError::InvalidUrl)?;
        self.shell_store
            .dispatch(ShellIntent::OpenExternal {
                url: url.to_owned(),
            })
            .map_err(|_| UpdaterError::PageNotOpened)?;
        #[cfg(not(test))]
        if !self
            .shell_store
            .snapshot()
            .map_err(|_| UpdaterError::StatePoisoned)?
            .automation_active
        {
            crate::account::open_in_os_browser(url).map_err(|_| UpdaterError::PageNotOpened)?;
        }
        Ok(())
    }

    /// Makes the next prepared update fail to install, or work again.
    #[cfg(feature = "automation")]
    pub(crate) fn set_test_install_fails(&self, fails: bool) {
        if let Some(Installer::Recorded { fails: flag, .. }) = self.installer() {
            flag.store(fails, std::sync::atomic::Ordering::Release);
        }
    }

    fn read(&self) -> Result<RwLockReadGuard<'_, Inner>, UpdaterError> {
        self.inner.read().map_err(|_| UpdaterError::StatePoisoned)
    }

    fn write(&self) -> Result<RwLockWriteGuard<'_, Inner>, UpdaterError> {
        self.inner.write().map_err(|_| UpdaterError::StatePoisoned)
    }

    /// Applies `change` and publishes what it changed for the user.
    fn mutate(&self, change: impl FnOnce(&mut Inner)) -> Result<(), UpdaterError> {
        let mut inner = self.write()?;
        change(&mut inner);
        let next = snapshot_of(&self.config, &inner);
        if *self.snapshot_tx.borrow() == next {
            return Ok(());
        }
        // The tray first and under the lock: whoever wakes on the snapshot sees a tray that
        // matches, and two changes cannot reach the tray out of order.
        let item = UpdateItem::new(&next.state, next.required_version.as_deref());
        self.sync_tray_item(item.into_tray_item());
        self.snapshot_tx.send_replace(next);
        Ok(())
    }

    /// Puts the update item right below `Open Sigo`.
    fn sync_tray_item(&self, update: Option<TrayItemProjection>) {
        let _ = self.shell_store.with_tray_mut(|tray| {
            if tray.items.is_empty() {
                tray.items = vec![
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
                ];
            }
            tray.items.retain(|item| item.id != "desktop-update-action");
            if let Some(update) = update {
                let below_open = tray
                    .items
                    .iter()
                    .position(|item| item.id == "open-sigo")
                    .map_or(0, |index| index + 1);
                tray.items.insert(below_open, update);
            }
            tray.labels = tray
                .items
                .iter()
                .filter(|item| item.enabled || item.id == "desktop-update-action")
                .map(|item| item.label.clone())
                .collect();
        });
    }
}

/// The version a notice in the main window is about.
fn announced_version(state: &UpdateState) -> Option<&str> {
    match state {
        UpdateState::Available { version, .. } | UpdateState::Ready { version } => Some(version),
        _ => None,
    }
}

fn snapshot_of(config: &UpdaterConfig, inner: &Inner) -> UpdaterSnapshot {
    let required = inner.required.as_ref().map(|r| r.version.clone());
    let item = UpdateItem::new(&inner.state, required.as_deref());
    UpdaterSnapshot {
        announce: announced_version(&inner.state)
            .is_some_and(|version| inner.preferences.dismissed_version.as_deref() != Some(version)),
        state: inner.state.clone(),
        current_version: config.current_version.clone(),
        required_version: required,
        just_updated: inner.just_updated,
        auto_check: inner.preferences.auto_check,
        disabled: config.disabled,
        menu_label: item.menu_label(),
        menu_enabled: item.enabled() && !config.disabled,
    }
}

impl UpdateWork for UpdaterStore {
    fn now(&self) -> SystemTime {
        SystemTime::now()
    }

    fn last_check(&self) -> Option<SystemTime> {
        self.read().ok()?.last_check
    }

    async fn check(&self) -> bool {
        let before = self.last_check();
        Self::check(self, false).await;
        let state = self.snapshot().state;
        let waits = matches!(state, UpdateState::Ready { .. });
        waits || (self.last_check() != before && !matches!(state, UpdateState::Failed { .. }))
    }

    async fn ready(&self) {
        let mut snapshots = self.subscribe_snapshots();
        // Without automatic updates, a ready update waits for the user or for a quit.
        let ready = |snapshot: &UpdaterSnapshot| {
            snapshot.auto_check && matches!(snapshot.state, UpdateState::Ready { .. })
        };
        if snapshots.wait_for(ready).await.is_err() {
            std::future::pending::<()>().await;
        }
    }

    async fn install(&self, reason: Unattended) {
        let relaunch = match reason {
            Unattended::NoWindow => Relaunch::Hidden,
            Unattended::IdleWindow => Relaunch::Behind,
        };
        if let Err(error) = Self::install(self, true, relaunch).await {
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
