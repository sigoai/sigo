//! Menu-bar / tray projection (`DF-06`) and quit confirmation guard (`DF-05` / `DF-08`).
//!
//! Projects canonical `DeskComputerTray.dc.html` status lines and menu items from live daemon
//! ownership and account state, synchronizes them into `ShellStore` hooks for the automation seam,
//! and enforces quit-confirmation rules (`DP-007`, `DP-016`, `DP-017`, `DP-022`).

use std::sync::{Arc, RwLock};

use sigo_environment_client::{
    ComputerServicePhase, DaemonHolder, QuitPolicy, evaluate_quit_policy, project_tray_status,
};

use crate::state::{
    QuitDialogRecord, ShellError, ShellStore, TrayItemProjection, TraySnapshot, tray_action,
};

/// Result of attempting to quit Sigo via menu bar, Cmd+Q, or `app.quit`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QuitOutcome {
    /// Proceed with graceful shutdown; `stop_managed_daemon` is `true` only for Desktop-hosted
    /// daemons (never stops external CLI daemons or OS user services).
    Proceed { stop_managed_daemon: bool },
    /// Quit was blocked by user cancellation or a pending confirmation dialog.
    Cancelled { dialog_id: u64, message: String },
}

#[derive(Debug, Default)]
struct MenuBarInner {
    default_quit_answer: Option<String>,
    local_only: bool,
}

/// Coordinates menu-bar tray items and quit confirmation policy.
#[derive(Clone)]
pub struct MenuBarController {
    inner: Arc<RwLock<MenuBarInner>>,
    shell_store: ShellStore,
}

impl MenuBarController {
    #[must_use]
    pub fn new(shell_store: ShellStore) -> Self {
        Self {
            inner: Arc::new(RwLock::new(MenuBarInner::default())),
            shell_store,
        }
    }

    /// Configures a pre-answered quit dialog response (`"quit"` or `"cancel"`) for `DF-05` tests.
    pub fn set_default_quit_answer(&self, answer: Option<String>) {
        self.inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .default_quit_answer = answer;
    }

    /// Sets whether this computer is in Local-only mode (reflected in tray status line).
    pub fn set_local_only(&self, local_only: bool) {
        self.inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .local_only = local_only;
    }

    /// Recomputes canonical `DeskComputerTray.dc.html` menu items and writes them into `ShellStore`.
    pub fn sync_tray(
        &self,
        holder: DaemonHolder,
        phase: ComputerServicePhase,
        signed_in: bool,
    ) -> Result<TraySnapshot, ShellError> {
        let local_only = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .local_only;
        let projection = project_tray_status(holder, phase, signed_in, local_only);

        let mut items = vec![
            TrayItemProjection {
                id: String::from("status"),
                label: projection.status_line.to_owned(),
                enabled: false,
                action: String::from(tray_action::NONE),
            },
            TrayItemProjection {
                id: String::from("open-sigo"),
                label: String::from("Open Sigo"),
                enabled: true,
                action: String::from(tray_action::OPEN_WINDOW),
            },
        ];
        if let Some(action) = projection.action_label {
            let (id, action_key) = if action == "Go offline" {
                ("go-offline", tray_action::GO_OFFLINE)
            } else {
                ("go-online", tray_action::GO_ONLINE)
            };
            items.push(TrayItemProjection {
                id: id.to_owned(),
                label: action.to_owned(),
                enabled: true,
                action: String::from(action_key),
            });
        }
        items.push(TrayItemProjection {
            id: String::from("separator"),
            label: String::from("---"),
            enabled: false,
            action: String::from(tray_action::NONE),
        });
        items.push(TrayItemProjection {
            id: String::from("quit-sigo"),
            label: String::from("Quit Sigo"),
            enabled: true,
            action: String::from(tray_action::QUIT),
        });

        self.shell_store.with_tray_mut(|tray| {
            // Preserve any active updater tray item right after "Open Sigo" so periodic daemon
            // status ticks never erase update actions (`DP-121`).
            if let Some(update_item) = tray
                .items
                .iter()
                .find(|item| item.id == "desktop-update-action")
                .cloned()
            {
                let insert_at = items
                    .iter()
                    .position(|item| item.id == "open-sigo")
                    .map_or(items.len(), |idx| idx + 1);
                items.insert(insert_at, update_item);
            }
            let labels: Vec<String> = items
                .iter()
                .filter(|item| item.enabled || item.id == "desktop-update-action")
                .map(|item| item.label.clone())
                .collect();
            projection.status_line.clone_into(&mut tray.status);
            tray.labels = labels;
            tray.items = items;
        })
    }

