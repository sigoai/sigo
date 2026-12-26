//! Multi-computer session manager and NSH `SigoComputers` view-model controller (`SIGO-1055`).
//!
//! Wires `sigo-account-client` credentials into `sigo-environment-client`'s consumer-owned
//! `RelayCredentialPort` (ADR-0087 §3), maintains one Relay v2 + Noise NK Secure channel per app
//! instance and remote Environment (ADR-0066), preserves Offline snapshots (ADR-0054), and owns
//! cross-computer navigation history, atomic switch gating, device approval, and remote image paste.
//!
//! Zero `unsafe` code and zero `sigo-protocol` types appear here.

use crate::binding_id::{JsId, OptionalJsId};
use sigo_types::id::{CoreId, DeviceId, EnvironmentId, PaneId, SpaceId, TerminalId};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD};
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    ChannelError, CreateTerminalSpec, EnvironmentCatalog, EnvironmentClient,
    EnvironmentClientOptions, EnvironmentConnectionSnapshot, EnvironmentDevicesInfo,
    EnvironmentInbox, LayoutEditOutcome, RelayAccessInfo, RelayCredentialPort, RelayTarget,
    TerminalStreamPriority,
};
use sigo_host_core::{EnvironmentStore, resolve_environment_origin};
use sigo_relay_initiator::sanitize_computer_label;
use sigo_service_client::environments::{
    AccountEnvironment, AccountEnvironments, EnvironmentLinkStatusRequest,
};
use sigo_service_client::signing::{DeviceKeyJwk, EnvironmentSigner};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_terminal_client::{
    ControlPhase, GridSize, KeyAction, KeyInput, KeyMods, OptionAsAlt, PasteResult,
    TerminalAddress, TerminalImageType, TerminalPane, TerminalPaneConfig, TerminalSession, keys,
};
use sigo_types::{BoxFuture, secret::SecretString};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::account::AccountController;
use crate::agent_mode::agent_mode_allowed;
use crate::runtime::ShellRuntime;
use crate::state::{PaneGridSnapshot, PaneMetricsSnapshot, ShellError};
use crate::window::WindowDemandWatcher;
use crate::workbench::{ReachableComputer, WorkbenchManager, computer_offline};

mod place;
mod sign_out_trust;

use place::{AccountPlace, LinkAnswer, LocalLink, PlaceConflict, PlaceStep};
pub use place::{ComputerConflictSnapshot, TakePlaceResult};
use sign_out_trust::SignOutTrust;

const DEVICE_IDENTITY_KEY_PREFIX: &str = "desktop-device-identity:";
const DEFAULT_OPEN_FRAME_WAIT_MS: u64 = 10_000;
const DEFAULT_IMAGE_PASTE_TIMEOUT: Duration = Duration::from_secs(20);

/// Acyclic view-model summary of one Space on a Computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerSpaceSnapshot {
    pub id: JsId<SpaceId>,
    pub name: String,
    pub core_id: JsId<CoreId>,
    pub checkout_directory: String,
    pub first_terminal_id: OptionalJsId<TerminalId>,
}

/// Acyclic view-model summary of one aggregated Inbox row across Computers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerInboxEntrySnapshot {
    pub environment_id: JsId<EnvironmentId>,
    pub computer_name: String,
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
    pub title: String,
    pub agent: String,
    pub state: String,
    pub group: String,
    pub space_name: String,
}

/// Acyclic view-model summary of one Computer in `My computers` and the sidebar.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ComputerEntrySnapshot {
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub is_self: bool,
    /// It is a development instance, listed under `Development` in Settings > Devices.
    pub development: bool,
    /// `"online"` | `"offline"` | `"pending_approval"` | `"refused"` | `"connecting"`
    /// | `"update_computer"` (it is too old for this app) | `"update_app"` (this app is too old).
    pub status: String,
    /// Whether Service reports the computer connected to the Relay.
    pub service_online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
    pub generation: String,
    pub verification_code: String,
    pub pending_expires_at_ms: i64,
    pub status_message: String,
    pub can_create: bool,
    pub can_remove: bool,
    pub spaces: Vec<ComputerSpaceSnapshot>,
    pub terminal_count: u32,
    /// The day (`2027-01-24`) by which Sigo on it must be updated. The Service sets it.
    pub update_by: Option<String>,
}

/// Acyclic view-model snapshot for `SigoComputers` (zero secrets, zero terminal bytes).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ComputersSnapshot {
    pub signed_in: bool,
    /// `computers` is what the Account's Service answered, and not the state before its answer.
    pub listed: bool,
    pub quota: u64,
    pub active_environment_id: OptionalJsId<EnvironmentId>,
    pub active_space_id: OptionalJsId<SpaceId>,
    pub active_pane_id: OptionalJsId<PaneId>,
    pub active_terminal_id: OptionalJsId<TerminalId>,
    pub opening: bool,
    pub opening_environment_id: OptionalJsId<EnvironmentId>,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub remove_confirm_environment_id: OptionalJsId<EnvironmentId>,
    pub remove_confirm_name: String,
    pub computers: Vec<ComputerEntrySnapshot>,
    /// Development instances that a release build lists in Settings > Devices and nowhere else.
    /// This app does not connect to them.
    pub settings_only: Vec<ComputerEntrySnapshot>,
    pub inbox: Vec<ComputerInboxEntrySnapshot>,
    /// Another Sigo on this computer has, or shares, its place in the Account.
    pub conflict: Option<ComputerConflictSnapshot>,
    pub revision: u64,
}

/// Request parameters for opening a terminal on any local or remote Computer.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenComputerTerminalRequest {
    pub environment_id: EnvironmentId,
    #[serde(default)]
    pub core_id: Option<CoreId>,
    #[serde(default)]
    pub space_id: Option<SpaceId>,
    #[serde(default)]
    pub terminal_id: Option<TerminalId>,
    #[serde(default)]
    pub pane_id: Option<PaneId>,
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
    /// The user turned to this terminal, so it takes control once it shows. Without it the pane
    /// stays `Observing` (`DP-033`).
    #[serde(default)]
    pub take_control: bool,
    /// Optional timeout waiting for the remote terminal's first frame before atomic switch (`DP-036`).
    #[serde(default)]
    pub wait_for_first_frame_ms: Option<u64>,
}

/// Outcome of opening a terminal on a Computer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenComputerTerminalResult {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub pane_id: PaneId,
    pub control_state: String,
    pub output_bytes: u64,
    pub snapshot: ComputersSnapshot,
}

/// Consumer-owned `RelayCredentialPort` adapter wired in `sigo-native` to `AccountController`
/// and `DesktopKeychain` (ADR-0087 §3).
struct AccountRelayCredentials {
    account: AccountController,
    device_name: String,
    signer_cache: Mutex<Option<(String, Arc<EnvironmentSigner>)>>,
}

impl AccountRelayCredentials {
    fn new(account: AccountController, device_name: String) -> Self {
        Self {
            account,
            device_name,
            signer_cache: Mutex::new(None),
        }
    }

    fn identity_key_name(&self) -> String {
        format!(
            "{DEVICE_IDENTITY_KEY_PREFIX}{}",
            self.account.service_origin().as_str()
        )
    }

    /// Whether this Desktop holds a device key, without creating one.
    fn has_identity(&self) -> bool {
        self.account
            .keychain()
            .get_secret(&self.identity_key_name())
            .is_ok_and(|raw| raw.is_some())
    }

    fn clear_identity(&self) {
        *self
            .signer_cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        let _ = self
            .account
            .keychain()
            .delete_secret(&self.identity_key_name());
    }

    fn invalidate_cache(&self) {
        *self
            .signer_cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }
}

impl RelayCredentialPort for AccountRelayCredentials {
    fn account_jwt(
        &self,
        force_refresh: bool,
    ) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        Box::pin(async move {
            self.account
                .account_jwt_secret(force_refresh)
                .await
                .map_err(|err| match err {
                    ShellError::Unauthenticated(_) => ChannelError::SignInRequired,
                    other => ChannelError::Unreachable(other.to_string()),
                })
        })
    }

    fn bootstrap_grant<'a>(
        &'a self,
        environment_id: &'a EnvironmentId,
        device_key: &'a DeviceKeyJwk,
    ) -> BoxFuture<'a, Result<SecretString, ChannelError>> {
        let env_id = environment_id.to_owned();
        let key = device_key.clone();
        Box::pin(async move {
            let bearer = self
                .account
                .session_bearer()
                .await
                .map_err(|_| ChannelError::SignInRequired)?;
            let service_origin = self.account.service_origin();
            let client = ServiceClient::new(service_origin)
                .map_err(|err| ChannelError::Unreachable(err.to_string()))?;
            client
                .request_bootstrap_grant(bearer.expose_secret(), &env_id, &key)
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => ChannelError::SignInRequired,
                    ServiceError::NotFound | ServiceError::PreconditionFailed => {
                        ChannelError::LinkChanged(err.to_string())
                    }
                    other => ChannelError::Unreachable(other.to_string()),
                })
        })
    }

    fn device_signer(&self) -> Result<Arc<EnvironmentSigner>, ChannelError> {
        let key_name = self.identity_key_name();
        let mut guard = self
            .signer_cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((cached_key, existing)) = guard.as_ref()
            && cached_key == &key_name
        {
            return Ok(Arc::clone(existing));
        }

        if let Ok(Some(raw)) = self.account.keychain().get_secret(&key_name)
            && let Ok(pkcs8) = URL_SAFE_NO_PAD.decode(raw.expose_secret().as_bytes())
            && let Ok(restored) = EnvironmentSigner::from_pkcs8(&pkcs8)
        {
            let arc = Arc::new(restored);
            *guard = Some((key_name, Arc::clone(&arc)));
            return Ok(arc);
        }

        let created = EnvironmentSigner::generate()
            .map_err(|err| ChannelError::Unreachable(err.to_string()))?;
        let encoded = URL_SAFE_NO_PAD.encode(created.pkcs8_der().expose_secret());
        let _ = self.account.keychain().set_secret(&key_name, &encoded);
        let arc = Arc::new(created);
        *guard = Some((key_name, Arc::clone(&arc)));
        Ok(arc)
    }

    fn device_label_name(&self) -> String {
        self.device_name.clone()
    }
}

#[derive(Debug, Clone)]
#[expect(
    clippy::struct_field_names,
    reason = "each field identifies a different entity (environment, Space, pane, terminal); the `_id` suffix keeps them apart from the entities themselves"
)]
struct ComputerHistoryEntry {
    environment_id: EnvironmentId,
    space_id: Option<SpaceId>,
    pane_id: PaneId,
    terminal_id: TerminalId,
}

#[derive(Debug, Clone)]
struct PendingRemoval {
    environment_id: EnvironmentId,
    name: String,
    generation: String,
}

/// How this app and a Computer are connected.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ComputerStatus {
    Online,
    Offline,
    Connecting,
    PendingApproval,
    Refused,
    /// The Computer is too old for this app.
    UpdateComputer,
    /// This app is too old for the Computer.
    UpdateApp,
}

