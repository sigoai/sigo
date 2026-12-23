//! Login-item auto-launch controller for "Start at login" (DP-020, DP-021, SIGO-1213).
//!
//! `LoginItemMachine` holds what the user chose (or what follows the account until they choose).
//! macOS holds whether Sigo really opens at login. Settings shows what macOS says; a difference
//! between the two only changes the display and never registers the item again.
//!
//! - `port`: the operating-system boundary (`SMAppService` in the packaged app, a stub in tests).
//! - `legacy`: the one-time removal of the login item that older versions added through System Events.

mod legacy;
mod port;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, RwLock};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use nsh_core::prelude::PropEnum;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_environment_client::{LoginItemMachine, LoginItemPolicy};

#[cfg(any(target_os = "macos", test))]
pub(crate) use self::port::LoginItemError;
pub(crate) use self::port::LoginItemStatus;
use self::port::{LoginItemPort, StubLoginItem, SystemLoginItem};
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
    /// Whether the System Events login item of an older version may still exist. Files written by
    /// those versions do not have the field; then a saved "on" means the item was added.
    legacy_item_pending: Option<bool>,
}

/// What keeps "Start at login" from being what the user chose, for Settings to explain.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum LoginItemIssue {
    #[default]
    None,
    /// macOS keeps the item but does not open it until the user allows it in System Settings.
    NeedsApproval,
    TurnOnFailed,
    TurnOffFailed,
    /// The item that an older version added could not be removed.
    LegacyItemKept,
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
    pub issue: LoginItemIssue,
    pub started_hidden: bool,
    pub window_open: bool,
    pub stubbed: bool,
}

/// The System Events login item of an older version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LegacyItem {
    Gone,
    Pending,
    /// macOS refused the removal in this run. The next launch tries again.
    Kept,
}

struct LoginItemInner {
    machine: LoginItemMachine,
    /// What macOS last answered. `None` until the first read.
    status: Option<LoginItemStatus>,
    /// The change macOS last refused (`true` for turning on), while it still explains the status.
    refused: Option<bool>,
    legacy_item: LegacyItem,
    persist_path: PathBuf,
    stubbed: bool,
    started_hidden: bool,
    window_open: bool,
}

impl LoginItemInner {
    fn open_at_login(&self) -> bool {
        self.status.map_or_else(
            || self.machine.is_enabled(),
            |status| status == LoginItemStatus::Enabled,
        )
    }

    fn issue(&self) -> LoginItemIssue {
        if self.machine.is_enabled() && self.status == Some(LoginItemStatus::RequiresApproval) {
            return LoginItemIssue::NeedsApproval;
        }
        match self.refused {
            Some(true) => LoginItemIssue::TurnOnFailed,
            Some(false) => LoginItemIssue::TurnOffFailed,
            None if self.legacy_item == LegacyItem::Kept => LoginItemIssue::LegacyItemKept,
            None => LoginItemIssue::None,
        }
    }

    fn observe(&mut self, status: LoginItemStatus) {
        self.status = Some(status);
        // Once macOS has the item as it was asked for, by whatever way, the refusal is history.
        if self.refused.is_some_and(|wanted| status.settles(wanted)) {
            self.refused = None;
        }
    }

    fn record(&self) -> PersistedLoginItem {
        PersistedLoginItem {
            policy: policy_name(self.machine.policy()).to_owned(),
            open_at_login: self.machine.is_enabled(),
            legacy_item_pending: Some(self.legacy_item != LegacyItem::Gone),
        }
    }
}

/// Thread-safe login-item controller persisting preferences at `0600` and syncing `ShellStore`.
#[derive(Clone)]
pub struct LoginItemStore {
    inner: Arc<RwLock<LoginItemInner>>,
    port: Arc<dyn LoginItemPort>,
    /// Serializes changes and reads of the OS item, so a late read cannot hide a newer change.
    os_access: Arc<Mutex<()>>,
    shell_store: ShellStore,
}

impl LoginItemStore {
    /// Initializes from environment (`DF-04` test stub when `SIGO_TEST_DATA_DIR` /
    /// `SIGO_TEST_LOGIN_ITEM_FILE` is set, and in development and automation builds, which share
    /// the installed app's bundle identifier and would change its login item).
    ///
    /// Does not ask macOS yet: [`Self::refresh`] and [`Self::remove_legacy_item`] do, off the
    /// startup path.
    #[must_use]
    pub fn from_env(state_dir: &Path, shell_store: ShellStore) -> Self {
        let (persist_path, stubbed) = resolve_persist_path(state_dir);
        let port: Arc<dyn LoginItemPort> = if stubbed {
            let saved_on = load_persisted(&persist_path).is_some_and(|saved| saved.open_at_login);
            Arc::new(StubLoginItem::new(saved_on))
        } else {
            Arc::new(SystemLoginItem)
        };
        Self::with_port(
            persist_path,
            port,
            stubbed,
            detect_started_hidden(),
            shell_store,
        )
    }

