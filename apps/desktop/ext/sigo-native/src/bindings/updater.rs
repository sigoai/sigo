pub(crate) mod snapshot;

use super::signals::mapped_signal;
use crate::UpdaterError;
use crate::composition::{CompositionRoot, root};
use nsh_core::prelude::{ModuleCx, Signal, module};
use snapshot::{UpdateHandoffReceipt, UpdaterSnapshot, WindowBounds};

/// Native desktop updater bridge exposed to TSX via `import { SigoUpdater } from "sigo-native"`.
#[module]
pub struct SigoUpdater;

#[module]
impl SigoUpdater {
    /// Returns a read-only reactive signal of the desktop updater view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<UpdaterSnapshot> {
        mapped_signal(|active| active.updater.subscribe_snapshots())
    }

    /// Checks the signed R2 feed and minimum-version policy (`manual = true` surfaces redacted errors).
    pub async fn check_for_updates(manual: bool) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = updater_root()?;
        active.updater.start_check(manual).await.map(Into::into)
    }

    /// Downloads and verifies the available complete-app archive.
    pub async fn download_update() -> Result<UpdaterSnapshot, UpdaterError> {
        let active = updater_root()?;
        active.updater.start_download().await.map(Into::into)
    }

    /// Checks for an update and downloads it for startup recovery.
    pub async fn check_and_download() -> Result<UpdaterSnapshot, UpdaterError> {
        let active = updater_root()?;
        active
            .updater
            .start_check_and_download()
            .await
            .map(Into::into)
    }

    /// Persists the `0600` handoff receipt, applies the verified update, and restarts Sigo.
    pub async fn install_and_restart() -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?
            .updater
            .install_and_restart(false)
            .await
            .map(Into::into)
    }

    /// Persists dismissal of the current optional update prompt (`0600` preferences).
    pub async fn dismiss_update_prompt() -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?
            .updater
            .dismiss_update_prompt()
            .await
            .map(Into::into)
    }

    /// Updates and persists the automatic update check/download preference (`0600` preferences).
    pub async fn set_auto_check_preference(enabled: bool) -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?
            .updater
            .set_auto_check_preference(enabled)
            .await
            .map(Into::into)
    }

    /// Opens the validated release notes URL in the system browser.
    pub async fn open_release_notes() -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?
            .updater
            .open_release_notes()
            .await
            .map(Into::into)
    }

    /// Opens the validated manual download URL in the system browser.
    pub async fn open_download_url() -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?
            .updater
            .open_download_url()
            .await
            .map(Into::into)
    }

    /// Reports the route, Tab and window placement that an update restart brings back.
    pub async fn record_window_context(
        route: String,
        active_tab: String,
        window_bounds: WindowBounds,
    ) -> Result<(), UpdaterError> {
        let active = updater_root()?;
        active
            .updater
            .record_window_context(route, active_tab, Some(window_bounds.into()))
            .await
    }

    /// Returns what the update restart that led to this launch asked to bring back.
    pub fn restored_handoff() -> Result<Option<UpdateHandoffReceipt>, UpdaterError> {
        updater_root()?
            .updater
            .restored_handoff()
            .map(|receipt| receipt.map(Into::into))
    }

    /// Dismisses the one-time "Updated to `<version>`" completion banner.
    pub async fn clear_update_complete() -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?
            .updater
            .clear_update_complete()
            .await
            .map(Into::into)
    }
}

fn updater_root() -> Result<std::sync::Arc<CompositionRoot>, UpdaterError> {
    root().map_err(|_| UpdaterError::Stopped)
}