    /// Evaluates quit confirmation policy (`DF-05` / `DP-016` / `DP-017`).
    ///
    /// When `force` is `true` (test teardown `DF-08`), skips confirmation and stops any
    /// Desktop-managed daemon cleanly.
    pub fn evaluate_quit(
        &self,
        holder: DaemonHolder,
        phase: ComputerServicePhase,
        signed_in: bool,
        force: bool,
    ) -> Result<QuitOutcome, ShellError> {
        if force {
            return Ok(QuitOutcome::Proceed {
                stop_managed_daemon: holder.is_desktop_managed(),
            });
        }
        match evaluate_quit_policy(holder, signed_in, phase) {
            QuitPolicy::AllowImmediate {
                stop_managed_daemon,
            } => Ok(QuitOutcome::Proceed {
                stop_managed_daemon,
            }),
            QuitPolicy::RequireConfirmation { message } => {
                let configured = self
                    .inner
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .default_quit_answer
                    .clone();
                let dialog_id = self.shell_store.with_hooks_mut(|hooks| {
                    hooks.next_quit_dialog_id = hooks.next_quit_dialog_id.saturating_add(1);
                    let id = hooks.next_quit_dialog_id;
                    hooks.quit_dialogs.push(QuitDialogRecord {
                        id,
                        reason: message.to_owned(),
                        answer: configured.clone(),
                    });
                    id
                })?;
                if configured.as_deref() == Some("quit") {
                    Ok(QuitOutcome::Proceed {
                        stop_managed_daemon: true,
                    })
                } else {
                    Ok(QuitOutcome::Cancelled {
                        dialog_id,
                        message: message.to_owned(),
                    })
                }
            }
        }
    }

    /// Records a tray item click into `ShellStore` hooks (`DF-06`).
    pub fn record_click(&self, id: &str) -> Result<(), ShellError> {
        self.shell_store.with_tray_mut(|tray| {
            tray.clicked_ids.push(id.to_owned());
        })?;
        Ok(())
    }

    /// Returns whether a pre-configured `DF-05` test auto-answer is active.
    #[must_use]
    pub fn has_default_quit_answer(&self) -> bool {
        self.inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .default_quit_answer
            .is_some()
    }