    /// A store whose login item exists only in memory, for tests of other modules.
    #[cfg(test)]
    pub(crate) fn stubbed(persist_path: PathBuf, shell_store: ShellStore) -> Self {
        let port = Arc::new(StubLoginItem::new(false));
        Self::with_port(persist_path, port, true, false, shell_store)
    }

    fn with_port(
        persist_path: PathBuf,
        port: Arc<dyn LoginItemPort>,
        stubbed: bool,
        started_hidden: bool,
        shell_store: ShellStore,
    ) -> Self {
        let saved = load_persisted(&persist_path);
        let legacy_item_pending = saved
            .as_ref()
            .is_some_and(|saved| saved.legacy_item_pending.unwrap_or(saved.open_at_login));
        let machine = saved
            .map(|saved| {
                LoginItemMachine::from_persisted(parse_policy(&saved.policy), saved.open_at_login)
            })
            .unwrap_or_default();
        let store = Self {
            inner: Arc::new(RwLock::new(LoginItemInner {
                machine,
                status: None,
                refused: None,
                legacy_item: if legacy_item_pending {
                    LegacyItem::Pending
                } else {
                    LegacyItem::Gone
                },
                persist_path,
                stubbed,
                started_hidden,
                window_open: !started_hidden,
            })),
            port,
            os_access: Arc::new(Mutex::new(())),
            shell_store,
        };
        store.publish();
        store
    }

    /// Reads the item from macOS and updates what Settings shows. Never changes the item. Blocks.
    pub fn refresh(&self) -> LoginItemSnapshot {
        let _os = self
            .os_access
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let status = self.port.status();
        self.write().observe(status);
        self.publish()
    }

    /// Opens Login Items in System Settings.
    pub fn open_system_settings(&self) {
        self.port.open_system_settings();
    }

    /// Removes the login item an older version added through System Events, once. Blocks while macOS
    /// asks for Automation permission, so call it off the startup path.
    ///
    /// Only a state file that an older version saved as "on" gets here, so nobody else sees that
    /// question. An item that was there moves to `SMAppService`, because the user had it on; when
    /// it was already gone, the user removed it and Sigo does not add it back. A failed removal
    /// stays pending for the next launch. A stubbed store leaves it to the installed app.
    pub fn remove_legacy_item(&self) -> LoginItemSnapshot {
        {
            let guard = self.read();
            if guard.stubbed || guard.legacy_item == LegacyItem::Gone {
                return snapshot_from_inner(&guard);
            }
        }
        let removed = self.port.remove_legacy_item();
        let _os = self
            .os_access
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        match removed {
            Ok(count) => {
                let wanted = {
                    let mut guard = self.write();
                    guard.legacy_item = LegacyItem::Gone;
                    guard.machine.is_enabled()
                };
                let status = self.port.status();
                if count > 0 && wanted && !status.is_registered() {
                    self.change_os_item(true);
                } else {
                    self.write().observe(status);
                }
                self.persist();
            }
            Err(error) => {
                tracing::warn!(%error, "could not remove the login item of an older version");
                self.write().legacy_item = LegacyItem::Kept;
            }
        }
        self.publish()
    }

    /// Returns the current login-item snapshot.
    #[must_use]
    pub fn snapshot(&self) -> LoginItemSnapshot {
        snapshot_from_inner(&self.read())
    }

    /// Updates login-item state on account sign-in (enabled when policy is `AutoFollow`, DP-020).
    pub fn on_account_signed_in(&self) -> LoginItemSnapshot {
        self.apply(LoginItemMachine::on_account_signed_in)
    }

    /// Updates login-item state on account sign-out (disabled when policy is `AutoFollow`, DP-020).
    pub fn on_account_signed_out(&self) -> LoginItemSnapshot {
        self.apply(LoginItemMachine::on_account_signed_out)
    }

    /// Applies an explicit manual user toggle in Settings -> General (`ManualOverride`, DP-020).
    /// It always reaches macOS, also when the choice is already saved: the item may differ.
    pub fn set_manual(&self, enabled: bool) -> LoginItemSnapshot {
        self.apply(|machine| {
            let _ = machine.set_manual(enabled);
            true
        })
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
        self.set_manual(false)
    }

