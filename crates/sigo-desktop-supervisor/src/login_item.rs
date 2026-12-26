//! Login-item auto-launch controller for "Start at login" (DP-020, DP-021, SIGO-1213).
//!
//! `LoginItemMachine` holds what the user chose (or what follows the account until they choose).
//! macOS holds whether Sigo really opens at login. Settings shows what macOS says; a difference
//! between the two only changes the display and never registers the item again.
//!
//! - `port`: the operating-system boundary (`SMAppService` in the packaged app, a stub in tests).

mod port;

use sigo_platform::worker::OwnedWorker;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, watch};

use serde::{Deserialize, Serialize};
#[cfg(test)]
use serde_json::Value;
use sigo_environment_client::{LoginItemMachine, LoginItemPolicy};

use self::port::StubLoginItem;
pub use self::port::{LoginItemError, LoginItemPort, LoginItemStatus};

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
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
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

#[derive(Serialize, Deserialize)]
#[serde(remote = "LoginItemPolicy", rename_all = "camelCase")]
enum PolicyWire {
    AutoFollow,
    ManualOverride,
}

/// Read-only snapshot of the desktop login-item and window-activation state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "Each flag is an independent fact in the automation snapshot."
)]
pub struct LoginItemSnapshot {
    pub open_at_login: bool,
    #[serde(with = "PolicyWire")]
    pub policy: LoginItemPolicy,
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

/// Requests wait for bounded capacity. A login-item operation continues after its caller leaves.
#[derive(Clone)]
pub struct LoginItemStore {
    commands: mpsc::Sender<Command>,
    snapshot: watch::Receiver<LoginItemSnapshot>,
    port: Arc<dyn LoginItemPort>,
    legacy: Option<OwnedWorker>,
}

enum Choice {
    Refresh,
    Account(bool),
    Manual(bool),
    Window(bool),
    Legacy(Result<u32, LoginItemError>),
}

struct Command {
    choice: Choice,
    reply: oneshot::Sender<LoginItemSnapshot>,
}

pub struct LoginItemTask {
    state: LoginState,
    commands: mpsc::Receiver<Command>,
    snapshot: watch::Sender<LoginItemSnapshot>,
}

impl LoginItemTask {
    /// SMAppService and file writes run on the bounded IO worker. The state moves with the
    /// operation and returns before the next command, so an older read cannot undo a newer choice.
    pub async fn run(self) {
        let Self {
            mut state,
            mut commands,
            snapshot,
        } = self;
        let worker = OwnedWorker::new("sigo-login-item", 4);
        while let Some(command) = commands.recv().await {
            let result = worker
                .run(move || {
                    let next = match command.choice {
                        Choice::Refresh => state.refresh(),
                        Choice::Account(true) => state.on_account_signed_in(),
                        Choice::Account(false) => state.on_account_signed_out(),
                        Choice::Manual(enabled) => state.set_manual(enabled),
                        Choice::Window(open) => state.window(open),
                        Choice::Legacy(result) => state.finish_legacy(result),
                    };
                    (state, next)
                })
                .await;
            let Ok((owner, next)) = result else {
                tracing::error!("the login item worker stopped");
                return;
            };
            state = owner;
            snapshot.send_replace(next.clone());
            let _ = command.reply.send(next);
        }
    }
}

impl LoginItemStore {
    async fn change(&self, choice: Choice) -> Result<LoginItemSnapshot, std::io::Error> {
        let (reply, result) = oneshot::channel();
        let stopped = || {
            std::io::Error::other("The login item supervisor stopped. Reopen Sigo and try again.")
        };
        self.commands
            .send(Command { choice, reply })
            .await
            .map_err(|_| stopped())?;
        result.await.map_err(|_| stopped())
    }

    #[must_use]
    pub fn snapshot(&self) -> LoginItemSnapshot {
        self.snapshot.borrow().clone()
    }

    pub async fn refresh(&self) -> Result<LoginItemSnapshot, std::io::Error> {
        self.change(Choice::Refresh).await
    }

    pub async fn account_changed(
        &self,
        signed_in: bool,
    ) -> Result<LoginItemSnapshot, std::io::Error> {
        self.change(Choice::Account(signed_in)).await
    }

