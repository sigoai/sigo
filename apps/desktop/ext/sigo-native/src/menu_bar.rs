//! Menu-bar / tray projection (`DF-06`): the rows of `DeskComputerTray.dc.html` for the service
//! state and the account, written into the `ShellStore` for TSX and the automation seam.

use crate::bindings::shell::snapshot::TrayItemAction;
use crate::host_service::HostService;
use crate::menu_probe::MenuItemId;
use crate::state::{ShellError, ShellStore, TrayItemProjection, TraySnapshot, tray_action};
use sigo_shell_client::tray::{self, TrayAction, TrayStatus};

pub(crate) use sigo_shell_client::tray::TrayCommand;

/// Coordinates menu-bar tray items.
#[derive(Clone)]
pub struct MenuBarController {
    shell_store: ShellStore,
}

fn status(service: &HostService) -> TrayStatus {
    match service {
        HostService::Loading | HostService::Starting => TrayStatus::Starting,
        HostService::Updating => TrayStatus::Updating,
        HostService::TurnedOff => TrayStatus::TurnedOff,
        HostService::StartFailed { .. } => TrayStatus::StartFailed,
        HostService::UpdateFailed {
            terminals_open: false,
            ..
        } => TrayStatus::UpdateFailed,
        HostService::Blocked {
            terminals_open: false,
        } => TrayStatus::Blocked,
        HostService::UpdateDesktop => TrayStatus::UpdateDesktop,
        HostService::Unreachable { .. } => TrayStatus::Unreachable,
        HostService::Running | HostService::UpdateFailed { .. } | HostService::Blocked { .. } => {
            TrayStatus::Running
        }
    }
}

impl From<tray::TrayRow> for TrayItemProjection {
    fn from(row: tray::TrayRow) -> Self {
        let action = match row.action {
            TrayAction::None => tray_action::NONE,
            TrayAction::OpenWindow => tray_action::OPEN_WINDOW,
            TrayAction::TurnOff => tray_action::TURN_OFF,
            TrayAction::TurnOn => tray_action::TURN_ON,
            TrayAction::Reconnect => tray_action::RECONNECT,
            TrayAction::SignIn => tray_action::SIGN_IN,
            TrayAction::NewAgent => tray_action::NEW_AGENT,
            TrayAction::Quit => tray_action::QUIT,
        };
        Self {
            id: MenuItemId::from_static(row.id).into(),
            label: row.label.to_owned(),
            enabled: action != TrayItemAction::None,
            action,
        }
    }
}

impl MenuBarController {
    #[must_use]
    pub fn new(shell_store: ShellStore) -> Self {
        Self { shell_store }
    }

    /// Recomputes the menu and writes it into `ShellStore`.
    pub fn sync_tray(
        &self,
        service: &HostService,
        signed_in: bool,
        reached: bool,
    ) -> Result<TraySnapshot, ShellError> {
        let menu = tray::project(status(service), signed_in, reached);
        let mut items: Vec<TrayItemProjection> = menu.rows.into_iter().map(Into::into).collect();
        self.shell_store.with_tray_mut(|tray| {
            // Preserve any active updater tray item right after "Open Sigo" so periodic daemon
            // status ticks never erase update actions (`DP-121`).
            if let Some(update_item) = tray
                .items
                .iter()
                .find(|item| item.id.as_str() == "desktop-update-action")
                .cloned()
            {
                let insert_at = items
                    .iter()
                    .position(|item| item.id.as_str() == "open-sigo")
                    .map_or(items.len(), |idx| idx + 1);
                items.insert(insert_at, update_item);
            }
            let labels: Vec<String> = items
                .iter()
                .filter(|item| item.enabled || item.id.as_str() == "desktop-update-action")
                .map(|item| item.label.clone())
                .collect();
            menu.status.clone_into(&mut tray.status);
            tray.dimmed = !service.opens_workbench();
            tray.labels = labels;
            tray.items = items;
        })
    }

    /// Records a tray item click into `ShellStore` hooks (`DF-06`).
    pub fn record_click(&self, id: &MenuItemId) -> Result<(), ShellError> {
        self.shell_store.with_tray_mut(|tray| {
            tray.clicked_ids.push(id.clone().into());
        })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_icon_is_dimmed_while_the_terminals_of_this_computer_are_off() {
        let store = ShellStore::new();
        assert!(store.tray_projection().dimmed);
        let menu = MenuBarController::new(store.clone());
        for (service, dimmed) in [
            (HostService::Running, false),
            (HostService::Updating, true),
            (
                HostService::Blocked {
                    terminals_open: true,
                },
                false,
            ),
            (HostService::TurnedOff, true),
        ] {
            menu.sync_tray(&service, true, true).unwrap();
            assert_eq!(store.tray_projection().dimmed, dimmed, "{service:?}");
        }
    }

    #[test]
    fn tray_projection_publishes_only_displayed_status_or_action_changes() {
        let store = ShellStore::new();
        let menu = MenuBarController::new(store.clone());
        let mut rx = store.subscribe_tray_projection();

        menu.sync_tray(&HostService::Running, false, false).unwrap();
        assert!(rx.has_changed().unwrap());
        rx.mark_unchanged();
        menu.sync_tray(&HostService::Running, false, false).unwrap();
        assert!(!rx.has_changed().unwrap());

        // Click diagnostics live in the automation probe, not in the displayed projection.
        menu.record_click(&"open-sigo".parse().unwrap()).unwrap();
        assert!(!rx.has_changed().unwrap());
        assert_eq!(
            store
                .with_hooks(|hooks| hooks.tray.clicked_ids.clone())
                .unwrap(),
            vec![MenuItemId::from_static("open-sigo").into()]
        );

        menu.sync_tray(&HostService::Running, true, true).unwrap();
        assert!(rx.has_changed().unwrap());
        assert_eq!(rx.borrow_and_update().status, "Online");
    }
}
