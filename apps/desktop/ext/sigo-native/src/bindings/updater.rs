pub(crate) mod snapshot;

use super::signals::root_signal;
use crate::composition::{CompositionRoot, root};
use crate::{UpdateHandoffReceipt, UpdaterError, UpdaterSnapshot, WindowBounds};
use nsh_core::prelude::{ModuleCx, Signal, module};

/// Native desktop updater bridge exposed to TSX via `import { SigoUpdater } from "sigo-native"`.
#[module]
pub struct SigoUpdater;

#[module]
impl SigoUpdater {
    /// Returns a read-only reactive signal of the desktop updater view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<UpdaterSnapshot> {
        root_signal(|active| {
            (
                active.updater.snapshot().unwrap_or_default(),
                active.updater.subscribe_snapshots(),
            )
        })
    }

    /// Checks the signed R2 feed and minimum-version policy (`manual = true` surfaces redacted errors).
    pub fn check_for_updates(
        manual: bool,
        _cx: &mut ModuleCx,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = updater_root()?;
        active.updater.spawn_check(&active.runtime, manual)
    }

    /// Downloads and verifies the available complete-app archive.
    pub fn download_update(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = updater_root()?;
        active.updater.spawn_download(&active.runtime)
    }

    /// Checks for an update and downloads it for startup recovery.
    pub fn check_and_download(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = updater_root()?;
        active.updater.spawn_check_and_download(&active.runtime)
    }

    /// Persists the `0600` handoff receipt, applies the verified update, and restarts Sigo.
    pub async fn install_and_restart() -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?.updater.install_and_restart(false).await
    }

    /// Persists dismissal of the current optional update prompt (`0600` preferences).
    pub async fn dismiss_update_prompt() -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?.updater.dismiss_update_prompt().await
    }

    /// Updates and persists the automatic update check/download preference (`0600` preferences).
    pub async fn set_auto_check_preference(enabled: bool) -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?
            .updater
            .set_auto_check_preference(enabled)
            .await
    }

    /// Opens the validated release notes URL in the system browser.
    pub fn open_release_notes(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?.updater.open_release_notes()
    }

    /// Opens the validated manual download URL in the system browser.
    pub fn open_download_url(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?.updater.open_download_url()
    }

    /// Reports the route, Tab and window placement that an update restart brings back.
    pub fn record_window_context(
        route: String,
        active_tab: String,
        window_bounds: WindowBounds,
    ) -> Result<(), UpdaterError> {
        let active = updater_root()?;
        active
            .updater
            .record_window_context(route, active_tab, Some(window_bounds))
    }

    /// Returns what the update restart that led to this launch asked to bring back.
    pub fn restored_handoff() -> Result<Option<UpdateHandoffReceipt>, UpdaterError> {
        updater_root()?.updater.restored_handoff()
    }

    /// Dismisses the one-time "Updated to `<version>`" completion banner.
    pub fn clear_update_complete(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        updater_root()?.updater.clear_update_complete()
    }
}

fn updater_root() -> Result<&'static CompositionRoot, UpdaterError> {
    root().map_err(|_| UpdaterError::StatePoisoned)
}
