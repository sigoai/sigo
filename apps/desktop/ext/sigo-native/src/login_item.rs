//! Login-item auto-launch controller (`SMAppService` on macOS + isolated `DF-04` file stub).
//!
//! Pure policy lives in `sigo_environment_client::LoginItemMachine` (follows account sign-in state
//! by default until the user makes an explicit manual choice in Settings -> General, DP-020).
//! Also tracks background login launch (`--hidden` / `SIGO_DESKTOP_START_HIDDEN=1`, DP-021).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_environment_client::{LoginItemMachine, LoginItemPolicy};

use crate::state::{ShellError, ShellStore};

/// Environment variable overriding the isolated test login-item persistence file (`DF-04`).
pub const TEST_LOGIN_ITEM_FILE_ENV: &str = "SIGO_TEST_LOGIN_ITEM_FILE";

/// Environment variable pointing to isolated test data directory (`DF-01` / `DF-04`).
pub const TEST_DATA_DIR_ENV: &str = "SIGO_TEST_DATA_DIR";

/// Environment variable or CLI flag requesting background login-item launch with no initial window.
pub const START_HIDDEN_ENV: &str = "SIGO_DESKTOP_START_HIDDEN";

/// Stable user-facing error message for invalid login-item values (DP-020).
pub const INVALID_LOGIN_ITEM_ERROR: &str = "Invalid login item setting.";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedLoginItem {
    policy: String,
    open_at_login: bool,
}

/// Read-only snapshot of the desktop login-item and window-activation state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct LoginItemSnapshot {
    pub open_at_login: bool,
    pub policy: String,
    pub started_hidden: bool,
    pub window_open: bool,
    pub stubbed: bool,
}

struct LoginItemInner {
    machine: LoginItemMachine,
    persist_path: PathBuf,
    stubbed: bool,
    started_hidden: bool,
    window_open: bool,
}

/// Thread-safe login-item controller persisting preferences at `0600` and syncing `ShellStore`.
#[derive(Clone)]
pub struct LoginItemStore {
    inner: Arc<RwLock<LoginItemInner>>,
    shell_store: ShellStore,
}

impl LoginItemStore {
    /// Initializes from environment (`DF-04` test stub when `SIGO_TEST_DATA_DIR` /
    /// `SIGO_TEST_LOGIN_ITEM_FILE` is set or `feature = "automation"` is compiled in).
    #[must_use]
    pub fn from_env(state_dir: &Path, shell_store: ShellStore) -> Self {
        let (persist_path, stubbed) = resolve_persist_path(state_dir);
        let started_hidden = detect_started_hidden();
        let machine = load_persisted(&persist_path).unwrap_or_default();
        let open_at_login = machine.is_enabled();
        let _ = shell_store.update_workbench(|snap| {
            snap.open_at_login = open_at_login;
        });
        Self {
            inner: Arc::new(RwLock::new(LoginItemInner {
                machine,
                persist_path,
                stubbed,
                started_hidden,
                window_open: !started_hidden,
            })),
            shell_store,
        }
    }

    /// Creates an isolated store backed by `persist_path` (unit test seam).
    #[must_use]
    pub fn with_path(persist_path: PathBuf, started_hidden: bool, shell_store: ShellStore) -> Self {
        let machine = load_persisted(&persist_path).unwrap_or_default();
        let open_at_login = machine.is_enabled();
        let _ = shell_store.update_workbench(|snap| {
            snap.open_at_login = open_at_login;
        });
        Self {
            inner: Arc::new(RwLock::new(LoginItemInner {
                machine,
                persist_path,
                stubbed: true,
                started_hidden,
                window_open: !started_hidden,
            })),
            shell_store,
        }
    }

    /// Returns the current login-item snapshot.
    #[must_use]
    pub fn snapshot(&self) -> LoginItemSnapshot {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        snapshot_from_inner(&guard)
    }

