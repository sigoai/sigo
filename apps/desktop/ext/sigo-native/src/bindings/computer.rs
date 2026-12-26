use super::run;
pub(crate) mod snapshot;

use super::signals::{root_signal, watch_signal};
use crate::binding_id::JsId;
use crate::composition::{ensure_lifecycle_bridge, root};
use crate::{
    ComputerController, ComputerSnapshot, CoreLogEntryVm, InstallCommandOutcome, ShellError,
    TrayProjection, core_log, menu_probe,
};
use nsh_core::prelude::{ModuleCx, Signal, module, signal};

/// Native desktop `This computer` bridge exposed to TSX via `import { SigoComputer } from "sigo-native"`.
#[module]
pub struct SigoComputer;

#[module]
impl SigoComputer {
    /// Returns a read-only reactive signal of the Host daemon service & core-health snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ComputerSnapshot> {
        root_signal(|active| (active.computer.snapshot(), active.computer.subscribe()))
    }

    /// Refreshes the current local service diagnostics when opening This computer.
    pub fn refresh(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        change_computer(|computer| async move {
            let _ = computer.sync_from_environment().await;
        })
    }

    /// Retries the local `herdr-core` at once.
    pub fn retry(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        change_computer(|computer| async move {
            let _ = computer.retry_core_connection().await;
        })
    }

    /// `Turn off on this computer`: the service stops until `turn_on` (`DP-007`).
    pub fn turn_off(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        change_computer(|computer| async move { drop(computer.turn_off().await) })
    }

    /// `Turn on` (`DP-007`).
    pub fn turn_on(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        change_computer(|computer| async move { drop(computer.turn_on().await) })
    }

    /// `Try again` after the service could not start or update.
    pub fn try_again(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        change_computer(|computer| async move { drop(computer.try_service_again().await) })
    }

    /// `Reconnect`, when the other devices lost this computer.
    pub fn reconnect(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        change_computer(|computer| async move { drop(computer.reconnect_service().await) })
    }

    /// Whether the app ships a runtime for the command of `install_sigo_command`.
    pub fn can_install_sigo_command() -> bool {
        root().is_ok_and(|active| active.computer.can_install_sigo_command())
    }

    /// Installs `~/.local/bin/sigo`, which runs the installed runtime.
    pub async fn install_sigo_command() -> Result<InstallCommandOutcome, ShellError> {
        run(|active| active.computer.install_sigo_command()).await
    }

    /// Uninstalls the service and disables launch-at-login (`DP-007`).
    pub fn remove_sigo(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        change_computer(|computer| async move { drop(computer.remove_sigo().await) })
    }

    /// Toggles "Start in the background at login" explicitly (`DP-020`).
    pub async fn set_open_at_login(enabled: bool) -> Result<ComputerSnapshot, ShellError> {
        run(|active| active.computer.set_login_item_manual(enabled)).await?
    }

    /// Opens Login Items in System Settings, where the user allows or removes Sigo.
    pub fn open_login_items_settings(_cx: &mut ModuleCx) -> Result<(), ShellError> {
        root()?.computer.login_item().open_system_settings();
        Ok(())
    }

    /// Switches the selected local `herdr-core` socket (`DP-010`).
    pub async fn select_core(socket: String) -> Result<ComputerSnapshot, ShellError> {
        root()?.select_core(socket).await
    }

    /// Reads the Host daemon's connection log, oldest entry first.
    pub async fn core_log() -> Result<Vec<CoreLogEntryVm>, ShellError> {
        let entries = run(|active| active.computer.get_core_log()).await??;
        Ok(core_log::core_log_entries(entries))
    }

    /// Returns a read-only latest-value signal of the displayed tray menu projection (`DF-06`, SIGO-1143).
    pub fn tray_projection(_cx: &mut ModuleCx) -> Signal<TrayProjection> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                let mut rx = active.store.subscribe_tray_projection();
                let initial = rx.borrow_and_update().clone();
                watch_signal(initial, rx)
            }
            Err(_) => signal(TrayProjection::default()),
        }
    }

    /// Dispatches a tray item click (`open-sigo`, `turn-off`, `turn-on`, `reconnect`, `quit-sigo`).
    pub async fn click_tray_item(item: JsId<menu_probe::MenuItemId>) -> Result<(), ShellError> {
        let _ = run(|active| async move { active.computer.click_tray_item(item.as_ref()).await })
            .await??;
        Ok(())
    }

    /// Quits Desktop; the service keeps running (`DP-016`).
    pub async fn request_quit() -> Result<(), ShellError> {
        run(|active| active.computer.request_quit()).await
    }
}

/// Starts a change of the service, which TSX follows in the snapshot signal.
fn change_computer<F>(
    change: impl FnOnce(ComputerController) -> F,
) -> Result<ComputerSnapshot, ShellError>
where
    F: Future<Output = ()> + Send + 'static,
{
    let active = root()?;
    active
        .runtime
        .spawn_tracked(change(active.computer.clone()));
    Ok(active.computer.snapshot())
}
