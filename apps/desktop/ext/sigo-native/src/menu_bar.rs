//! Menu-bar / tray projection (`DF-06`): the rows of `DeskComputerTray.dc.html` for the service
//! state and the account, written into the `ShellStore` for TSX and the automation seam.

use crate::bindings::shell::snapshot::TrayItemAction;
use crate::host_service::HostService;
use nsh_core::prelude::PropEnum;
use crate::menu_probe::MenuItemId;
use crate::state::{ShellError, ShellStore, TrayItemProjection, TraySnapshot, tray_action};

/// A row that Rust runs by itself. TSX runs the others, which open something in the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TrayCommand {
    Open,
    TurnOff,
    TurnOn,
    Reconnect,
    Quit,
}

impl TrayCommand {
    pub(crate) fn parse(selection: &MenuItemId) -> Option<Self> {
        Some(match selection.as_ref() {
            "Open Sigo" | "open-sigo" => Self::Open,
            "Turn off on this computer" | "turn-off" => Self::TurnOff,
            "Turn on" | "turn-on" => Self::TurnOn,
            "Reconnect" | "reconnect" => Self::Reconnect,
            "Quit Sigo" | "quit-sigo" => Self::Quit,
            _ => return None,
        })
    }
}

/// Coordinates menu-bar tray items.
#[derive(Clone)]
pub struct MenuBarController {
    shell_store: ShellStore,
}

fn item(id: &'static str, label: &str, action: TrayItemAction) -> TrayItemProjection {
    TrayItemProjection {
        id: MenuItemId::from_static(id).into(),
        label: label.to_owned(),
        enabled: action != tray_action::NONE,
        action,
    }
}

/// The first line, and the one step that belongs to it.
fn head(
    service: &HostService,
    signed_in: bool,
) -> (&'static str, Option<(&'static str, TrayItemAction)>) {
    match service {
        HostService::Loading | HostService::Starting => ("Starting\u{2026}", None),
        HostService::Updating => ("Updating\u{2026}", None),
        HostService::TurnedOff => (
            "Sigo is turned off on this computer",
            Some(("Turn on", tray_action::TURN_ON)),
        ),
        HostService::StartFailed { .. } => ("Sigo could not start on this computer", None),
        HostService::UpdateFailed {
            terminals_open: false,
            ..
        } => ("Sigo could not finish its update", None),
        HostService::Blocked {
            terminals_open: false,
        } => ("Allow Sigo to run in the background", None),
        HostService::UpdateDesktop => ("Update Sigo to open your terminals", None),
        HostService::Unreachable { .. } if signed_in => (
            "Your phone cannot reach it",
            Some(("Reconnect", tray_action::RECONNECT)),
        ),
        HostService::Running
        | HostService::Unreachable { .. }
        | HostService::UpdateFailed { .. }
        | HostService::Blocked { .. } => {
            if signed_in {
                ("Online", None)
            } else {
                (
                    "Sign in to reach it from your phone",
                    Some(("Sign in\u{2026}", tray_action::SIGN_IN)),
                )
            }
        }
    }
}

/// The rows of the menu. `reached` tells whether the other devices reach this computer now.
fn rows(service: &HostService, signed_in: bool, reached: bool) -> Vec<TrayItemProjection> {
    let separator = || item("separator", "---", tray_action::NONE);
    let (status, step) = head(service, signed_in);
    let mut rows = vec![item("status", status, tray_action::NONE)];
    rows.extend(step.map(|(label, action)| item(action.js_name(), label, action)));
    rows.extend([
        separator(),
        item("open-sigo", "Open Sigo", tray_action::OPEN_WINDOW),
    ]);
    if *service != HostService::TurnedOff {
        rows.push(item("new-agent", "New agent", tray_action::NEW_AGENT));
    }
    rows.push(separator());
    if service.opens_workbench() {
        rows.push(item(
            "turn-off",
            "Turn off on this computer",
            tray_action::TURN_OFF,
        ));
    }
    let stays_online = service.opens_workbench() && signed_in && reached;
    rows.push(item(
        "quit-sigo",
        if stays_online {
            "Quit Sigo (Stays online)"
        } else {
            "Quit Sigo"
        },
        tray_action::QUIT,
    ));
    rows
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
        let mut items = rows(service, signed_in, reached);
        let (status, _) = head(service, signed_in);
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
            status.clone_into(&mut tray.status);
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

    fn labels(service: &HostService, signed_in: bool, reached: bool) -> Vec<String> {
        rows(service, signed_in, reached)
            .into_iter()
            .map(|row| row.label)
            .collect()
    }

    #[test]
    fn every_state_has_the_rows_of_its_board() {
        assert_eq!(
            labels(&HostService::TurnedOff, true, true),
            [
                "Sigo is turned off on this computer",
                "Turn on",
                "---",
                "Open Sigo",
                "---",
                "Quit Sigo"
            ]
        );
        for (service, head) in [
            (HostService::Starting, "Starting\u{2026}"),
            (HostService::Updating, "Updating\u{2026}"),
        ] {
            assert_eq!(
                labels(&service, true, true),
                [head, "---", "Open Sigo", "New agent", "---", "Quit Sigo"]
            );
        }
        assert_eq!(
            labels(&HostService::Unreachable { lost_at_ms: 1 }, true, false),
            [
                "Your phone cannot reach it",
                "Reconnect",
                "---",
                "Open Sigo",
                "New agent",
                "---",
                "Turn off on this computer",
                "Quit Sigo"
            ]
        );
        assert_eq!(
            labels(&HostService::Running, false, false)[..2],
            ["Sign in to reach it from your phone", "Sign in\u{2026}"]
        );
    }

    #[test]
    fn every_enabled_row_has_somebody_who_runs_it() {
        let lost = HostService::Unreachable { lost_at_ms: 1 };
        for (service, signed_in) in [
            (HostService::Running, false),
            (HostService::Running, true),
            (HostService::TurnedOff, true),
            (lost, true),
        ] {
            for row in rows(&service, signed_in, true) {
                let of_tsx = [tray_action::NEW_AGENT, tray_action::SIGN_IN];
                assert!(
                    !row.enabled
                        || of_tsx.contains(&row.action)
                        || TrayCommand::parse(row.id.as_ref()).is_some(),
                    "nothing runs {}",
                    row.id.as_str()
                );
            }
        }
    }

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
    fn quit_says_stays_online_only_while_other_devices_reach_this_computer() {
        let quit = |service, signed_in, reached| {
            labels(&service, signed_in, reached)
                .pop()
                .expect("quit row")
        };
        assert_eq!(
            quit(HostService::Running, true, true),
            "Quit Sigo (Stays online)"
        );
        assert_eq!(quit(HostService::Running, true, false), "Quit Sigo");
        assert_eq!(quit(HostService::Running, false, true), "Quit Sigo");
        assert_eq!(quit(HostService::TurnedOff, true, true), "Quit Sigo");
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
