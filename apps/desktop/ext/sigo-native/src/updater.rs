//! Connects Desktop update effects to the owning shell and its tracked tasks.

use crate::menu_probe::MenuItemId;
use crate::runtime::ShellRuntime;
use crate::state::{ShellStore, TrayItemProjection, tray_action, validate_external_url};
pub use sigo_desktop_updater::*;

impl UpdateTasks for ShellRuntime {
    fn spawn_tracked(&self, task: impl Future<Output = ()> + Send + 'static) {
        self.spawn_tracked(task);
    }

    fn shutdown_token(&self) -> tokio_util::sync::CancellationToken {
        self.shutdown_token()
    }
}

impl UpdatePort for ShellStore {
    fn request_app_quit(&self) {
        self.request_app_quit();
    }

    fn open_page(&self, url: &str) -> Result<(), UpdaterError> {
        validate_external_url(url).map_err(|_| UpdaterError::InvalidUrl)?;
        self.dispatch(crate::state::ShellIntent::OpenExternal {
            url: url.to_owned(),
        })
        .map_err(|_| {
            UpdaterError::OperationFailed(String::from("Could not open the Desktop download page."))
        })?;
        #[cfg(not(test))]
        if !self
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
        Ok(())
    }

    fn publish(&self, snapshot: &UpdaterSnapshot) {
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
        let _ = self.with_tray_mut(|tray| {
            let mut items = if tray.items.is_empty() {
                crate::state::TrayProjection::default().items
            } else {
                tray.items
                    .iter()
                    .filter(|item| item.id.as_str() != "desktop-update-action")
                    .cloned()
                    .collect()
            };
            if let Some((label, enabled, action)) = tray_update {
                let insert_at = items
                    .iter()
                    .position(|item| item.id.as_str() == "open-sigo")
                    .map_or(0, |idx| idx + 1);
                items.insert(
                    insert_at,
                    TrayItemProjection {
                        id: MenuItemId::from_static("desktop-update-action").into(),
                        label,
                        enabled,
                        action,
                    },
                );
            }
            let labels = items
                .iter()
                .filter(|item| item.enabled || item.id.as_str() == "desktop-update-action")
                .map(|item| item.label.clone())
                .collect();
            tray.items = items;
            tray.labels = labels;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn tray_projection_tracks_actionable_update_changes_without_revision_noise() {
        let shell = ShellStore::new();
        let mut rx = shell.subscribe_tray_projection();
        let mut snapshot = UpdaterSnapshot {
            state: UpdaterStateKind::Available,
            available_version: String::from("0.2.0"),
            ..UpdaterSnapshot::default()
        };
        shell.publish(&snapshot);
        assert!(rx.has_changed().unwrap());
        let available = rx.borrow_and_update().clone();
        let update_item = available
            .items
            .iter()
            .find(|item| item.id.as_str() == "desktop-update-action")
            .expect("available update item");
        assert_eq!(update_item.label, "Download Update (v0.2.0)");
        assert_eq!(update_item.action, tray_action::UPDATE_DOWNLOAD);

        // Menu status sync preserves the updater action and publishes only the status change.
        let menu = crate::menu_bar::MenuBarController::new(shell.clone());
        menu.sync_tray(&crate::host_service::HostService::Running, true, false)
            .unwrap();
        assert!(rx.has_changed().unwrap());
        let online = rx.borrow_and_update().clone();
        assert_eq!(online.status, "Online");
        let update_item = online
            .items
            .iter()
            .find(|item| item.id.as_str() == "desktop-update-action")
            .expect("preserved update item");
        assert_eq!(update_item.label, "Download Update (v0.2.0)");
        assert_eq!(update_item.action, tray_action::UPDATE_DOWNLOAD);
        menu.sync_tray(&crate::host_service::HostService::Running, true, false)
            .unwrap();
        assert!(!rx.has_changed().unwrap());

        snapshot.revision += 1;
        shell.publish(&snapshot);
        assert!(!rx.has_changed().unwrap());

        snapshot.state = UpdaterStateKind::ReadyToRestart;
        snapshot.progress_percent = 100;
        shell.publish(&snapshot);
        assert!(rx.has_changed().unwrap());
        let ready = rx.borrow_and_update().clone();
        let update_item = ready
            .items
            .iter()
            .find(|item| item.id.as_str() == "desktop-update-action")
            .expect("ready update item");
        assert_eq!(update_item.label, "Restart to Update (v0.2.0)");
        assert_eq!(update_item.action, tray_action::UPDATE_INSTALL);
    }
}