impl ComputerStatus {
    /// The name in view models.
    const fn label(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Offline => "offline",
            Self::Connecting => "connecting",
            Self::PendingApproval => "pending_approval",
            Self::Refused => "refused",
            Self::UpdateComputer => "update_computer",
            Self::UpdateApp => "update_app",
        }
    }

    const fn message(self) -> &'static str {
        match self {
            Self::Online => "Online",
            Self::Offline => "Computer offline",
            Self::Connecting => "Connecting...",
            Self::PendingApproval => "Waiting for approval on this computer",
            Self::Refused => "This computer refused access",
            Self::UpdateComputer => "Needs an update",
            Self::UpdateApp => "Update Sigo on this computer",
        }
    }
}

struct ComputerSessionEntry {
    environment_id: EnvironmentId,
    name: String,
    is_self: bool,
    development: bool,
    update_by: Option<String>,
    service_online: bool,
    last_seen_at_ms: Option<i64>,
    latency_ms: Option<u64>,
    generation: String,
    status: ComputerStatus,
    verification_code: String,
    pending_expires_at_ms: i64,
    client: Option<EnvironmentClient>,
    terminal_session: Option<TerminalSession>,
    catalog: Option<EnvironmentCatalog>,
    inbox: EnvironmentInbox,
    panes: BTreeMap<PaneId, Arc<TerminalPane>>,
}

impl ComputerSessionEntry {
    /// Whether only Settings > Devices lists it. This Computer always shows, whatever it is.
    fn settings_only(&self, shows_development: bool) -> bool {
        self.development && !self.is_self && !shows_development
    }

    fn can_create(&self) -> bool {
        self.is_self || self.status == ComputerStatus::Online
    }

    fn can_remove(&self) -> bool {
        !self.is_self && !self.service_online && self.status != ComputerStatus::Online
    }

    fn to_snapshot(&self) -> ComputerEntrySnapshot {
        let mut spaces = Vec::new();
        let mut terminal_count = 0u32;
        if let Some(catalog) = &self.catalog {
            for target in &catalog.targets {
                terminal_count = terminal_count
                    .saturating_add(u32::try_from(target.terminals.len()).unwrap_or(u32::MAX));
                for space in &target.spaces {
                    let first_terminal_id = space
                        .tabs
                        .first()
                        .and_then(|tab| tab.panes.first())
                        .map(|pane| pane.terminal_id.clone());
                    spaces.push(ComputerSpaceSnapshot {
                        id: space.id.clone().into(),
                        name: space.name.clone(),
                        core_id: target.id.clone().into(),
                        checkout_directory: space.checkout_directory.clone(),
                        first_terminal_id: first_terminal_id.into(),
                    });
                }
            }
        }
        ComputerEntrySnapshot {
            environment_id: self.environment_id.clone().into(),
            name: self.name.clone(),
            is_self: self.is_self,
            development: self.development,
            status: self.status.label().to_owned(),
            service_online: self.service_online,
            last_seen_at_ms: self.last_seen_at_ms,
            latency_ms: self.latency_ms,
            generation: self.generation.clone(),
            verification_code: self.verification_code.clone(),
            pending_expires_at_ms: self.pending_expires_at_ms,
            status_message: self.status.message().to_owned(),
            can_create: self.can_create(),
            can_remove: self.can_remove(),
            spaces,
            terminal_count,
            update_by: self.update_by.clone(),
        }
    }
}

/// Whether this app shows development instances everywhere (ADR-0100): every build but a release.
const fn development_build() -> bool {
    agent_mode_allowed()
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "independent facts: build kind, sign-in, listing, and an opening terminal"
)]
struct ComputersState {
    /// See [`development_build`].
    shows_development: bool,
    signed_in: bool,
    /// See [`ComputersSnapshot::listed`].
    listed: bool,
    quota: u64,
    active_environment_id: Option<EnvironmentId>,
    active_space_id: Option<SpaceId>,
    active_pane_id: Option<PaneId>,
    active_terminal_id: Option<TerminalId>,
    opening: bool,
    opening_environment_id: Option<EnvironmentId>,
    history: Vec<ComputerHistoryEntry>,
    history_index: usize,
    remove_confirm: Option<PendingRemoval>,
    computers: BTreeMap<EnvironmentId, ComputerSessionEntry>,
    place: AccountPlace,
}

impl ComputersState {
    fn build_snapshot(&self, revision: u64) -> ComputersSnapshot {
        let mut entries: Vec<ComputerEntrySnapshot> = self
            .computers
            .values()
            .map(ComputerSessionEntry::to_snapshot)
            .collect();
        // Keep `This computer` first, then remote computers sorted by display name (`DP-035`).
        entries.sort_by(|a, b| {
            b.is_self
                .cmp(&a.is_self)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.environment_id.as_ref().cmp(b.environment_id.as_ref()))
        });

        let (settings_only, entries) = entries.into_iter().partition(|entry| {
            self.computers
                .get(entry.environment_id.as_ref())
                .is_some_and(|session| session.settings_only(self.shows_development))
        });

        let mut inbox = Vec::new();
        for entry in self.computers.values() {
            for item in &entry.inbox.entries {
                let space_name = entry
                    .catalog
                    .as_ref()
                    .and_then(|cat| find_space_name_for_terminal(cat, &item.terminal_id))
                    .unwrap_or_default();
                inbox.push(ComputerInboxEntrySnapshot {
                    environment_id: entry.environment_id.clone().into(),
                    computer_name: entry.name.clone(),
                    core_id: item.core_id.clone().into(),
                    terminal_id: item.terminal_id.clone().into(),
                    title: item.title.clone(),
                    agent: item.agent.clone(),
                    state: item.state.clone(),
                    group: item.group.clone(),
                    space_name,
                });
            }
        }

        let (remove_confirm_environment_id, remove_confirm_name) = match &self.remove_confirm {
            Some(pending) => (Some(pending.environment_id.clone()), pending.name.clone()),
            None => (None, String::new()),
        };

        let can_go_back = self.history_index > 0;
        let can_go_forward = self.history_index + 1 < self.history.len();

        ComputersSnapshot {
            signed_in: self.signed_in,
            listed: self.listed,
            quota: self.quota,
            active_environment_id: self.active_environment_id.clone().into(),
            active_space_id: self.active_space_id.clone().into(),
            active_pane_id: self.active_pane_id.clone().into(),
            active_terminal_id: self.active_terminal_id.clone().into(),
            opening: self.opening,
            opening_environment_id: self.opening_environment_id.clone().into(),
            can_go_back,
            can_go_forward,
            remove_confirm_environment_id: remove_confirm_environment_id.into(),
            remove_confirm_name,
            computers: entries,
            settings_only,
            inbox,
            conflict: self.place.to_snapshot(),
            revision,
        }
    }
}

fn find_space_name_for_terminal(
    catalog: &EnvironmentCatalog,
    terminal_id: &TerminalId,
) -> Option<String> {
    for target in &catalog.targets {
        for space in &target.spaces {
            for tab in &space.tabs {
                if tab.panes.iter().any(|p| &p.terminal_id == terminal_id) {
                    return Some(space.name.clone());
                }
            }
        }
    }
    None
}

/// Waits until the pane's control state satisfies `reached`, or until `deadline`.
async fn wait_for_control_state(
    pane: &TerminalPane,
    deadline: tokio::time::Instant,
    reached: impl Fn(ControlPhase) -> bool,
) {
    let mut view = pane.subscribe_view_model();
    let settled = view.wait_for(|model| reached(model.control_state));
    let _ = tokio::time::timeout_at(deadline, settled).await;
}

fn relay_target(env_info: &AccountEnvironment, relay_origin: &ServiceOrigin) -> RelayTarget {
    RelayTarget {
        environment_id: env_info.id.clone(),
        environment_name: env_info.name.clone(),
        relay_origin: relay_origin.clone(),
        public_key: env_info.public_key.clone(),
        channel_key_certificate: env_info.channel_key_certificate.clone(),
    }
}

fn remote_client_options() -> EnvironmentClientOptions {
    EnvironmentClientOptions {
        rpc_timeout: Duration::from_secs(10),
        ..Default::default()
    }
}

fn resolve_device_label_name() -> String {
    let raw = ["SIGO_COMPUTER_NAME", "HOSTNAME"]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .find(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "Sigo Desktop".to_owned());
    sanitize_computer_label(&raw)
}

struct ComputersInner {
    account: AccountController,
    workbench: WorkbenchManager,
    credentials: Arc<AccountRelayCredentials>,
    state: Mutex<ComputersState>,
    snapshot_tx: watch::Sender<ComputersSnapshot>,
    revision: AtomicU64,
    runtime_handle: tokio::runtime::Handle,
    watcher_tracker: TaskTracker,
    watcher_shutdown: CancellationToken,
    window_pause: Mutex<CancellationToken>,
    window_suspended: AtomicBool,
    /// Computers that a window beside the workbench uses, with how many use each.
    held: Mutex<BTreeMap<EnvironmentId, usize>>,
    /// Held from reading the Account's list until its answer is in `state`, and while the person
    /// takes the place of this Computer, so that a list read before that does not undo it.
    account_sync: tokio::sync::Mutex<()>,
}

/// Process-wide multi-computer session coordinator for `sigo-native` (`SIGO-1055`).
#[derive(Clone)]
pub struct ComputersManager {
    inner: Arc<ComputersInner>,
}

/// What happens to the Computers that a window beside the workbench uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HeldComputers {
    Keep,
    Release,
}

/// See [`ComputersManager::hold_while_windowless`].
pub(crate) struct ComputerHold {
    computers: ComputersManager,
    environment_id: EnvironmentId,
}

impl Drop for ComputerHold {
    fn drop(&mut self) {
        let inner = &self.computers.inner;
        let mut held = inner.held();
        if let Some(count) = held.get_mut(&self.environment_id) {
            *count -= 1;
            if *count > 0 {
                return;
            }
        }
        held.remove(&self.environment_id);
        if !inner.window_suspended.load(Ordering::Acquire) {
            return;
        }
        // The workbench window closed in the meantime, and this was the last use.
        let client = inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .computers
            .get_mut(&self.environment_id)
            .filter(|entry| !entry.is_self)
            .and_then(|entry| entry.client.take());
        drop(held);
        if let Some(client) = client {
            drop(
                inner
                    .runtime_handle
                    .spawn(async move { client.shutdown().await }),
            );
        }
    }
}