    /// Updates login-item state on account sign-in (enabled when policy is `AutoFollow`, DP-020).
    pub fn on_account_signed_in(&self) -> LoginItemSnapshot {
        let (snap, changed, persist_path, stubbed) = {
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let changed = guard.machine.on_account_signed_in();
            (
                snapshot_from_inner(&guard),
                changed,
                guard.persist_path.clone(),
                guard.stubbed,
            )
        };
        if changed {
            self.commit_change(&persist_path, stubbed, &snap);
        }
        snap
    }

    /// Updates login-item state on account sign-out (disabled when policy is `AutoFollow`, DP-020).
    pub fn on_account_signed_out(&self) -> LoginItemSnapshot {
        let (snap, changed, persist_path, stubbed) = {
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let changed = guard.machine.on_account_signed_out();
            (
                snapshot_from_inner(&guard),
                changed,
                guard.persist_path.clone(),
                guard.stubbed,
            )
        };
        if changed {
            self.commit_change(&persist_path, stubbed, &snap);
        }
        snap
    }

    /// Applies an explicit manual user toggle in Settings -> General (`ManualOverride`, DP-020).
    pub fn set_manual(&self, enabled: bool) -> LoginItemSnapshot {
        let (snap, persist_path, stubbed) = {
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = guard.machine.set_manual(enabled);
            (
                snapshot_from_inner(&guard),
                guard.persist_path.clone(),
                guard.stubbed,
            )
        };
        self.commit_change(&persist_path, stubbed, &snap);
        snap
    }

    /// Validates a raw JSON value from TSX/IPC strictly as a boolean, returning a stable error
    /// message without leaking validation internals (DP-020).
    pub fn set_manual_json(&self, raw: &Value) -> Result<LoginItemSnapshot, ShellError> {
        let Some(enabled) = raw.as_bool() else {
            return Err(ShellError::InvalidIntent(String::from(
                INVALID_LOGIN_ITEM_ERROR,
            )));
        };
        Ok(self.set_manual(enabled))
    }

    /// Disables login-item launch during "Remove Sigo from this computer" (DP-007).
    pub fn on_remove_sigo(&self) -> LoginItemSnapshot {
        let (snap, persist_path, stubbed) = {
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = guard.machine.on_remove_sigo();
            (
                snapshot_from_inner(&guard),
                guard.persist_path.clone(),
                guard.stubbed,
            )
        };
        self.commit_change(&persist_path, stubbed, &snap);
        snap
    }

    /// Marks the main window as open (e.g. Dock activation or tray "Open Sigo", DP-021).
    pub fn activate_window(&self) -> LoginItemSnapshot {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.window_open = true;
        snapshot_from_inner(&guard)
    }

    /// Marks the main window as closed while keeping the app + managed daemon resident (DP-016).
    pub fn close_window(&self) -> LoginItemSnapshot {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.window_open = false;
        snapshot_from_inner(&guard)
    }

    fn commit_change(&self, persist_path: &Path, stubbed: bool, snap: &LoginItemSnapshot) {
        let _ = write_persisted(
            persist_path,
            &PersistedLoginItem {
                policy: snap.policy.clone(),
                open_at_login: snap.open_at_login,
            },
        );
        if !stubbed {
            apply_os_login_item(snap.open_at_login);
        }
        let open = snap.open_at_login;
        let _ = self.shell_store.update_workbench(|s| {
            s.open_at_login = open;
        });
    }
}

fn snapshot_from_inner(inner: &LoginItemInner) -> LoginItemSnapshot {
    LoginItemSnapshot {
        open_at_login: inner.machine.is_enabled(),
        policy: match inner.machine.policy() {
            LoginItemPolicy::AutoFollow => String::from("autoFollow"),
            LoginItemPolicy::ManualOverride => String::from("manualOverride"),
        },
        started_hidden: inner.started_hidden,
        window_open: inner.window_open,
        stubbed: inner.stubbed,
    }
}

