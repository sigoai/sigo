//! Connects Desktop update effects to the owning shell and its tracked tasks.

#[cfg(not(feature = "automation"))]
mod install;

use std::sync::Arc;

use crate::menu_probe::MenuItemId;
use crate::runtime::ShellRuntime;
use crate::state::{ShellStore, TrayItemProjection, tray_action, validate_external_url};
pub use sigo_desktop_updater::*;

/// The updater of this app. An automation build records its installs instead of replacing itself.
pub(crate) fn start(
    config: UpdaterConfig,
    store: ShellStore,
    runtime: &ShellRuntime,
) -> UpdaterStore {
    #[cfg(feature = "automation")]
    let installer = Arc::new(RecordedInstaller::new(&config.data_dir));
    #[cfg(not(feature = "automation"))]
    let installer = Arc::new(install::BundleInstaller);
    UpdaterStore::new(config, store, installer, runtime)
}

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
        .map_err(|_| UpdaterError::PageNotOpened)?;
        #[cfg(not(test))]
        if !self
            .snapshot()
            .map_err(|_| UpdaterError::Stopped)?
            .automation_active
        {
            crate::account::open_in_os_browser(url).map_err(|_| UpdaterError::PageNotOpened)?;
        }
        Ok(())
    }

    fn publish(&self, snapshot: &UpdaterSnapshot) {
        let item = UpdateItem::new(&snapshot.state, snapshot.required_version.as_deref());
        let action = match item.action {
            // Only the Sigo menu offers a check.
            UpdateAction::Check => None,
            UpdateAction::Download => Some(tray_action::UPDATE_DOWNLOAD),
            UpdateAction::OpenDownloadPage => Some(tray_action::UPDATE_OPEN_DOWNLOAD),
            UpdateAction::Install => Some(tray_action::UPDATE_INSTALL),
        };
        let update = action.map(|action| TrayItemProjection {
            id: MenuItemId::from_static("desktop-update-action").into(),
            label: item.tray_label(),
            enabled: item.enabled,
            action,
        });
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
            if let Some(update) = update {
                let below_open = items
                    .iter()
                    .position(|item| item.id.as_str() == "open-sigo")
                    .map_or(0, |index| index + 1);
                items.insert(below_open, update);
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
    use crate::bindings::shell::snapshot::TrayItemAction;

    fn snapshot(state: UpdateState) -> UpdaterSnapshot {
        UpdaterSnapshot {
            state,
            current_version: String::from("0.1.0"),
            required_version: None,
            just_updated: false,
            announce: false,
            auto_check: true,
            disabled: false,
            unsynced_changes: 0,
            sync_stopped: false,
            restart_waits: false,
            menu_label: String::new(),
            menu_enabled: true,
        }
    }

    fn update_item(tray: &crate::state::TrayProjection) -> (String, TrayItemAction) {
        let item = tray
            .items
            .iter()
            .find(|item| item.id.as_str() == "desktop-update-action")
            .expect("update item");
        (item.label.clone(), item.action)
    }

    #[tokio::test]
    async fn the_tray_changes_only_with_what_it_shows() {
        let shell = ShellStore::new();
        let mut tray = shell.subscribe_tray_projection();
        let mut available = snapshot(UpdateState::Available {
            version: String::from("0.2.0"),
            self_install: true,
        });
        shell.publish(&available);
        let download = (
            String::from("Download Update (v0.2.0)"),
            tray_action::UPDATE_DOWNLOAD,
        );
        assert_eq!(update_item(&tray.borrow_and_update()), download);

        // Menu status sync preserves the updater action and publishes only the status change.
        let menu = crate::menu_bar::MenuBarController::new(shell.clone());
        menu.sync_tray(&crate::host_service::HostService::Running, true, false)
            .unwrap();
        assert!(tray.has_changed().unwrap());
        let online = tray.borrow_and_update().clone();
        assert_eq!(online.status, "Online");
        assert_eq!(update_item(&online), download);
        menu.sync_tray(&crate::host_service::HostService::Running, true, false)
            .unwrap();
        available.announce = true;
        shell.publish(&available);
        assert!(!tray.has_changed().unwrap());

        shell.publish(&snapshot(UpdateState::Ready {
            version: String::from("0.2.0"),
        }));
        assert_eq!(
            update_item(&tray.borrow_and_update()),
            (
                String::from("Restart to Update (v0.2.0)"),
                tray_action::UPDATE_INSTALL
            )
        );
    }

    #[test]
    fn update_pages_open_over_http_only() {
        let shell = ShellStore::new();
        assert!(matches!(
            shell.open_page("mailto:a@b.c"),
            Err(UpdaterError::InvalidUrl)
        ));
        let opened = shell.with_hooks(|hooks| hooks.opened_urls.len()).unwrap();
        assert_eq!(opened, 0);
    }
}
