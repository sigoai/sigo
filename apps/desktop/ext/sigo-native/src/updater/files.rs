//! The updater's two private files in the app data directory (never `SIGO_STATE_DIR`).

use std::fs;
use std::io::{self, Write as _};
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_release::NSH_DESKTOP_APP_ID;

/// The user's choices, kept as `update-preferences.json` (`0600`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePreferences {
    /// Whether verified updates download automatically in the background.
    pub auto_check: bool,
    /// The version the user was already told about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dismissed_version: Option<String>,
}

impl Default for UpdatePreferences {
    fn default() -> Self {
        Self {
            auto_check: true,
            dismissed_version: None,
        }
    }
}

/// Window bounds persisted across an update relaunch (DP-125).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// What an update restart brings back: `update-handoff.json` (`0600`), written right before the
/// restart and consumed by the next launch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct UpdateHandoffReceipt {
    /// Target version being installed.
    pub target_version: String,
    /// Validated release notes URL for the notice after the update.
    pub release_notes_url: String,
    /// Last active route before restart.
    pub route: String,
    /// Last active tab identifier before restart.
    pub active_tab: String,
    /// Optional saved window placement.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_bounds: Option<WindowBounds>,
    /// Whether this restart was triggered silently (idle or window-closed).
    pub silent: bool,
}

pub(super) fn default_app_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join(NSH_DESKTOP_APP_ID);
    }
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(xdg).join(NSH_DESKTOP_APP_ID);
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join(NSH_DESKTOP_APP_ID);
    }
    std::env::temp_dir().join(NSH_DESKTOP_APP_ID)
}

pub(super) fn preferences_path(data_dir: &Path) -> PathBuf {
    data_dir.join("update-preferences.json")
}

pub(super) fn handoff_path(data_dir: &Path) -> PathBuf {
    data_dir.join("update-handoff.json")
}

/// Where archives download to. Nothing in it outlives the run that downloaded it.
pub(super) fn downloads_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("staged")
}

pub(super) fn load_preferences(data_dir: &Path) -> UpdatePreferences {
    let Ok(text) = fs::read_to_string(preferences_path(data_dir)) else {
        return UpdatePreferences::default();
    };
    serde_json::from_str::<UpdatePreferences>(&text).unwrap_or_default()
}

pub(super) fn write_preferences(data_dir: &Path, prefs: &UpdatePreferences) -> io::Result<()> {
    write_private_json(data_dir, &preferences_path(data_dir), prefs)
}

pub(super) fn write_handoff_receipt(
    data_dir: &Path,
    receipt: &UpdateHandoffReceipt,
) -> io::Result<()> {
    write_private_json(data_dir, &handoff_path(data_dir), receipt)
}

pub(super) fn consume_matching_handoff(
    data_dir: &Path,
    current_version: &str,
) -> Option<UpdateHandoffReceipt> {
    let path = handoff_path(data_dir);
    let text = fs::read_to_string(&path).ok()?;
    let receipt = serde_json::from_str::<UpdateHandoffReceipt>(&text).ok()?;
    if receipt.target_version == current_version {
        let _ = fs::remove_file(&path);
        return Some(receipt);
    }
    None
}

fn write_private_json(dir: &Path, dest: &Path, value: &impl Serialize) -> io::Result<()> {
    let content = serde_json::to_string_pretty(value).map_err(io::Error::other)?;
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    let tmp = dir.join(format!(
        ".{}.{}.tmp",
        dest.file_name().and_then(|n| n.to_str()).unwrap_or("sigo"),
        std::process::id()
    ));
    let mut file = create_private_file(&tmp)?;
    file.write_all(content.as_bytes())?;
    file.write_all(b"\n")?;
    file.flush()?;
    drop(file);
    #[cfg(unix)]
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    fs::rename(&tmp, dest)
}

pub(super) fn create_private_file(path: &Path) -> io::Result<fs::File> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    opts.mode(0o600);
    opts.open(path)
}
