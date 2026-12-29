pub(crate) mod snapshot;

use super::signals::mapped_signal;
use crate::composition::root;
use crate::{UpdaterError, UpdaterStore};
use nsh_core::prelude::{ModuleCx, Signal, module};
use snapshot::{UpdateHandoffReceipt, UpdaterSnapshot, WindowBounds};

/// Native desktop updater bridge exposed to TSX via `import { SigoUpdater } from "sigo-native"`.
/// Every change shows in the snapshot signal, so the calls return nothing.
#[module]
pub struct SigoUpdater;

#[module]
impl SigoUpdater {
    /// Returns a read-only reactive signal of the desktop updater view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<UpdaterSnapshot> {
        mapped_signal(|active| active.updater.subscribe_snapshots())
    }

    /// Checks the signed feed because the user asked to.
    pub async fn check_for_updates() -> Result<(), UpdaterError> {
        updater()?.check_now().await
    }

    /// Downloads the newest version, after a check when none is known, or opens its page when Sigo
    /// cannot replace itself.
    pub async fn update_now() -> Result<(), UpdaterError> {
        updater()?.update_now().await
    }

    /// Installs the ready update and restarts Sigo, once every change is synced.
    pub async fn install_and_restart() -> Result<(), UpdaterError> {
        updater()?.install_and_restart(false).await
    }

    /// Installs the ready update and restarts Sigo, whatever is not synced yet.
    pub async fn install_anyway() -> Result<(), UpdaterError> {
        updater()?.install_anyway().await
    }

    /// Remembers that the user was told about the version in the current state.
    pub async fn mark_announced() -> Result<(), UpdaterError> {
        updater()?.mark_announced().await
    }

    /// Updates and persists the automatic update check/download preference (`0600` preferences).
    pub async fn set_auto_check_preference(enabled: bool) -> Result<(), UpdaterError> {
        updater()?.set_auto_check_preference(enabled).await
    }

    /// Opens the validated release notes URL in the system browser.
    pub async fn open_release_notes() -> Result<(), UpdaterError> {
        updater()?.open_release_notes().await
    }

    /// Opens the validated manual download URL in the system browser.
    pub async fn open_download_page() -> Result<(), UpdaterError> {
        updater()?.open_download_page().await
    }

    /// Reports the route, Tab and window placement that an update restart brings back.
    pub async fn record_window_context(
        route: String,
        active_tab: String,
        window_bounds: WindowBounds,
    ) -> Result<(), UpdaterError> {
        updater()?
            .record_window_context(route, active_tab, Some(window_bounds.into()))
            .await
    }

    /// Returns what the update restart that led to this launch asked to bring back.
    pub fn restored_handoff() -> Result<Option<UpdateHandoffReceipt>, UpdaterError> {
        Ok(updater()?.restored_handoff().map(Into::into))
    }

    /// Remembers that the user was told that Sigo is updated.
    pub async fn clear_just_updated() -> Result<(), UpdaterError> {
        updater()?.clear_just_updated().await
    }
}

fn updater() -> Result<UpdaterStore, UpdaterError> {
    root()
        .map(|active| active.updater.clone())
        .map_err(|_| UpdaterError::Stopped)
}