fn resolve_persist_path(state_dir: &Path) -> (PathBuf, bool) {
    if let Some(file) = std::env::var_os(TEST_LOGIN_ITEM_FILE_ENV)
        && !file.is_empty()
    {
        return (PathBuf::from(file), true);
    }
    if let Some(data_dir) = std::env::var_os(TEST_DATA_DIR_ENV)
        && !data_dir.is_empty()
    {
        return (PathBuf::from(data_dir).join("login-item.json"), true);
    }
    let stubbed = cfg!(feature = "automation");
    (state_dir.join("desktop-login-item.json"), stubbed)
}

pub(crate) fn detect_started_hidden() -> bool {
    if std::env::var(START_HIDDEN_ENV).is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true")) {
        return true;
    }
    std::env::args().any(|arg| arg == "--hidden")
}

fn load_persisted(path: &Path) -> Option<LoginItemMachine> {
    let raw = fs::read_to_string(path).ok()?;
    let parsed: PersistedLoginItem = serde_json::from_str(&raw).ok()?;
    let policy = if parsed.policy == "manualOverride" {
        LoginItemPolicy::ManualOverride
    } else {
        LoginItemPolicy::AutoFollow
    };
    Some(LoginItemMachine::from_persisted(
        policy,
        parsed.open_at_login,
    ))
}

fn write_persisted(path: &Path, record: &PersistedLoginItem) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let data = serde_json::to_vec_pretty(record)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts.open(&tmp)?;
    #[cfg(unix)]
    file.set_permissions(fs::Permissions::from_mode(0o600))?;
    file.write_all(&data)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, path)
}

/// Applies macOS login-item registration (`SMAppService` / `osascript` safe bridge) when running
/// outside test-stub mode. Linux and non-macOS targets are compile-safe no-ops.
#[cfg(target_os = "macos")]
fn apply_os_login_item(enabled: bool) {
    // Only touch host login items when launched from a bundled `.app`; never mutate host login
    // items during `cargo test` or local CLI development.
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(app_bundle) = exe
        .ancestors()
        .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
    else {
        return;
    };
    let bundle_path = app_bundle.to_string_lossy();
    let script = if enabled {
        format!(
            "tell application \"System Events\" to make login item at end with properties {{path:\"{bundle_path}\", hidden:true}}"
        )
    } else {
        String::from(
            "tell application \"System Events\" to delete (every login item whose name is \"Sigo\")",
        )
    };
    let _ = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", &script])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(not(target_os = "macos"))]
fn apply_os_login_item(_enabled: bool) {}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn login_item_follows_account_until_manual_override_and_rejects_non_boolean() {
        let dir = std::env::temp_dir().join(format!("sigo-login-item-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("login-item.json");
        let shell = ShellStore::new();
        let store = LoginItemStore::with_path(file.clone(), false, shell);

        assert!(!store.snapshot().open_at_login);
        assert!(store.on_account_signed_in().open_at_login);
        assert!(!store.on_account_signed_out().open_at_login);
        assert!(store.on_account_signed_in().open_at_login);

        // Manual disable sticks across sign-out and sign-in.
        assert!(!store.set_manual(false).open_at_login);
        assert!(!store.on_account_signed_out().open_at_login);
        assert!(!store.on_account_signed_in().open_at_login);

        // Manual enable sticks across sign-out.
        assert!(store.set_manual(true).open_at_login);
        assert!(store.on_account_signed_out().open_at_login);

        // Non-boolean rejected with stable error without leaking internals.
        let err = store.set_manual_json(&json!("yes")).unwrap_err();
        assert_eq!(
            err.to_string(),
            format!("invalid shell intent: {INVALID_LOGIN_ITEM_ERROR}")
        );
        assert!(store.snapshot().open_at_login);

        // Persists across restart.
        let reloaded = LoginItemStore::with_path(file, true, ShellStore::new());
        assert!(reloaded.snapshot().open_at_login);
        assert!(reloaded.snapshot().started_hidden);
        assert!(!reloaded.snapshot().window_open);
        assert!(reloaded.activate_window().window_open);

        let _ = fs::remove_dir_all(&dir);
    }
}
