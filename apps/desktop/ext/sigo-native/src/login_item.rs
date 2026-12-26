//! Connects the supervisor login item to AppKit and the shell workbench.

use std::path::Path;

#[cfg(target_os = "macos")]
use crate::appkit::login_item::{SystemLoginItem, launched_as_login_item};
pub use sigo_desktop_supervisor::login_item::{
    INVALID_LOGIN_ITEM_ERROR, LoginItemSnapshot, LoginItemStore, START_HIDDEN_ENV,
    TEST_DATA_DIR_ENV, TEST_LOGIN_ITEM_FILE_ENV,
};
#[cfg(not(target_os = "macos"))]
use sigo_desktop_supervisor::login_item::{LoginItemError, LoginItemPort, LoginItemStatus};

use crate::state::ShellStore;

pub(crate) fn from_env(
    state_dir: &Path,
    shell_store: ShellStore,
) -> (
    LoginItemStore,
    sigo_desktop_supervisor::login_item::LoginItemTask,
) {
    LoginItemStore::from_env(
        state_dir,
        SystemLoginItem,
        detect_started_hidden(),
        move |open| {
            let _ = shell_store.update_workbench(|state| {
                state.window.open_at_login = open;
            });
        },
    )
}

pub(crate) fn detect_started_hidden() -> bool {
    sigo_desktop_supervisor::login_item::detect_started_hidden(launched_as_login_item)
}

#[cfg(not(target_os = "macos"))]
fn launched_as_login_item() -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
struct SystemLoginItem;

#[cfg(not(target_os = "macos"))]
impl LoginItemPort for SystemLoginItem {
    fn status(&self) -> LoginItemStatus {
        LoginItemStatus::NotFound
    }

    fn set(&self, _enabled: bool) -> Result<(), LoginItemError> {
        Err(LoginItemError::NeedsMacos)
    }

    fn open_system_settings(&self) {}

    fn remove_legacy_item(&self) -> Result<u32, LoginItemError> {
        Ok(0)
    }
}