    /// Marks the main window as open (e.g. Dock activation or tray "Open Sigo", DP-021).
    pub fn activate_window(&self) -> LoginItemSnapshot {
        let mut guard = self.inner.write().unwrap_or_else(PoisonError::into_inner);
        guard.window_open = true;
        snapshot_from_inner(&guard)
    }

    /// Marks the main window as closed while keeping the app + managed daemon resident (DP-016).
    pub fn close_window(&self) -> LoginItemSnapshot {
        let mut guard = self.inner.write().unwrap_or_else(PoisonError::into_inner);
        guard.window_open = false;
        snapshot_from_inner(&guard)
    }

    /// Runs one choice through the machine and, when it asks for a change, saves it and changes the
    /// OS item.
    fn apply(&self, choose: impl FnOnce(&mut LoginItemMachine) -> bool) -> LoginItemSnapshot {
        let _os = self
            .os_access
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let wanted = {
            let mut guard = self.write();
            choose(&mut guard.machine).then(|| guard.machine.is_enabled())
        };
        if let Some(enabled) = wanted {
            self.persist();
            self.change_os_item(enabled);
        }
        self.publish()
    }

    /// Asks macOS for the change and keeps what it answers, not what was asked.
    fn change_os_item(&self, enabled: bool) {
        let refused = self.port.set(enabled).err();
        let status = self.port.status();
        if let Some(error) = &refused {
            tracing::warn!(%error, enabled, ?status, "macOS refused the login item change");
        }
        let mut guard = self.write();
        guard.refused = refused.map(|_| enabled);
        guard.observe(status);
    }

    fn persist(&self) {
        let (path, record) = {
            let guard = self.read();
            (guard.persist_path.clone(), guard.record())
        };
        if let Err(error) = write_persisted(&path, &record) {
            tracing::warn!(%error, "could not save the login item choice");
        }
    }

    fn publish(&self) -> LoginItemSnapshot {
        let snap = self.snapshot();
        let open = snap.open_at_login;
        let _ = self.shell_store.update_workbench(|s| {
            s.open_at_login = open;
        });
        snap
    }

    fn read(&self) -> std::sync::RwLockReadGuard<'_, LoginItemInner> {
        self.inner.read().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self) -> std::sync::RwLockWriteGuard<'_, LoginItemInner> {
        self.inner.write().unwrap_or_else(PoisonError::into_inner)
    }
}

fn snapshot_from_inner(inner: &LoginItemInner) -> LoginItemSnapshot {
    LoginItemSnapshot {
        open_at_login: inner.open_at_login(),
        policy: policy_name(inner.machine.policy()).to_owned(),
        issue: inner.issue(),
        started_hidden: inner.started_hidden,
        window_open: inner.window_open,
        stubbed: inner.stubbed,
    }
}

const fn policy_name(policy: LoginItemPolicy) -> &'static str {
    match policy {
        LoginItemPolicy::AutoFollow => "autoFollow",
        LoginItemPolicy::ManualOverride => "manualOverride",
    }
}

fn parse_policy(name: &str) -> LoginItemPolicy {
    if name == "manualOverride" {
        LoginItemPolicy::ManualOverride
    } else {
        LoginItemPolicy::AutoFollow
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
    let stubbed = cfg!(any(feature = "automation", debug_assertions));
    (state_dir.join("desktop-login-item.json"), stubbed)
}

/// Whether this launch opens no window (DP-021): macOS opened Sigo as a login item, which passes no
/// argument, or a launcher asked for it.
pub(crate) fn detect_started_hidden() -> bool {
    starts_hidden(
        std::env::var(START_HIDDEN_ENV).ok().as_deref(),
        std::env::args().skip(1),
        launched_as_login_item,
    )
}

fn starts_hidden(
    env: Option<&str>,
    mut args: impl Iterator<Item = String>,
    launched_as_login_item: impl FnOnce() -> bool,
) -> bool {
    env.is_some_and(|value| value == "1" || value.eq_ignore_ascii_case("true"))
        || args.any(|arg| arg == "--hidden")
        || launched_as_login_item()
}

#[cfg(target_os = "macos")]
fn launched_as_login_item() -> bool {
    crate::appkit::login_item::launched_as_login_item()
}

#[cfg(not(target_os = "macos"))]
fn launched_as_login_item() -> bool {
    false
}

fn load_persisted(path: &Path) -> Option<PersistedLoginItem> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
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

#[cfg(test)]
mod tests;