    pub async fn set_manual(&self, enabled: bool) -> Result<LoginItemSnapshot, std::io::Error> {
        self.change(Choice::Manual(enabled)).await
    }

    pub async fn window(&self, open: bool) -> Result<LoginItemSnapshot, std::io::Error> {
        self.change(Choice::Window(open)).await
    }

    pub fn open_system_settings(&self) {
        self.port.open_system_settings();
    }

    /// A permission prompt must not hold up changes in Settings. Only its result is sent back,
    /// and the owner checks the current preference before touching SMAppService.
    pub async fn remove_legacy_item(&self) -> Result<LoginItemSnapshot, std::io::Error> {
        let Some(worker) = &self.legacy else {
            return Ok(self.snapshot());
        };
        let port = Arc::clone(&self.port);
        let result = worker.run(move || port.remove_legacy_item()).await?;
        self.change(Choice::Legacy(result)).await
    }

    /// Initializes from environment (`DF-04` test stub when `SIGO_TEST_DATA_DIR` /
    /// `SIGO_TEST_LOGIN_ITEM_FILE` is set, and in development and automation builds, which share
    /// the installed app's bundle identifier and would change its login item).
    ///
    /// Does not ask macOS yet: [`Self::refresh`] and [`Self::remove_legacy_item`] do, off the
    /// startup path.
    #[must_use]
    pub fn from_env(
        state_dir: &Path,
        system: impl LoginItemPort + 'static,
        started_hidden: bool,
        on_change: impl Fn(bool) + Send + Sync + 'static,
    ) -> (Self, LoginItemTask) {
        let (persist_path, stubbed) = resolve_persist_path(state_dir);
        let port: Arc<dyn LoginItemPort> = if stubbed {
            let saved_on = load_persisted(&persist_path).is_some_and(|saved| saved.open_at_login);
            Arc::new(StubLoginItem::new(saved_on))
        } else {
            Arc::new(system)
        };
        let state = LoginState::with_port(
            persist_path,
            Arc::clone(&port),
            stubbed,
            started_hidden,
            Arc::new(on_change),
        );
        let legacy = state
            .needs_legacy_removal()
            .then(|| OwnedWorker::new("sigo-legacy-login", 1));
        let (snapshot, watch) = watch::channel(state.snapshot());
        let (commands, inbox) = mpsc::channel(8);
        (
            Self {
                commands,
                snapshot: watch,
                port,
                legacy,
            },
            LoginItemTask {
                state,
                commands: inbox,
                snapshot,
            },
        )
    }
}

struct LoginState {
    inner: LoginItemInner,
    port: Arc<dyn LoginItemPort>,
    on_change: Arc<dyn Fn(bool) + Send + Sync>,
}

impl LoginState {
    fn with_port(
        persist_path: PathBuf,
        port: Arc<dyn LoginItemPort>,
        stubbed: bool,
        started_hidden: bool,
        on_change: Arc<dyn Fn(bool) + Send + Sync>,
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
            inner: LoginItemInner {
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
            },
            port,
            on_change,
        };
        store.publish();
        store
    }

    /// Reads the item from macOS and updates what Settings shows. Never changes the item. Blocks.
    fn refresh(&mut self) -> LoginItemSnapshot {
        let status = self.port.status();
        self.inner.observe(status);
        self.publish()
    }

    /// Removes the login item an older version added through System Events, once. Blocks while macOS
    /// asks for Automation permission, so call it off the startup path.
    ///
    /// Only a state file that an older version saved as "on" gets here, so nobody else sees that
    /// question. An item that was there moves to `SMAppService`, because the user had it on; when
    /// it was already gone, the user removed it and Sigo does not add it back. A failed removal
    /// stays pending for the next launch. A stubbed store leaves it to the installed app.
    fn needs_legacy_removal(&self) -> bool {
        !self.inner.stubbed && self.inner.legacy_item != LegacyItem::Gone
    }

    #[cfg(test)]
    fn remove_legacy_item(&mut self) -> LoginItemSnapshot {
        if !self.needs_legacy_removal() {
            return self.snapshot();
        }
        self.finish_legacy(self.port.remove_legacy_item())
    }