    /// Records the user's decision from a native `AlertDialog` quit sheet (`DF-05`, SIGO-1119).
    pub fn resolve_quit_dialog(
        &self,
        dialog_id: u64,
        confirmed: bool,
    ) -> Result<QuitOutcome, ShellError> {
        let answer_label = if confirmed { "quit" } else { "cancel" };
        let message = self.shell_store.with_hooks_mut(|hooks| {
            if let Some(record) = hooks
                .quit_dialogs
                .iter_mut()
                .rev()
                .find(|entry| entry.id == dialog_id)
            {
                record.answer = Some(answer_label.to_owned());
                record.reason.clone()
            } else {
                String::from("Quit Sigo")
            }
        })?;
        if confirmed {
            Ok(QuitOutcome::Proceed {
                stop_managed_daemon: true,
            })
        } else {
            Ok(QuitOutcome::Cancelled { dialog_id, message })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_projects_signed_out_online_and_cli_holder_labels() {
        let store = ShellStore::new();
        let menu = MenuBarController::new(store);

        let signed_out = menu
            .sync_tray(
                DaemonHolder::DesktopManaged { pid: 10 },
                ComputerServicePhase::Running,
                false,
            )
            .unwrap();
        assert_eq!(signed_out.status, "Signed out");
        assert_eq!(signed_out.labels, vec!["Open Sigo", "Quit Sigo"]);

        let online = menu
            .sync_tray(
                DaemonHolder::DesktopManaged { pid: 10 },
                ComputerServicePhase::Running,
                true,
            )
            .unwrap();
        assert_eq!(online.status, "Online");
        assert_eq!(online.labels, vec!["Open Sigo", "Go offline", "Quit Sigo"]);

        let cli = menu
            .sync_tray(
                DaemonHolder::ExternalCli { pid: 20 },
                ComputerServicePhase::Running,
                true,
            )
            .unwrap();
        assert_eq!(cli.status, "Computer service running via CLI");
    }

    #[test]
    fn quit_guard_confirms_only_for_online_desktop_managed_daemon() {
        let store = ShellStore::new();
        let menu = MenuBarController::new(store.clone());

        // Online + Desktop-managed with cancel answer -> blocked and recorded.
        menu.set_default_quit_answer(Some(String::from("cancel")));
        let res = menu
            .evaluate_quit(
                DaemonHolder::DesktopManaged { pid: 10 },
                ComputerServicePhase::Running,
                true,
                false,
            )
            .unwrap();
        assert!(matches!(res, QuitOutcome::Cancelled { .. }));
        let dialogs = store.with_hooks(|h| h.quit_dialogs.clone()).unwrap();
        assert_eq!(dialogs.len(), 1);
        assert!(
            dialogs[0]
                .reason
                .contains("Your phone will not be able to connect")
        );

        // Confirming with "quit" proceeds and stops managed daemon.
        menu.set_default_quit_answer(Some(String::from("quit")));
        let ok = menu
            .evaluate_quit(
                DaemonHolder::DesktopManaged { pid: 10 },
                ComputerServicePhase::Running,
                true,
                false,
            )
            .unwrap();
        assert_eq!(
            ok,
            QuitOutcome::Proceed {
                stop_managed_daemon: true
            }
        );

        // External CLI holder skips confirmation and never stops external daemon.
        let cli_quit = menu
            .evaluate_quit(
                DaemonHolder::ExternalCli { pid: 20 },
                ComputerServicePhase::Running,
                true,
                false,
            )
            .unwrap();
        assert_eq!(
            cli_quit,
            QuitOutcome::Proceed {
                stop_managed_daemon: false
            }
        );
    }

    #[test]
    fn tray_projection_publishes_only_displayed_status_or_action_changes() {
        let store = ShellStore::new();
        let menu = MenuBarController::new(store.clone());
        let mut rx = store.subscribe_tray_projection();

        menu.sync_tray(
            DaemonHolder::DesktopManaged { pid: 10 },
            ComputerServicePhase::Running,
            false,
        )
        .unwrap();
        assert!(rx.has_changed().unwrap());
        let signed_out = rx.borrow_and_update().clone();
        assert_eq!(signed_out.status, "Signed out");
        assert_eq!(
            signed_out
                .items
                .iter()
                .map(|item| (item.id.as_str(), item.action.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("status", "none"),
                ("open-sigo", "open-window"),
                ("separator", "none"),
                ("quit-sigo", "quit"),
            ]
        );

        menu.sync_tray(
            DaemonHolder::DesktopManaged { pid: 10 },
            ComputerServicePhase::Running,
            false,
        )
        .unwrap();
        assert!(!rx.has_changed().unwrap());

        // Click diagnostics live in the automation probe, not in the displayed projection.
        menu.record_click("open-sigo").unwrap();
        assert!(!rx.has_changed().unwrap());
        assert_eq!(
            store
                .with_hooks(|hooks| hooks.tray.clicked_ids.clone())
                .unwrap(),
            vec![String::from("open-sigo")]
        );

        menu.sync_tray(
            DaemonHolder::DesktopManaged { pid: 10 },
            ComputerServicePhase::Running,
            true,
        )
        .unwrap();
        assert!(rx.has_changed().unwrap());
        let online = rx.borrow_and_update().clone();
        assert_eq!(online.status, "Online");
        assert_eq!(
            online
                .items
                .iter()
                .map(|item| (item.id.as_str(), item.action.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("status", "none"),
                ("open-sigo", "open-window"),
                ("go-offline", "go-offline"),
                ("separator", "none"),
                ("quit-sigo", "quit"),
            ]
        );
        assert!(!rx.has_changed().unwrap());
    }

    #[test]
    fn resolve_quit_dialog_records_interactive_alert_answer() {
        let store = ShellStore::new();
        let menu = MenuBarController::new(store.clone());

        assert!(!menu.has_default_quit_answer());
        let pending = menu
            .evaluate_quit(
                DaemonHolder::DesktopManaged { pid: 10 },
                ComputerServicePhase::Running,
                true,
                false,
            )
            .unwrap();
        let dialog_id = match pending {
            QuitOutcome::Cancelled { dialog_id, .. } => dialog_id,
            QuitOutcome::Proceed { .. } => panic!("expected interactive quit confirmation"),
        };

        let cancelled = menu.resolve_quit_dialog(dialog_id, false).unwrap();
        assert!(matches!(cancelled, QuitOutcome::Cancelled { .. }));
        let dialogs = store.with_hooks(|h| h.quit_dialogs.clone()).unwrap();
        assert_eq!(dialogs[0].answer.as_deref(), Some("cancel"));

        let confirmed = menu.resolve_quit_dialog(dialog_id, true).unwrap();
        assert_eq!(
            confirmed,
            QuitOutcome::Proceed {
                stop_managed_daemon: true
            }
        );
        let dialogs_after = store.with_hooks(|h| h.quit_dialogs.clone()).unwrap();
        assert_eq!(dialogs_after[0].answer.as_deref(), Some("quit"));
    }
}