impl ComputersInner {
    fn held(&self) -> std::sync::MutexGuard<'_, BTreeMap<EnvironmentId, usize>> {
        self.held
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl ComputersManager {
    /// Creates a new `ComputersManager` wired to `account` and `workbench`.
    #[must_use]
    pub fn new(
        runtime: &ShellRuntime,
        account: AccountController,
        workbench: WorkbenchManager,
    ) -> Self {
        let initial_signed_in = account.snapshot().phase == "signedIn";
        let device_name = resolve_device_label_name();
        let credentials = Arc::new(AccountRelayCredentials::new(account.clone(), device_name));

        let initial_state = ComputersState {
            shows_development: development_build(),
            signed_in: initial_signed_in,
            listed: false,
            quota: 0,
            active_environment_id: None,
            active_space_id: None,
            active_pane_id: None,
            active_terminal_id: None,
            opening: false,
            opening_environment_id: None,
            history: Vec::new(),
            history_index: 0,
            remove_confirm: None,
            computers: BTreeMap::new(),
            place: AccountPlace::default(),
        };
        let initial_snapshot = initial_state.build_snapshot(0);
        let (snapshot_tx, _) = watch::channel(initial_snapshot);

        let manager = Self {
            inner: Arc::new(ComputersInner {
                account,
                workbench,
                credentials,
                state: Mutex::new(initial_state),
                snapshot_tx,
                revision: AtomicU64::new(0),
                runtime_handle: runtime.handle(),
                watcher_tracker: TaskTracker::new(),
                watcher_shutdown: CancellationToken::new(),
                window_pause: Mutex::new(CancellationToken::new()),
                window_suspended: AtomicBool::new(false),
                held: Mutex::default(),
                account_sync: tokio::sync::Mutex::default(),
            }),
        };
        manager
            .inner
            .account
            .bind_device_trust(Arc::new(SignOutTrust {
                inner: Arc::downgrade(&manager.inner),
            }));
        manager
    }

    fn replace_window_pause_token(&self) -> CancellationToken {
        let mut guard = self
            .inner
            .window_pause
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let next = CancellationToken::new();
        std::mem::replace(&mut *guard, next)
    }

    /// Releases remote Relay watchers/clients and pauses computer sync when the last window closes.
    pub async fn pause_window_work(&self) {
        if self.inner.window_suspended.swap(true, Ordering::AcqRel) {
            return;
        }
        self.replace_window_pause_token().cancel();
        self.release_remote_clients(HeldComputers::Keep).await;
        let _ = self.publish_snapshot();
    }

    /// Closes the terminals and channels of every remote computer, and leaves this computer alone.
    async fn release_remote_clients(&self, held_computers: HeldComputers) {
        let (sessions, clients) = {
            let held = self.inner.held();
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let mut sessions = Vec::new();
            let mut clients = Vec::new();
            for entry in state.computers.values_mut() {
                if !entry.is_self {
                    if let Some(session) = entry.terminal_session.take() {
                        sessions.push(session);
                    }
                    let keep = held_computers == HeldComputers::Keep
                        && held.contains_key(&entry.environment_id);
                    if !keep && let Some(client) = entry.client.take() {
                        clients.push(client);
                    }
                }
            }
            (sessions, clients)
        };
        for session in sessions {
            session.shutdown().await;
        }
        for client in clients {
            client.shutdown().await;
        }
    }

    /// Reconciles remote computers again after the workbench window reopens.
    pub async fn resume_window_work(&self) {
        if !self.inner.window_suspended.swap(false, Ordering::AcqRel) {
            return;
        }
        if !self.inner.workbench.window_demand().is_open() {
            return;
        }
        let _ = self.replace_window_pause_token();
        // The clients that were held lost their watchers with the window.
        let kept: Vec<(EnvironmentId, EnvironmentClient)> = {
            let state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let remote = state.computers.values().filter(|entry| !entry.is_self);
            remote
                .filter_map(|entry| Some((entry.environment_id.clone(), entry.client.clone()?)))
                .collect()
        };
        for (environment_id, client) in kept {
            self.spawn_remote_watcher(environment_id, client);
        }
        if self.inner.account.snapshot().phase == "signedIn" {
            let _ = self.refresh_computers().await;
        }
    }

    /// Keeps the connection to a Computer when the workbench window closes, until the hold is
    /// dropped.
    pub(crate) fn hold_while_windowless(&self, environment_id: &EnvironmentId) -> ComputerHold {
        let mut held = self.inner.held();
        *held.entry(environment_id.to_owned()).or_default() += 1;
        ComputerHold {
            computers: self.clone(),
            environment_id: environment_id.to_owned(),
        }
    }

    /// Starts the tracked account-sync background task:
    /// - Links the local Host daemon immediately on sign-in (`DP-037`, `DP-038`).
    /// - Lists the local Host as this computer once it connects, signed in or not.
    /// - Reconciles `My computers` and opens one Relay Secure channel per remote computer.
    /// - Tears down remote sessions once signed out. The device key stays: an expired session is not
    ///   a sign-out (ADR-0098), and an explicit one deletes the key through `DeviceTrustPort`.
    pub fn start_background(&self, runtime: &ShellRuntime) {
        let manager = self.clone();
        let mut account_rx = self.inner.account.subscribe();
        let mut environment_rx = self.inner.workbench.subscribe_environment();
        // The local Host may have connected before this subscription.
        environment_rx.mark_changed();
        let mut superseded_rx = self.inner.workbench.subscribe_superseded();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let initial = account_rx.borrow().clone();
            let mut last_phase = initial.phase;
            let mut last_service_origin = initial.service_origin;
            if last_phase == "signedIn" {
                let _ = manager.on_signed_in().await;
            }
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    res = environment_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let connected = environment_rx.borrow_and_update().is_some();
                        // Only a refresh marks the local Host as this computer and names it, also
                        // while signed out. Signed in, it opens Relay channels: not without a window.
                        if connected
                            && (last_phase != "signedIn"
                                || manager.inner.workbench.window_demand().is_open())
                        {
                            let _ = manager.refresh_computers().await;
                        }
                        continue;
                    }
                    res = superseded_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        // Reopening the window refreshes too.
                        if last_phase == "signedIn"
                            && manager.inner.workbench.window_demand().is_open()
                        {
                            let _ = manager.refresh_computers().await;
                        }
                        continue;
                    }
                    res = account_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                    }
                }
                let next = account_rx.borrow_and_update().clone();
                if next.service_origin != last_service_origin {
                    last_service_origin = next.service_origin.clone();
                    manager.inner.credentials.invalidate_cache();
                }
                if next.phase == last_phase {
                    continue;
                }
                last_phase = next.phase.clone();
                if next.phase == "signedIn" {
                    manager
                        .inner
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .place
                        .begin_sign_in();
                    if manager.inner.workbench.window_demand().is_open() {
                        if let Err(err) = manager.on_signed_in().await {
                            tracing::debug!(error = %err, "post-sign-in computer sync deferred");
                        }
                    } else {
                        let mut state = manager
                            .inner
                            .state
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        state.signed_in = true;
                    }
                } else if next.phase == "signedOut" {
                    manager.on_signed_out().await;
                }
            }
        });

        let window_manager = self.clone();
        let window_shutdown = runtime.shutdown_token();
        let mut window_changes = WindowDemandWatcher::new(&self.inner.workbench.window_demand());
        runtime.spawn_tracked(async move {
            loop {
                tokio::select! {
                    () = window_shutdown.cancelled() => break,
                    changed = window_changes.next_change() => match changed {
                        Some(true) => window_manager.resume_window_work().await,
                        Some(false) => window_manager.pause_window_work().await,
                        None => break,
                    }
                }
            }
        });
    }

    /// Returns the latest acyclic view-model snapshot.
    #[must_use]
    pub fn snapshot(&self) -> ComputersSnapshot {
        self.inner.snapshot_tx.borrow().clone()
    }

    /// Subscribes to `ComputersSnapshot` updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ComputersSnapshot> {
        self.inner.snapshot_tx.subscribe()
    }

    /// Links the local Host daemon (if reachable) and reconciles `My computers` from Service.
    async fn on_signed_in(&self) -> Result<ComputersSnapshot, ShellError> {
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.signed_in = true;
        }
        self.refresh_computers().await
    }

    async fn on_signed_out(&self) {
        let (sessions_to_close, clients_to_close) = {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.signed_in = false;
            state.listed = false;
            state.quota = 0;
            state.place.sign_out();
            state.remove_confirm = None;
            state.opening = false;
            state.opening_environment_id = None;
            let mut sessions = Vec::new();
            let mut clients = Vec::new();
            let remote_ids: Vec<EnvironmentId> = state
                .computers
                .iter()
                .filter(|(_, entry)| !entry.is_self)
                .map(|(id, _)| id.clone())
                .collect();
            for id in remote_ids {
                if let Some(entry) = state.computers.remove(&id) {
                    if let Some(session) = entry.terminal_session {
                        sessions.push(session);
                    }
                    if let Some(client) = entry.client {
                        clients.push(client);
                    }
                }
            }
            (sessions, clients)
        };

        for session in sessions_to_close {
            session.shutdown().await;
        }
        for client in clients_to_close {
            client.shutdown().await;
        }
        self.publish_snapshot();
    }

    /// Links the local Host daemon to the signed-in Account via `CoreManagementService/LinkAccount`
    /// so external CLI Host daemons and dev-mode daemons connect to the Relay immediately
    /// (`DP-037`, `DP-038`).
    pub async fn link_local_daemon_if_available(&self) -> Result<bool, ShellError> {
        let _sync = self.inner.account_sync.lock().await;
        Ok(self.link_local_daemon(None).await == LinkAnswer::Linked)
    }

    /// `replaces` is the generation of the link that the person agreed to replace.
    async fn link_local_daemon(&self, replaces: Option<&str>) -> LinkAnswer {
        let Ok(bearer) = self.inner.account.session_bearer().await else {
            return LinkAnswer::Failed;
        };
        let local_env = match self.inner.workbench.local_environment() {
            Some(env) => env,
            None => match self.inner.workbench.ensure_local_environment().await {
                Ok(env) => env,
                Err(_) => return LinkAnswer::Failed,
            },
        };
        let origin = self.inner.account.service_origin();
        match local_env
            .link_account(origin.as_str(), Some(bearer.expose_secret()), replaces)
            .await
        {
            Ok(result) => result.into(),
            Err(err) => {
                tracing::debug!(error = %err, "linking this computer failed");
                LinkAnswer::Failed
            }
        }
    }

    /// The local daemon's own view of its link on `service_origin`, or `None` when it does not
    /// answer.
    async fn local_link(&self, service_origin: &str) -> Option<LocalLink> {
        let local_env = match self.inner.workbench.local_environment() {
            Some(env) => env,
            None => self.inner.workbench.ensure_local_environment().await.ok()?,
        };
        let status = local_env.status().await.ok()?;
        Some(match status.link_state.as_str() {
            "linked" if status.service_origin == service_origin => LocalLink::Linked,
            "superseded" if status.service_origin == service_origin => LocalLink::Superseded,
            _ => LocalLink::Missing,
        })
    }

    /// Gives this Computer its place in the Account. `replaces` is the generation of the link that
    /// the person agreed to replace, or empty when the place was free.
    pub async fn take_account_place(&self, replaces: &str) -> TakePlaceResult {
        let answer = {
            let _sync = self.inner.account_sync.lock().await;
            let answer = self
                .link_local_daemon((!replaces.is_empty()).then_some(replaces))
                .await;
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match &answer {
                LinkAnswer::Linked => state.place.settle(None),
                LinkAnswer::Occupied(other) => state.place.ask_about(other.clone()),
                LinkAnswer::Full | LinkAnswer::Failed => {}
            }
            answer
        };
        self.publish_snapshot();
        let refreshed = match self.refresh_computers().await {
            Ok(_) => true,
            Err(err) => {
                tracing::debug!(error = %err, "computers refresh deferred");
                false
            }
        };
        match answer {
            LinkAnswer::Linked => TakePlaceResult::new("done"),
            LinkAnswer::Occupied(other) => TakePlaceResult::changed(other),
            LinkAnswer::Full => TakePlaceResult::new("full"),
            // The Service may have made the link although its answer was lost.
            LinkAnswer::Failed if refreshed && self.snapshot().conflict.is_none() => {
                TakePlaceResult::new("done")
            }
            LinkAnswer::Failed => TakePlaceResult::new("failed"),
        }
    }

    /// Finds out whether this Computer has its place in the Account, and links it when nobody has
    /// to be asked. Returns the list again when a link changed it.
    async fn settle_place<F>(
        &self,
        listed: AccountEnvironments,
        local_env_id: &EnvironmentId,
        service_client: &ServiceClient,
        list: impl Fn() -> F,
    ) -> Result<AccountEnvironments, ShellError>
    where
        F: Future<Output = Result<AccountEnvironments, ShellError>>,
    {
        let service_origin = self.inner.account.service_origin();
        // Without an answer nobody knows whether this Computer was replaced, and linking it could
        // take its place back unasked.
        let Some(link) = self.local_link(service_origin.as_str()).await else {
            return Ok(listed);
        };
        let settle = |conflict| {
            self.inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .place
                .settle(conflict);
        };
        let account_id = self.inner.account.snapshot().account_id;
        let Some(account) = account_id.as_ref() else {
            return Ok(listed);
        };
        let is_listed = listed
            .environments
            .iter()
            .any(|env| &env.id == local_env_id);
        let (step, signing_in) = {
            let state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            (
                state.place.next_step(link, is_listed, &listed.environments),
                state.place.is_signing_in(),
            )
        };
        let replaced = match step {
            PlaceStep::Listed => {
                settle(PlaceConflict::listed_twice(
                    &listed.environments,
                    local_env_id,
                ));
                return Ok(listed);
            }
            PlaceStep::Wait => return Ok(listed),
            PlaceStep::Link => false,
            PlaceStep::Replaced => true,
            PlaceStep::AskService => {
                let request = EnvironmentLinkStatusRequest {
                    environment_id: local_env_id.to_owned(),
                    account_id: account.clone(),
                    include_active: None,
                    public_key: None,
                };
                match service_client.environment_link_status(&request).await {
                    Ok(status) => status.superseded,
                    // Unknown, so the next refresh asks again instead of taking the place back.
                    Err(err) => {
                        tracing::debug!(error = %err, "the place of this computer is unknown");
                        return Ok(listed);
                    }
                }
            }
        };
        if replaced {
            let store = EnvironmentStore::new(self.inner.workbench.state_dir());
            let origin = resolve_environment_origin(&store, service_origin.as_str(), account)
                .await
                .ok();
            if self.inner.account.service_origin() != service_origin
                || self.inner.account.snapshot().account_id != account_id
            {
                return Ok(listed);
            }
            settle(Some(PlaceConflict::replaced(
                &listed.environments,
                origin.as_ref(),
            )));
            return Ok(listed);
        }
        match self.link_local_daemon(None).await {
            LinkAnswer::Linked => {
                let listed = list().await?;
                settle(PlaceConflict::listed_twice(
                    &listed.environments,
                    local_env_id,
                ));
                Ok(listed)
            }
            LinkAnswer::Occupied(other) => {
                settle(Some(PlaceConflict::NotInAccount {
                    other: Some(other),
                    // Signing in again on a computer that was replaced is no news.
                    replaced: link != LocalLink::Missing && !signing_in,
                }));
                Ok(listed)
            }
            // No answer about the place: what this app knew still holds.
            LinkAnswer::Full | LinkAnswer::Failed => Ok(listed),
        }
    }

    /// Refreshes `My computers` from Service and reconciles local + remote Relay sessions.
    #[expect(clippy::too_many_lines, reason = "split in SIGO-1256")]
    pub async fn refresh_computers(&self) -> Result<ComputersSnapshot, ShellError> {
        let signed_in = self.inner.account.snapshot().phase == "signedIn";
        let local_env = self.inner.workbench.local_environment();
        let local_catalog = if let Some(ref env) = local_env {
            env.get_catalog().await.ok()
        } else {
            None
        };
        let local_inbox = if let Some(ref env) = local_env {
            env.get_inbox().await.unwrap_or_default()
        } else {
            EnvironmentInbox::default()
        };
        let local_env_id = local_catalog
            .as_ref()
            .map(|c| c.environment_id.clone())
            .or_else(|| local_env.as_ref()?.snapshot().environment_id);

        if !signed_in {
            {
                let mut state = self
                    .inner
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                state.signed_in = false;
                state.listed = false;
                if let Some(local_env_id) = local_env_id {
                    let local_name = local_catalog
                        .as_ref()
                        .map(|c| c.name.clone())
                        .filter(|n| !n.is_empty())
                        .unwrap_or_else(|| "This computer".to_owned());
                    let entry = state
                        .computers
                        .entry(local_env_id.clone())
                        .or_insert_with(|| ComputerSessionEntry {
                            environment_id: local_env_id.clone(),
                            name: local_name.clone(),
                            is_self: true,
                            development: false,
                            update_by: None,
                            service_online: false,
                            last_seen_at_ms: None,
                            latency_ms: None,
                            generation: String::new(),
                            status: ComputerStatus::Online,
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            client: local_env.clone(),
                            terminal_session: None,
                            catalog: None,
                            inbox: EnvironmentInbox::default(),
                            panes: BTreeMap::new(),
                        });
                    entry.is_self = true;
                    entry.name = local_name;
                    entry.status = ComputerStatus::Online;
                    entry.client = local_env;
                    if let Some(cat) = local_catalog {
                        entry.catalog = Some(cat);
                    }
                    entry.inbox = local_inbox;
                }
            }
            return Ok(self.publish_snapshot());
        }

        let service_origin = self.inner.account.service_origin();
        let service_client = ServiceClient::new(service_origin.clone())
            .map_err(|err| ShellError::Account(err.to_string()))?;
        let bearer = self.inner.account.session_bearer().await?;
        let list = || async {
            service_client
                .list_environments(bearer.expose_secret())
                .await
                .map_err(|err| ShellError::Account(err.to_string()))
        };
        let sync = self.inner.account_sync.lock().await;
        let listed = match local_env_id.as_ref() {
            Some(id) => {
                self.settle_place(list().await?, id, &service_client, list)
                    .await?
            }
            None => list().await?,
        };
        let meta = service_client
            .discover()
            .await
            .map_err(|err| ShellError::Account(err.to_string()))?;
        let relay_origin = meta
            .relay_origin()
            .map_err(|err| ShellError::Account(err.to_string()))?;

        // Reconcile listed environments into state; spawn watchers for newly discovered remotes.
        let mut new_watchers: Vec<(EnvironmentId, EnvironmentClient)> = Vec::new();
        let mut removed_clients: Vec<(Option<TerminalSession>, Option<EnvironmentClient>)> =
            Vec::new();
        let mut connected_remotes: Vec<(EnvironmentId, EnvironmentClient)> = Vec::new();

        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.signed_in = true;
            state.listed = true;
            state.quota = listed.quota;

            let shows_development = state.shows_development;
            let listed_ids: Vec<EnvironmentId> =
                listed.environments.iter().map(|e| e.id.clone()).collect();
            let stale_remote_ids: Vec<EnvironmentId> = state
                .computers
                .iter()
                .filter(|(id, entry)| {
                    // One that turns out to be a development instance is listed again below,
                    // without its connection.
                    let disconnects = entry.client.is_some()
                        && !shows_development
                        && listed
                            .environments
                            .iter()
                            .any(|env| env.id == **id && env.is_development());
                    !entry.is_self && (!listed_ids.contains(id) || disconnects)
                })
                .map(|(id, _)| id.clone())
                .collect();
            for stale_id in stale_remote_ids {
                if let Some(removed) = state.computers.remove(&stale_id) {
                    removed_clients.push((removed.terminal_session, removed.client));
                }
            }

            // Ensure local computer is present even if not yet linked on Service.
            if let Some(local_env_id) = local_env_id.as_ref().filter(|id| !listed_ids.contains(*id))
            {
                let local_name = local_catalog
                    .as_ref()
                    .map(|c| c.name.clone())
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| "This computer".to_owned());
                let entry = state
                    .computers
                    .entry(local_env_id.clone())
                    .or_insert_with(|| ComputerSessionEntry {
                        environment_id: local_env_id.clone(),
                        name: local_name.clone(),
                        is_self: true,
                        development: false,
                        update_by: None,
                        service_online: false,
                        last_seen_at_ms: None,
                        latency_ms: None,
                        generation: String::new(),
                        status: ComputerStatus::Online,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        client: local_env.clone(),
                        terminal_session: None,
                        catalog: None,
                        inbox: EnvironmentInbox::default(),
                        panes: BTreeMap::new(),
                    });
                entry.is_self = true;
                entry.client.clone_from(&local_env);
                if let Some(ref cat) = local_catalog {
                    entry.catalog = Some(cat.clone());
                }
                entry.inbox = local_inbox.clone();
            }

            for env_info in &listed.environments {
                let is_self = local_env_id.as_ref() == Some(&env_info.id);
                if is_self {
                    let entry = state
                        .computers
                        .entry(env_info.id.clone())
                        .or_insert_with(|| ComputerSessionEntry {
                            environment_id: env_info.id.clone(),
                            name: env_info.name.clone(),
                            is_self: true,
                            development: env_info.is_development(),
                            update_by: env_info.update_by.clone(),
                            service_online: env_info.online,
                            last_seen_at_ms: sigo_shell_client::parse_last_seen_at_ms(
                                env_info.last_seen_at.as_ref(),
                            ),
                            latency_ms: env_info.latency_ms,
                            generation: env_info.generation.clone().unwrap_or_default(),
                            status: ComputerStatus::Online,
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            client: local_env.clone(),
                            terminal_session: None,
                            catalog: None,
                            inbox: EnvironmentInbox::default(),
                            panes: BTreeMap::new(),
                        });
                    entry.is_self = true;
                    entry.name.clone_from(&env_info.name);
                    entry.development = env_info.is_development();
                    entry.update_by.clone_from(&env_info.update_by);
                    entry.service_online = env_info.online;
                    entry.last_seen_at_ms =
                        sigo_shell_client::parse_last_seen_at_ms(env_info.last_seen_at.as_ref());
                    entry.latency_ms = env_info.latency_ms;
                    entry.generation = env_info.generation.clone().unwrap_or_default();
                    entry.status = ComputerStatus::Online;
                    entry.client.clone_from(&local_env);
                    if let Some(ref cat) = local_catalog {
                        entry.catalog = Some(cat.clone());
                    }
                    entry.inbox = local_inbox.clone();
                    continue;
                }

                let connects = env_info.online && (shows_development || !env_info.is_development());
                let without_client = if env_info.online {
                    ComputerStatus::Online
                } else {
                    ComputerStatus::Offline
                };

                // Remote computer: maintain ONE `EnvironmentClient` (one Noise NK Secure channel,
                // ADR-0066) per remote Environment!
                let existing = state.computers.get_mut(&env_info.id);
                if let Some(entry) = existing {
                    entry.name.clone_from(&env_info.name);
                    entry.development = env_info.is_development();
                    entry.update_by.clone_from(&env_info.update_by);
                    entry.service_online = env_info.online;
                    entry.last_seen_at_ms =
                        sigo_shell_client::parse_last_seen_at_ms(env_info.last_seen_at.as_ref());
                    entry.latency_ms = env_info.latency_ms;
                    entry.generation = env_info.generation.clone().unwrap_or_default();
                    if let Some(client) = entry.client.clone() {
                        let snap = client.snapshot();
                        apply_connection_snapshot(entry, &snap);
                        if snap.connected {
                            connected_remotes.push((env_info.id.clone(), client));
                        } else if env_info.online && snap.relay_access != RelayAccessInfo::Revoked {
                            client.request_reconnect();
                        }
                    } else if connects {
                        let client = self.spawn_remote_client(env_info, &relay_origin);
                        entry.client = Some(client.clone());
                        entry.status = ComputerStatus::Connecting;
                        new_watchers.push((env_info.id.clone(), client));
                    } else {
                        entry.status = without_client;
                    }
                } else {
                    let (client_opt, status) = if connects {
                        let client = self.spawn_remote_client(env_info, &relay_origin);
                        new_watchers.push((env_info.id.clone(), client.clone()));
                        (Some(client), ComputerStatus::Connecting)
                    } else {
                        (None, without_client)
                    };
                    state.computers.insert(
                        env_info.id.clone(),
                        ComputerSessionEntry {
                            environment_id: env_info.id.clone(),
                            name: env_info.name.clone(),
                            is_self: false,
                            development: env_info.is_development(),
                            update_by: env_info.update_by.clone(),
                            service_online: env_info.online,
                            last_seen_at_ms: sigo_shell_client::parse_last_seen_at_ms(
                                env_info.last_seen_at.as_ref(),
                            ),
                            latency_ms: env_info.latency_ms,
                            generation: env_info.generation.clone().unwrap_or_default(),
                            status,
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            client: client_opt,
                            terminal_session: None,
                            catalog: None,
                            inbox: EnvironmentInbox::default(),
                            panes: BTreeMap::new(),
                        },
                    );
                }
            }
        }

        drop(sync);

        for (session, client) in removed_clients {
            if let Some(session) = session {
                session.shutdown().await;
            }
            if let Some(client) = client {
                client.shutdown().await;
            }
        }

        for (env_id, client) in new_watchers {
            self.spawn_remote_watcher(env_id, client);
        }

        for (env_id, client) in connected_remotes {
            self.refresh_remote_metadata(&env_id, &client).await;
        }

        Ok(self.publish_snapshot())
    }

    fn spawn_remote_client(
        &self,
        env_info: &AccountEnvironment,
        relay_origin: &ServiceOrigin,
    ) -> EnvironmentClient {
        let credentials = Arc::<AccountRelayCredentials>::clone(&self.inner.credentials);
        EnvironmentClient::start_relay(
            relay_target(env_info, relay_origin),
            credentials,
            remote_client_options(),
        )
    }

    fn spawn_remote_watcher(&self, env_id: EnvironmentId, client: EnvironmentClient) {
        let manager = self.clone();
        let mut rx = client.subscribe();
        let shutdown = self.inner.watcher_shutdown.clone();
        let window_pause = self
            .inner
            .window_pause
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let _guard = self.inner.runtime_handle.enter();
        drop(self.inner.watcher_tracker.spawn(async move {
            loop {
                let snap = rx.borrow_and_update().clone();
                let became_connected = {
                    let mut state = manager
                        .inner
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    if let Some(entry) = state.computers.get_mut(&env_id) {
                        let was_online = entry.status == ComputerStatus::Online;
                        apply_connection_snapshot(entry, &snap);
                        !was_online && snap.connected
                    } else {
                        break;
                    }
                };
                manager.publish_snapshot();
                if became_connected {
                    manager.refresh_remote_metadata(&env_id, &client).await;
                }
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    () = window_pause.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                }
            }
        }));
    }

    async fn refresh_remote_metadata(&self, env_id: &EnvironmentId, client: &EnvironmentClient) {
        let catalog_res = client.get_catalog().await;
        let inbox_res = client.get_inbox().await;
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(entry) = state.computers.get_mut(env_id) {
                match catalog_res {
                    Ok(cat) => {
                        entry.catalog = Some(cat);
                        entry.status = ComputerStatus::Online;
                        entry.verification_code.clear();
                        entry.pending_expires_at_ms = 0;
                    }
                    Err(ref err) => {
                        let snap = client.snapshot();
                        apply_connection_snapshot(entry, &snap);
                        tracing::debug!(%env_id, error = %err, "remote catalog refresh failed");
                    }
                }
                if let Ok(inbox) = inbox_res {
                    entry.inbox = inbox;
                }
            }
        }
        self.publish_snapshot();
    }

    /// Explicitly retries a refused or offline remote computer (`DP-032`).
    pub async fn retry_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ShellError> {
        let client = {
            let state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state
                .computers
                .get(environment_id)
                .and_then(|entry| entry.client.clone())
        };
        let Some(client) = client else {
            return self.refresh_computers().await;
        };
        let _ = client.retry_connect().await;
        let snap = client.snapshot();
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(entry) = state.computers.get_mut(environment_id) {
                apply_connection_snapshot(entry, &snap);
            }
        }
        if snap.connected {
            self.refresh_remote_metadata(environment_id, &client).await;
        }
        Ok(self.publish_snapshot())
    }

    /// Polls a remote computer's catalog (used to observe live revocations or remote updates).
    pub async fn poll_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ShellError> {
        let client = {
            let state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state
                .computers
                .get(environment_id)
                .and_then(|entry| entry.client.clone())
        };
        let Some(client) = client else {
            return Err(ShellError::Workbench(format!(
                "computer not found: {environment_id}"
            )));
        };
        self.refresh_remote_metadata(environment_id, &client).await;
        Ok(self.snapshot())
    }

    /// Opens a terminal on any local or remote Computer with atomic switch gating (`DP-033`, `DP-036`).
    pub async fn open_terminal(
        &self,
        req: OpenComputerTerminalRequest,
    ) -> Result<OpenComputerTerminalResult, ShellError> {
        let (client, existing_session, existing_pane, is_self) = {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let entry = state.computers.get(&req.environment_id).ok_or_else(|| {
                ShellError::Workbench(format!("computer not found: {}", req.environment_id))
            })?;
            if !entry.is_self && entry.status != ComputerStatus::Online {
                return Err(ShellError::Workbench(format!(
                    "computer {} is not online ({})",
                    entry.name,
                    entry.status.label()
                )));
            }
            let client = entry.client.clone().ok_or_else(|| {
                ShellError::Workbench(format!(
                    "computer {} has no active connection",
                    req.environment_id
                ))
            })?;
            let existing_session = entry.terminal_session.clone();
            let existing_pane = req
                .pane_id
                .as_ref()
                .and_then(|pid| entry.panes.get(pid).cloned());
            let is_self = entry.is_self;
            state.opening = true;
            state.opening_environment_id = Some(req.environment_id.clone());
            (client, existing_session, existing_pane, is_self)
        };
        self.publish_snapshot();

        // Ensure catalog is up to date so we resolve `(core_id, terminal_id, space_id)` cleanly.
        let catalog = match client.get_catalog().await {
            Ok(cat) => {
                let mut state = self
                    .inner
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if let Some(entry) = state.computers.get_mut(&req.environment_id) {
                    entry.catalog = Some(cat.clone());
                }
                cat
            }
            Err(err) => {
                self.clear_opening();
                return Err(ShellError::Workbench(err.to_string()));
            }
        };

        let target = if let Some(ref cid) = req.core_id {
            catalog.targets.iter().find(|t| &t.id == cid)
        } else {
            catalog
                .targets
                .iter()
                .find(|t| t.status == "ready")
                .or_else(|| catalog.targets.first())
        };
        let Some(target) = target else {
            self.clear_opening();
            return Err(ShellError::Workbench(format!(
                "no core target available on {}",
                req.environment_id
            )));
        };
        let core_id = target.id.clone();

        let (resolved_space_id, resolved_terminal_id) =
            resolve_space_and_terminal(target, req.space_id.as_ref(), req.terminal_id.as_ref())
                .ok_or_else(|| {
                    self.clear_opening();
                    ShellError::Workbench(format!(
                        "no terminal available on computer {}",
                        req.environment_id
                    ))
                })?;

        let pane_id = if let Some(pane) = req.pane_id {
            pane
        } else {
            format!("remote-{}-{resolved_terminal_id}", req.environment_id)
                .parse::<PaneId>()
                .map_err(|_| {
                    self.clear_opening();
                    ShellError::InvalidIntent(
                        "Refresh My computers and choose the terminal again.".into(),
                    )
                })?
        };

        let session = match existing_session {
            Some(s) => s,
            None => match TerminalSession::connect(&client).await {
                Ok(created) => {
                    let mut state = self
                        .inner
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    if let Some(entry) = state.computers.get_mut(&req.environment_id) {
                        entry.terminal_session = Some(created.clone());
                    }
                    created
                }
                Err(err) => {
                    self.clear_opening();
                    return Err(ShellError::Workbench(err.to_string()));
                }
            },
        };

        let pane = if let Some(existing) = existing_pane.or_else(|| session.pane(&pane_id)) {
            existing
        } else {
            let mut cfg = TerminalPaneConfig::new(
                pane_id.clone(),
                TerminalAddress {
                    environment_id: if is_self {
                        catalog.environment_id.clone()
                    } else {
                        req.environment_id.clone()
                    },
                    core_id: core_id.clone(),
                    terminal_id: resolved_terminal_id.clone(),
                },
                req.cols
                    .zip(req.rows)
                    .map(|(cols, rows)| GridSize::new(cols, rows)),
            );
            cfg.visible = false;
            cfg.focused = false;
            match session.mount_pane(cfg, TerminalStreamPriority::Interactive) {
                Ok(mounted) => mounted,
                Err(err) => {
                    self.clear_opening();
                    return Err(ShellError::Workbench(err.to_string()));
                }
            }
        };

        // Atomic switch (`DP-036`): wait for `Mounted` while holding the prior active scene
        // unchanged and gating input. A pane without a measured grid mounts only once it shows.
        let wait_ms = req
            .wait_for_first_frame_ms
            .unwrap_or(DEFAULT_OPEN_FRAME_WAIT_MS);
        let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
        if !pane.awaits_first_mount() {
            wait_for_control_state(&pane, deadline, |state| {
                !matches!(state, ControlPhase::Mounting | ControlPhase::Unmounted)
            })
            .await;
        }

        // Commit atomic switch: hide prior pane (keeping its session mounted in background!) and
        // show + focus the new pane.
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(prev_env) = state.active_environment_id.as_ref()
                && let Some(prev_pane_id) = state.active_pane_id.as_ref()
                && (prev_env != &req.environment_id || prev_pane_id != &pane_id)
                && let Some(prev_entry) = state.computers.get(prev_env)
                && let Some(prev_pane) = prev_entry.panes.get(prev_pane_id)
            {
                prev_pane.set_visible(false);
                prev_pane.set_focused(false);
            }

            pane.set_visible(true);
            pane.set_focused(true);

            if let Some(entry) = state.computers.get_mut(&req.environment_id) {
                entry.panes.insert(pane_id.clone(), Arc::clone(&pane));
            }
            state.active_environment_id = Some(req.environment_id.clone());
            state.active_space_id = resolved_space_id.clone();
            state.active_pane_id = Some(pane_id.clone());
            state.active_terminal_id = Some(resolved_terminal_id.clone());
            state.opening = false;
            state.opening_environment_id = None;

            // Record cross-computer navigation history entry.
            let next_hist = ComputerHistoryEntry {
                environment_id: req.environment_id.clone(),
                space_id: resolved_space_id,
                pane_id: pane_id.clone(),
                terminal_id: resolved_terminal_id.clone(),
            };
            let is_same_as_current = state.history.get(state.history_index).is_some_and(|cur| {
                cur.environment_id == next_hist.environment_id && cur.pane_id == next_hist.pane_id
            });
            if !is_same_as_current {
                if !state.history.is_empty() && state.history_index + 1 < state.history.len() {
                    let keep = state.history_index + 1;
                    state.history.truncate(keep);
                }
                state.history.push(next_hist);
                state.history_index = state.history.len().saturating_sub(1);
            }
        }

        if req.take_control {
            pane.request_take();
            if !pane.awaits_first_mount() {
                wait_for_control_state(&pane, deadline, |state| state == ControlPhase::Controlled)
                    .await;
            }
        }

        let snapshot = self.publish_snapshot();
        let vm = pane.view_model();
        Ok(OpenComputerTerminalResult {
            environment_id: req.environment_id,
            core_id,
            terminal_id: resolved_terminal_id,
            pane_id,
            control_state: vm.control_state.label().to_owned(),
            output_bytes: vm.output_bytes,
            snapshot,
        })
    }

    fn clear_opening(&self) {
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.opening = false;
            state.opening_environment_id = None;
        }
        self.publish_snapshot();
    }

    /// Navigates back in cross-computer history, reusing the background-mounted `TerminalSession`
    /// without remounting the underlying PTY (`DP-036`).
    pub fn history_back(&self) -> Result<ComputersSnapshot, ShellError> {
        self.navigate_history(-1)
    }

    /// Navigates forward in cross-computer history.
    pub fn history_forward(&self) -> Result<ComputersSnapshot, ShellError> {
        self.navigate_history(1)
    }

    fn navigate_history(&self, delta: isize) -> Result<ComputersSnapshot, ShellError> {
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let Some(next_idx) = state
                .history_index
                .checked_add_signed(delta)
                .filter(|index| *index < state.history.len())
            else {
                return Err(ShellError::InvalidIntent(
                    "no cross-computer history entry in that direction".to_owned(),
                ));
            };
            let Some(target) = state.history.get(next_idx).cloned() else {
                return Err(ShellError::InvalidIntent(
                    "no cross-computer history entry in that direction".to_owned(),
                ));
            };
            if let Some(prev_env) = state.active_environment_id.as_ref()
                && let Some(prev_pane_id) = state.active_pane_id.as_ref()
                && let Some(prev_entry) = state.computers.get(prev_env)
                && let Some(prev_pane) = prev_entry.panes.get(prev_pane_id)
            {
                prev_pane.set_visible(false);
                prev_pane.set_focused(false);
            }
            if let Some(next_entry) = state.computers.get(&target.environment_id)
                && let Some(next_pane) = next_entry.panes.get(&target.pane_id)
            {
                next_pane.set_visible(true);
                next_pane.set_focused(true);
                next_pane.request_take();
            }
            state.history_index = next_idx;
            state.active_environment_id = Some(target.environment_id);
            state.active_space_id = target.space_id;
            state.active_pane_id = Some(target.pane_id);
            state.active_terminal_id = Some(target.terminal_id);
        }
        Ok(self.publish_snapshot())
    }

    /// Sends text input to a mounted Computer pane (gated while an atomic switch is opening).
    pub fn send_pane_input(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        text: &str,
    ) -> Result<usize, ShellError> {
        let pane = self.lookup_pane_if_not_opening(environment_id, pane_id)?;
        Ok(pane.send_text(text))
    }

    /// Encodes and sends a keyboard event to a mounted Computer pane (taking control if Observing).
    pub fn send_pane_key(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        code: &str,
        text: Option<&str>,
        mods: Option<u16>,
    ) -> Result<usize, ShellError> {
        let pane = self.lookup_pane_if_not_opening(environment_id, pane_id)?;
        let (key, unshifted) = keys::from_w3c_code(code);
        let text_ref = text.unwrap_or("");
        let key_mods = KeyMods::from_bits(mods.unwrap_or(0));
        Ok(pane.send_key(
            &KeyInput {
                action: KeyAction::Press,
                key,
                mods: key_mods,
                consumed_mods: KeyMods::NONE,
                composing: false,
                text: text_ref,
                unshifted_codepoint: unshifted,
            },
            OptionAsAlt::True,
        ))
    }

    /// Uploads a base64-encoded image over the Relay / local rev-7 records stream (`DP-090`).
    pub async fn paste_pane_image(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        mime_type: &str,
        data_base64: &str,
        bracketed: bool,
    ) -> Result<String, ShellError> {
        let pane = self.lookup_pane_if_not_opening(environment_id, pane_id)?;
        let image_type = match mime_type {
            "image/png" => TerminalImageType::Png,
            "image/jpeg" => TerminalImageType::Jpeg,
            "image/gif" => TerminalImageType::Gif,
            "image/webp" => TerminalImageType::Webp,
            other => {
                return Err(ShellError::InvalidIntent(format!(
                    "unsupported image MIME type: {other}"
                )));
            }
        };
        let bytes = BASE64_STD
            .decode(data_base64)
            .map_err(|err| ShellError::InvalidIntent(format!("invalid base64 image: {err}")))?;
        let outcome = pane
            .paste_image(image_type, bytes, bracketed, DEFAULT_IMAGE_PASTE_TIMEOUT)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let label = match outcome {
            PasteResult::Done => "done",
            PasteResult::Rejected => "rejected",
            PasteResult::Unsupported => "unsupported",
            PasteResult::Invalid => "invalid",
            PasteResult::Failed => "failed",
            PasteResult::PathInvalid => "path_invalid",
        };
        Ok(label.to_owned())
    }

    /// Reads visible `sigo-vt` grid text from a mounted Computer pane.
    pub fn pane_grid_text(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
    ) -> Result<PaneGridSnapshot, ShellError> {
        let pane = self.lookup_pane(environment_id, pane_id)?;
        let grid = pane
            .grid_text()
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        Ok(PaneGridSnapshot {
            pane_id: grid.pane_id,
            cols: grid.cols,
            rows: grid.rows,
            lines: grid.lines,
            text: grid.text,
        })
    }

    /// Reads live stream & control-lease metrics from a mounted Computer pane.
    pub fn pane_metrics(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
    ) -> Result<PaneMetricsSnapshot, ShellError> {
        let pane = self.lookup_pane(environment_id, pane_id)?;
        let vm = pane.view_model();
        Ok(PaneMetricsSnapshot {
            pane_id: vm.pane_id,
            terminal_id: vm.terminal_id.into(),
            cols: vm.cols,
            rows: vm.rows,
            visible: vm.drawn,
            focused: vm.focused,
            control_state: vm.control_state.label().to_owned(),
            last_take: crate::state::last_take_label(&pane),
            render_count: 0,
            render_thread_alive: false,
            last_present_us: 0,
            mount_count: 0,
            render_thread_spawn_count: 0,
            output_bytes: vm.output_bytes,
            input_bytes: vm.input_bytes,
        })
    }

    /// Creates a new Space or terminal tab on `environment_id`'s core (`DP-034`).
    ///
    /// Refuses while the computer is pending approval, refused, or offline (`can_create == false`).
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub async fn create_terminal_on_computer(
        &self,
        environment_id: &EnvironmentId,
        core_id: Option<CoreId>,
        space_id: Option<SpaceId>,
        space_name: Option<String>,
        folder: Option<String>,
        worktree: Option<String>,
        command: Option<String>,
        name: Option<String>,
    ) -> Result<serde_json::Value, ShellError> {
        let client = self.require_writable_computer(environment_id)?;
        let catalog = client
            .get_catalog()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let target = match core_id {
            Some(ref cid) => catalog.targets.iter().find(|t| &t.id == cid),
            None => catalog
                .targets
                .iter()
                .find(|t| t.status == "ready")
                .or_else(|| catalog.targets.first()),
        }
        .ok_or_else(|| ShellError::Workbench(format!("no ready core on {environment_id}")))?;
        let resolved_core_id = target.id.clone();

        let layout = client
            .read_layout(&resolved_core_id)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let spec = CreateTerminalSpec {
            intent_id: uuid::Uuid::new_v4().to_string().parse().map_err(|_| {
                ShellError::InvalidIntent("Try creating the terminal again.".into())
            })?,
            space_name,
            folder,
            tab_space_id: space_id,
            worktree,
            command,
            name,
        };
        let outcome = client
            .create_terminal(&resolved_core_id, layout.version, spec)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;

        self.refresh_remote_metadata(environment_id, &client).await;

        Ok(match outcome {
            LayoutEditOutcome::Settled {
                version,
                created_tab_id,
                created_pane_id,
                focused_pane_id,
            } => serde_json::json!({
                "outcome": "settled",
                "coreId": resolved_core_id,
                "version": version,
                "createdTabId": created_tab_id,
                "createdPaneId": created_pane_id,
                "focusedPaneId": focused_pane_id,
            }),
            LayoutEditOutcome::Conflict { current_version } => serde_json::json!({
                "outcome": "conflict",
                "coreId": resolved_core_id,
                "currentVersion": current_version,
            }),
            LayoutEditOutcome::Rejected { code } => serde_json::json!({
                "outcome": "rejected",
                "coreId": resolved_core_id,
                "code": code,
            }),
        })
    }

    /// Renames an existing Space on `environment_id`'s core (`DP-034`).
    pub async fn rename_space_on_computer(
        &self,
        environment_id: &EnvironmentId,
        core_id: Option<CoreId>,
        space_id: &SpaceId,
        name: &str,
    ) -> Result<serde_json::Value, ShellError> {
        let client = self.require_writable_computer(environment_id)?;
        let catalog = client
            .get_catalog()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let resolved_core_id = match core_id {
            Some(cid) => cid,
            None => catalog
                .targets
                .iter()
                .find(|t| t.spaces.iter().any(|s| &s.id == space_id))
                .or_else(|| catalog.targets.first())
                .map(|t| t.id.clone())
                .ok_or_else(|| {
                    ShellError::Workbench(format!("no core found on {environment_id}"))
                })?,
        };
        let layout = client
            .read_layout(&resolved_core_id)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let outcome = client
            .rename_space(&resolved_core_id, layout.version, space_id, name)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        self.refresh_remote_metadata(environment_id, &client).await;

        Ok(match outcome {
            LayoutEditOutcome::Settled { version, .. } => serde_json::json!({
                "outcome": "settled",
                "version": version,
            }),
            LayoutEditOutcome::Conflict { current_version } => serde_json::json!({
                "outcome": "conflict",
                "currentVersion": current_version,
            }),
            LayoutEditOutcome::Rejected { code } => serde_json::json!({
                "outcome": "rejected",
                "code": code,
            }),
        })
    }

    /// Opens the confirmation dialog to remove an offline non-self computer from `My computers` (`DP-045`).
    pub fn request_remove_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ShellError> {
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let entry = state.computers.get(environment_id).ok_or_else(|| {
                ShellError::Workbench(format!("computer not found: {environment_id}"))
            })?;
            if entry.is_self || !entry.can_remove() {
                return Err(ShellError::InvalidIntent(format!(
                    "computer {} cannot be removed while online or local",
                    entry.name
                )));
            }
            state.remove_confirm = Some(PendingRemoval {
                environment_id: entry.environment_id.clone(),
                name: entry.name.clone(),
                generation: entry.generation.clone(),
            });
        }
        Ok(self.publish_snapshot())
    }

    /// Cancels a pending offline computer removal dialog.
    pub fn cancel_remove_computer(&self) -> ComputersSnapshot {
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.remove_confirm = None;
        }
        self.publish_snapshot()
    }

    /// Confirms removal of the pending offline computer via `DELETE /v1/account/environments/:id`
    /// guarded by `If-Match: "<generation>"` and only while it is offline (`DP-045`).
    pub async fn confirm_remove_computer(
        &self,
        environment_id: Option<&EnvironmentId>,
    ) -> Result<ComputersSnapshot, ShellError> {
        let pending = {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let pending = state.remove_confirm.take().ok_or_else(|| {
                ShellError::InvalidIntent("no pending computer removal confirmation".to_owned())
            })?;
            if let Some(expected) = environment_id
                && pending.environment_id != expected
            {
                state.remove_confirm = Some(pending);
                return Err(ShellError::InvalidIntent(
                    "remove confirmation target mismatch".to_owned(),
                ));
            }
            pending
        };

        let bearer = self.inner.account.session_bearer().await?;
        let service_client = ServiceClient::new(self.inner.account.service_origin())
            .map_err(|err| ShellError::Account(err.to_string()))?;
        service_client
            .remove_offline_environment(
                bearer.expose_secret(),
                &pending.environment_id,
                &pending.generation,
            )
            .await
            .map_err(|err| ShellError::Account(err.to_string()))?;

        self.refresh_computers().await
    }

    /// Lists devices and pending new-device approvals on a local or remote computer.
    pub async fn list_devices(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<EnvironmentDevicesInfo, ShellError> {
        let client = self.require_writable_computer(environment_id)?;
        client
            .list_devices()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Approves a pending device request on `environment_id`.
    pub async fn approve_device(
        &self,
        environment_id: &EnvironmentId,
        device_id: &DeviceId,
        expected_code: Option<&str>,
        expected_expires_at_ms: Option<i64>,
    ) -> Result<bool, ShellError> {
        let client = self.require_writable_computer(environment_id)?;
        client
            .approve_device(device_id, expected_code, expected_expires_at_ms)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Denies a pending device request on `environment_id`.
    pub async fn deny_device(
        &self,
        environment_id: &EnvironmentId,
        device_id: &DeviceId,
    ) -> Result<bool, ShellError> {
        let client = self.require_writable_computer(environment_id)?;
        client
            .deny_device(device_id)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Another Computer that a layout can open now. The error tells the user why it cannot be
    /// opened and what to do.
    pub(crate) async fn reachable_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ReachableComputer, ShellError> {
        let listed = {
            let state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state
                .computers
                .get(environment_id)
                .map(|entry| (entry.name.clone(), entry.status, entry.is_self))
        };
        let Some((name, status, own_computer)) = listed else {
            return Err(ShellError::Notice(String::from(
                "This computer is no longer available. Check My computers, then try again.",
            )));
        };
        if !own_computer && status != ComputerStatus::Online {
            return Err(ShellError::Notice(unreachable_computer(&name, status)));
        }
        let (env, own_computer) = self
            .resolve_environment_client(Some(environment_id))
            .await
            .map_err(|_| ShellError::Notice(computer_offline(&name)))?;
        Ok(ReachableComputer {
            env,
            own_computer,
            name,
        })
    }

    /// The Computers of the account that the workbench shows, by Environment.
    pub(crate) fn listed_ids(&self) -> std::collections::BTreeSet<EnvironmentId> {
        let state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state
            .computers
            .iter()
            .filter(|(_, entry)| !entry.settings_only(state.shows_development))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// The clients of the other Computers while the window is open, by Environment.
    pub(crate) fn remote_clients(&self) -> BTreeMap<EnvironmentId, EnvironmentClient> {
        let state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state
            .computers
            .iter()
            .filter(|(_, entry)| !entry.is_self)
            .filter_map(|(id, entry)| Some((id.clone(), entry.client.clone()?)))
            .collect()
    }

    /// Resolves the active `EnvironmentClient` for `environment_id` (local or remote Relay).
    /// Returns `(client, is_local)` so callers can enforce local-only policies (`OwnerAccessService`).
    pub async fn resolve_environment_client(
        &self,
        environment_id: Option<&EnvironmentId>,
    ) -> Result<(EnvironmentClient, bool), ShellError> {
        let Some(requested) = environment_id else {
            let local = self.inner.workbench.ensure_local_environment().await?;
            return Ok((local, true));
        };

        let lookup = {
            let state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.computers.get(requested).map(|entry| {
                (
                    entry.is_self,
                    entry.client.clone(),
                    entry.name.clone(),
                    entry.status.message(),
                )
            })
        };

        if let Some((is_self, client, name, status_message)) = lookup {
            if is_self {
                let local = self.inner.workbench.ensure_local_environment().await?;
                return Ok((local, true));
            }
            let client = client.ok_or_else(|| {
                ShellError::Workbench(format!(
                    "computer {name} ({requested}) is not connected ({status_message})"
                ))
            })?;
            return Ok((client, false));
        }

        // Before `refresh_computers` finishes (or while signed out), still resolve the local Host
        // daemon whenever `requested` matches the local Environment ID.
        if let Ok(local) = self.inner.workbench.ensure_local_environment().await
            && let Ok(info) = local.get_local_environment().await
            && &info.id == requested
        {
            return Ok((local, true));
        }

        Err(ShellError::Workbench(format!(
            "computer not found: {requested}"
        )))
    }

    pub(crate) fn is_this_computer(&self, environment_id: &EnvironmentId) -> bool {
        let local = self.inner.workbench.local_environment();
        local.is_some_and(|local| local.snapshot().environment_id.as_ref() == Some(environment_id))
    }

    /// The name that people gave a Computer.
    pub(crate) fn name(&self, environment_id: &EnvironmentId) -> Option<String> {
        let snapshot = self.inner.snapshot_tx.borrow();
        let mut computers = snapshot.computers.iter();
        computers
            .find(|computer| computer.environment_id.as_ref() == environment_id)
            .map(|computer| computer.name.clone())
    }

    /// The live connection to exactly this Computer, for calls that no other Computer may receive.
    /// Never connects, and never falls back to this computer.
    pub fn connected_client(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<EnvironmentClient, ShellError> {
        if let Some(local) = self.inner.workbench.local_environment() {
            let snapshot = local.snapshot();
            if snapshot.connected && snapshot.environment_id.as_ref() == Some(environment_id) {
                return Ok(local);
            }
        }
        self.require_writable_computer(environment_id)
    }

    /// Adds another Computer without a signed-in Account.
    #[cfg(test)]
    pub(crate) fn add_remote_for_test(
        &self,
        environment_id: &EnvironmentId,
        status: ComputerStatus,
        client: Option<EnvironmentClient>,
    ) {
        let entry = ComputerSessionEntry {
            environment_id: environment_id.clone(),
            name: environment_id.to_string(),
            is_self: false,
            development: false,
            update_by: None,
            service_online: true,
            last_seen_at_ms: None,
            latency_ms: None,
            generation: String::new(),
            status,
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            client,
            terminal_session: None,
            catalog: None,
            inbox: EnvironmentInbox::default(),
            panes: BTreeMap::new(),
        };
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .computers
            .insert(environment_id.clone(), entry);
    }

    /// Gracefully shuts down all remote `TerminalSession`s and `EnvironmentClient`s.
    pub async fn shutdown_async(&self) {
        self.inner.watcher_shutdown.cancel();
        let (sessions, clients) = {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let mut sessions = Vec::new();
            let mut clients = Vec::new();
            for entry in state.computers.values_mut() {
                if !entry.is_self {
                    if let Some(session) = entry.terminal_session.take() {
                        sessions.push(session);
                    }
                    if let Some(client) = entry.client.take() {
                        clients.push(client);
                    }
                }
            }
            (sessions, clients)
        };
        let tracker = self.inner.watcher_tracker.clone();
        for session in sessions {
            session.shutdown().await;
        }
        for client in clients {
            client.shutdown().await;
        }
        tracker.close();
        tracker.wait().await;
    }

    fn require_writable_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<EnvironmentClient, ShellError> {
        let state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = state.computers.get(environment_id).ok_or_else(|| {
            ShellError::Workbench(format!("computer not found: {environment_id}"))
        })?;
        if !entry.can_create() {
            return Err(ShellError::InvalidIntent(format!(
                "computer {} is not ready ({})",
                entry.name,
                entry.status.message()
            )));
        }
        entry.client.clone().ok_or_else(|| {
            ShellError::Workbench(format!("computer {environment_id} is not connected"))
        })
    }

    fn lookup_pane(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
    ) -> Result<Arc<TerminalPane>, ShellError> {
        let state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state
            .computers
            .get(environment_id)
            .and_then(|entry| entry.panes.get(pane_id))
            .cloned()
            .ok_or_else(|| ShellError::PaneNotFound(format!("{environment_id}/{pane_id}")))
    }

    fn lookup_pane_if_not_opening(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
    ) -> Result<Arc<TerminalPane>, ShellError> {
        let state = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.opening {
            return Err(ShellError::InvalidIntent(
                "input gated while opening target computer".to_owned(),
            ));
        }
        state
            .computers
            .get(environment_id)
            .and_then(|entry| entry.panes.get(pane_id))
            .cloned()
            .ok_or_else(|| ShellError::PaneNotFound(format!("{environment_id}/{pane_id}")))
    }

    fn publish_snapshot(&self) -> ComputersSnapshot {
        let next_rev = self
            .inner
            .revision
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        let snap = {
            let state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.build_snapshot(next_rev)
        };
        let _ = self.inner.snapshot_tx.send_replace(snap.clone());
        snap
    }
}

fn apply_connection_snapshot(
    entry: &mut ComputerSessionEntry,
    snap: &EnvironmentConnectionSnapshot,
) {
    if snap.connected {
        entry.status = ComputerStatus::Online;
        entry.verification_code.clear();
        entry.pending_expires_at_ms = 0;
    } else if let Some(mismatch) = &snap.version_mismatch {
        entry.status = if mismatch.update_desktop {
            ComputerStatus::UpdateApp
        } else {
            ComputerStatus::UpdateComputer
        };
        entry.verification_code.clear();
        entry.pending_expires_at_ms = 0;
    } else if snap.relay_access == RelayAccessInfo::Revoked {
        entry.status = ComputerStatus::Refused;
        entry.verification_code.clear();
        entry.pending_expires_at_ms = 0;
    } else if let RelayAccessInfo::ApprovalPending {
        verification_code,
        expires_at_ms,
    } = &snap.relay_access
    {
        entry.status = ComputerStatus::PendingApproval;
        entry.verification_code.clone_from(verification_code);
        entry.pending_expires_at_ms = *expires_at_ms;
    } else if snap.relay_access == RelayAccessInfo::Offline || !entry.service_online {
        entry.status = ComputerStatus::Offline;
        entry.verification_code.clear();
        entry.pending_expires_at_ms = 0;
    } else {
        entry.status = ComputerStatus::Connecting;
    }
}

fn unreachable_computer(name: &str, status: ComputerStatus) -> String {
    match status {
        ComputerStatus::PendingApproval => {
            format!("{name} has not approved this computer. Approve it on {name}, then try again.")
        }
        ComputerStatus::Refused => {
            format!("{name} refused access. Ask for access again in My computers, then try again.")
        }
        ComputerStatus::UpdateComputer => {
            format!("{name} needs an update. Update Sigo on {name}, then try again.")
        }
        ComputerStatus::UpdateApp => {
            format!("{name} has a newer Sigo. Update Sigo on this computer, then try again.")
        }
        ComputerStatus::Connecting => format!("{name} is still connecting. Try again in a moment."),
        ComputerStatus::Online | ComputerStatus::Offline => computer_offline(name),
    }
}

fn resolve_space_and_terminal(
    target: &sigo_environment_client::CatalogTargetInfo,
    requested_space: Option<&SpaceId>,
    requested_terminal: Option<&TerminalId>,
) -> Option<(Option<SpaceId>, TerminalId)> {
    if let Some(tid) = requested_terminal {
        let space_id = target
            .spaces
            .iter()
            .find(|s| {
                s.tabs
                    .iter()
                    .any(|tab| tab.panes.iter().any(|p| &p.terminal_id == tid))
            })
            .map(|s| s.id.clone())
            .or_else(|| requested_space.cloned());
        return Some((space_id, tid.to_owned()));
    }
    if let Some(sid) = requested_space
        && let Some(space) = target
            .spaces
            .iter()
            .find(|s| &s.id == sid || s.name == sid.as_str())
        && let Some(tid) = space
            .tabs
            .first()
            .and_then(|tab| tab.panes.first())
            .map(|p| p.terminal_id.clone())
    {
        return Some((Some(space.id.clone()), tid));
    }
    if let Some(space) = target.spaces.first()
        && let Some(tid) = space
            .tabs
            .first()
            .and_then(|tab| tab.panes.first())
            .map(|p| p.terminal_id.clone())
    {
        return Some((Some(space.id.clone()), tid));
    }
    target
        .terminals
        .iter()
        .find(|t| t.state == "live")
        .or_else(|| target.terminals.first())
        .map(|t| (None, t.terminal_id.clone()))
}

#[cfg(test)]
mod tests {
    use sigo_environment_client::VersionMismatchInfo;

    use super::*;
    use crate::handoff::tests::fake_environment;
    use crate::state::ShellStore;

    #[test]
    fn invalid_open_terminal_ids_are_rejected_before_routing() {
        let request = serde_json::json!({"environmentId":"env-local", "terminalId":"t1"});
        let valid: OpenComputerTerminalRequest = serde_json::from_value(request.clone()).unwrap();
        assert!(valid.pane_id.is_none());
        assert!(valid.core_id.is_none());
        for (key, invalid) in [
            ("environmentId", "bad computer"),
            ("coreId", ""),
            ("paneId", "pane\n2"),
            ("spaceId", ""),
            ("terminalId", "bad\u{0000}terminal"),
        ] {
            let mut input = request.clone();
            input[key] = serde_json::Value::String(invalid.to_owned());
            assert!(
                serde_json::from_value::<OpenComputerTerminalRequest>(input).is_err(),
                "{key}"
            );
        }
    }

    #[test]
    fn a_computer_in_use_beside_the_workbench_stays_connected_without_its_window() {
        let runtime = ShellRuntime::new().expect("runtime");
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        workbench.allow_local_connection(false);
        let account =
            AccountController::from_env_with_override(&runtime, store, None).expect("account");
        let computers = ComputersManager::new(&runtime, account, workbench);
        let connected = |id: &str| {
            let state = computers.inner.state.lock().expect("state");
            state.computers[id].client.is_some()
        };
        runtime.handle().block_on(async {
            for id in ["used", "unused"] {
                computers.add_remote_for_test(
                    &id.parse().unwrap(),
                    ComputerStatus::Online,
                    Some(fake_environment().await),
                );
            }
            let first = computers.hold_while_windowless(&EnvironmentId::from_static("used"));
            let second = computers.hold_while_windowless(&EnvironmentId::from_static("used"));

            computers.pause_window_work().await;
            assert!(connected("used"));
            assert!(!connected("unused"));

            // The last use ends the connection, because the workbench is still closed.
            drop(first);
            assert!(connected("used"));
            drop(second);
            assert!(!connected("used"));
        });
    }

    #[test]
    fn signing_out_releases_a_computer_that_a_window_beside_the_workbench_uses() {
        let runtime = ShellRuntime::new().expect("runtime");
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        workbench.allow_local_connection(false);
        let account =
            AccountController::from_env_with_override(&runtime, store, None).expect("account");
        let computers = ComputersManager::new(&runtime, account, workbench);
        runtime.handle().block_on(async {
            computers.add_remote_for_test(
                &EnvironmentId::from_static("used"),
                ComputerStatus::Online,
                Some(fake_environment().await),
            );
            let _hold = computers.hold_while_windowless(&EnvironmentId::from_static("used"));
            computers
                .release_remote_clients(HeldComputers::Release)
                .await;
            assert!(computers.remote_clients().is_empty());
        });
    }

    #[test]
    fn offline_non_self_computer_is_removable_while_online_and_self_are_not() {
        let self_entry = ComputerSessionEntry {
            environment_id: EnvironmentId::from_static("env-self"),
            name: "Studio MacBook".to_owned(),
            is_self: true,
            development: false,
            update_by: None,
            service_online: false,
            last_seen_at_ms: None,
            latency_ms: None,
            generation: "g1".to_owned(),
            status: ComputerStatus::Online,
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            client: None,
            terminal_session: None,
            catalog: None,
            inbox: EnvironmentInbox::default(),
            panes: BTreeMap::new(),
        };
        assert!(!self_entry.can_remove());
        assert!(self_entry.can_create());

        let online_remote = ComputerSessionEntry {
            environment_id: EnvironmentId::from_static("env-tokyo"),
            name: "vps-tokyo".to_owned(),
            is_self: false,
            development: false,
            update_by: None,
            service_online: true,
            last_seen_at_ms: None,
            latency_ms: None,
            generation: "g2".to_owned(),
            status: ComputerStatus::Online,
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            client: None,
            terminal_session: None,
            catalog: None,
            inbox: EnvironmentInbox::default(),
            panes: BTreeMap::new(),
        };
        assert!(!online_remote.can_remove());
        assert!(online_remote.can_create());

        let pending_remote = ComputerSessionEntry {
            environment_id: EnvironmentId::from_static("env-pending"),
            name: "studio-linux".to_owned(),
            is_self: false,
            development: false,
            update_by: None,
            service_online: true,
            last_seen_at_ms: None,
            latency_ms: None,
            generation: "g3".to_owned(),
            status: ComputerStatus::PendingApproval,
            verification_code: "K7QM-2XFD".to_owned(),
            pending_expires_at_ms: 99_000,
            client: None,
            terminal_session: None,
            catalog: None,
            inbox: EnvironmentInbox::default(),
            panes: BTreeMap::new(),
        };
        assert!(!pending_remote.can_create());
        assert!(!pending_remote.can_remove());

        let offline_remote = ComputerSessionEntry {
            environment_id: EnvironmentId::from_static("env-offline"),
            name: "home-mini".to_owned(),
            is_self: false,
            development: false,
            update_by: None,
            service_online: false,
            last_seen_at_ms: None,
            latency_ms: None,
            generation: "g4".to_owned(),
            status: ComputerStatus::Offline,
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            client: None,
            terminal_session: None,
            catalog: None,
            inbox: EnvironmentInbox::default(),
            panes: BTreeMap::new(),
        };
        assert!(!offline_remote.can_create());
        assert!(offline_remote.can_remove());
    }

    #[test]
    fn an_incompatible_computer_says_which_side_to_update_and_is_not_connecting() {
        let mut entry = ComputerSessionEntry {
            environment_id: EnvironmentId::from_static("env-tokyo"),
            name: "vps-tokyo".to_owned(),
            is_self: false,
            development: false,
            update_by: None,
            service_online: true,
            last_seen_at_ms: None,
            latency_ms: None,
            generation: "g1".to_owned(),
            status: ComputerStatus::Connecting,
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            client: None,
            terminal_session: None,
            catalog: None,
            inbox: EnvironmentInbox::default(),
            panes: BTreeMap::new(),
        };
        let refused = |update_desktop| EnvironmentConnectionSnapshot {
            state_label: "failed",
            version_mismatch: Some(VersionMismatchInfo {
                update_desktop,
                daemon_version: None,
            }),
            ..Default::default()
        };
        apply_connection_snapshot(&mut entry, &refused(false));
        assert_eq!(entry.status.label(), "update_computer");
        assert_eq!(
            unreachable_computer(&entry.name, entry.status),
            "vps-tokyo needs an update. Update Sigo on vps-tokyo, then try again."
        );
        apply_connection_snapshot(&mut entry, &refused(true));
        assert_eq!(entry.status.label(), "update_app");
        assert!(!entry.can_create());
        // Its update restarts it, and then it connects as before.
        apply_connection_snapshot(&mut entry, &EnvironmentConnectionSnapshot::default());
        assert_eq!(entry.status.label(), "connecting");
    }

    #[test]
    fn a_release_build_lists_development_instances_in_settings_only() {
        let entry = |id: &str, is_self, development| {
            let entry = ComputerSessionEntry {
                environment_id: id.parse().unwrap(),
                name: "MacBook Pro (main)".to_owned(),
                is_self,
                development,
                update_by: None,
                service_online: true,
                last_seen_at_ms: None,
                latency_ms: None,
                generation: "g1".to_owned(),
                status: ComputerStatus::Online,
                verification_code: String::new(),
                pending_expires_at_ms: 0,
                client: None,
                terminal_session: None,
                catalog: None,
                inbox: EnvironmentInbox::default(),
                panes: BTreeMap::new(),
            };
            (entry.environment_id.clone(), entry)
        };
        let mut state = ComputersState {
            shows_development: false,
            signed_in: true,
            listed: true,
            quota: 10,
            active_environment_id: None,
            active_space_id: None,
            active_pane_id: None,
            active_terminal_id: None,
            opening: false,
            opening_environment_id: None,
            history: Vec::new(),
            history_index: 0,
            remove_confirm: None,
            computers: BTreeMap::from([
                entry("self", true, true),
                entry("studio", false, false),
                entry("worktree", false, true),
            ]),
            place: AccountPlace::default(),
        };
        let ids = |list: &[ComputerEntrySnapshot]| {
            list.iter()
                .map(|computer| computer.environment_id.as_str().to_owned())
                .collect::<Vec<_>>()
        };

        let release = state.build_snapshot(1);
        assert_eq!(ids(&release.computers), ["self", "studio"]);
        assert_eq!(ids(&release.settings_only), ["worktree"]);

        state.shows_development = true;
        let development = state.build_snapshot(2);
        assert_eq!(ids(&development.computers), ["self", "studio", "worktree"]);
        assert_eq!(ids(&development.settings_only), Vec::<String>::new());
    }
}