    fn finish_legacy(&mut self, removed: Result<u32, LoginItemError>) -> LoginItemSnapshot {
        match removed {
            Ok(count) => {
                let wanted = {
                    self.inner.legacy_item = LegacyItem::Gone;
                    self.inner.machine.is_enabled()
                };
                let status = self.port.status();
                if count > 0 && wanted && !status.is_registered() {
                    self.change_os_item(true);
                } else {
                    self.inner.observe(status);
                }
                self.persist();
            }
            Err(error) => {
                tracing::warn!(%error, "could not remove the login item of an older version");
                self.inner.legacy_item = LegacyItem::Kept;
            }
        }
        self.publish()
    }

    /// Returns the current login-item snapshot.
    #[must_use]
    fn snapshot(&self) -> LoginItemSnapshot {
        snapshot_from_inner(&self.inner)
    }

    /// Updates login-item state on account sign-in (enabled when policy is `AutoFollow`, DP-020).
    fn on_account_signed_in(&mut self) -> LoginItemSnapshot {
        self.apply(LoginItemMachine::on_account_signed_in)
    }

    /// Updates login-item state on account sign-out (disabled when policy is `AutoFollow`, DP-020).
    fn on_account_signed_out(&mut self) -> LoginItemSnapshot {
        self.apply(LoginItemMachine::on_account_signed_out)
    }

    /// Applies an explicit manual user toggle in Settings -> General (`ManualOverride`, DP-020).
    /// It always reaches macOS, also when the choice is already saved: the item may differ.
    fn set_manual(&mut self, enabled: bool) -> LoginItemSnapshot {
        self.apply(|machine| {
            let _ = machine.set_manual(enabled);
            true
        })
    }

    /// Validates a raw JSON value from TSX/IPC strictly as a boolean, returning a stable error
    /// message without leaking validation internals (DP-020).
    #[cfg(test)]
    fn set_manual_json(&mut self, raw: &Value) -> Result<LoginItemSnapshot, &'static str> {
        let Some(enabled) = raw.as_bool() else {
            return Err(INVALID_LOGIN_ITEM_ERROR);
        };
        Ok(self.set_manual(enabled))
    }

    fn window(&mut self, open: bool) -> LoginItemSnapshot {
        self.inner.window_open = open;
        self.snapshot()
    }

    /// Runs one choice through the machine and, when it asks for a change, saves it and changes the
    /// OS item.
    fn apply(&mut self, choose: impl FnOnce(&mut LoginItemMachine) -> bool) -> LoginItemSnapshot {
        let wanted = { choose(&mut self.inner.machine).then(|| self.inner.machine.is_enabled()) };
        if let Some(enabled) = wanted {
            self.persist();
            self.change_os_item(enabled);
        }
        self.publish()
    }

    /// Asks macOS for the change and keeps what it answers, not what was asked.
    fn change_os_item(&mut self, enabled: bool) {
        let refused = self.port.set(enabled).err();
        let status = self.port.status();
        if let Some(error) = &refused {
            tracing::warn!(%error, enabled, ?status, "macOS refused the login item change");
        }
        self.inner.refused = refused.map(|_| enabled);
        self.inner.observe(status);
    }

    fn persist(&self) {
        if let Err(error) = write_persisted(&self.inner.persist_path, &self.inner.record()) {
            tracing::warn!(%error, "could not save the login item choice");
        }
    }

    fn publish(&self) -> LoginItemSnapshot {
        let snap = self.snapshot();
        (self.on_change)(snap.open_at_login);
        snap
    }
}

fn snapshot_from_inner(inner: &LoginItemInner) -> LoginItemSnapshot {
    LoginItemSnapshot {
        open_at_login: inner.open_at_login(),
        policy: inner.machine.policy(),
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
pub fn detect_started_hidden(launched_as_login_item: impl FnOnce() -> bool) -> bool {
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

fn load_persisted(path: &Path) -> Option<PersistedLoginItem> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn write_persisted(path: &Path, record: &PersistedLoginItem) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let data = serde_json::to_vec_pretty(record)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    sigo_platform::private_file::write_private_file(path, &data)
}

#[cfg(test)]
mod tests;
