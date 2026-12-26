//! Desktop Account controller and NSH `SigoAccount` module for `sigo-native` (SIGO-1050).

use crate::binding_id::OptionalJsId;
use sigo_types::id::{AccountId, EnvironmentId, PersonalAccessTokenId, SignInRequestId};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_account_client::{
    AccountClient, AccountClientPorts, AccountError, AccountPhase, AccountProfile,
    AccountViewModel, ConfirmationDecision, CredentialSource, DeviceTrustPort, ExternalBrowserPort,
    HttpServiceAccountPort, LinkedAccountNotice, SensitiveAction, SensitiveActionResult,
    ServiceAccountPort, SignInFailure, SignOutEvent, SignOutListenerPort, server_host_from_origin,
};
use sigo_daemon_client::{LocalAccountLink, LocalHost};
use sigo_service_client::account::{AccountProvider, DeleteUserOutcome};
use sigo_service_client::environment_origin::ReportedEnvironmentOrigin;
use sigo_service_client::environments::{EnvironmentLinkOutcome, EnvironmentLinkRequest};
use sigo_service_client::{DEFAULT_SERVICE_ORIGIN, ServiceClient, ServiceOrigin};
use sigo_types::secret::SecretString;
use sigo_types::time::SystemClock;
use tokio::sync::watch;

use crate::confirm_dialog::{ConfirmationBroker, ConfirmationRecord, PendingConfirmation};
use crate::keychain::DesktopKeychain;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::self_host::{
    clear_service_override, probe_self_hosted_service, read_service_override,
    resolve_service_origin_file, write_service_override,
};
use crate::state::{ShellError, ShellIntent, ShellStore, validate_external_url};

/// Acyclic, secret-free account snapshot exposed from Rust to NSH TSX signals.
///
/// Never carries the Keychain bearer, PKCE verifier, or Account JWT secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct AccountSnapshot {
    /// `"signedOut"` | `"signingIn"` | `"signedIn"` | `"failed"`.
    pub phase: String,
    pub service_origin: String,
    pub server_host: String,
    pub official: bool,
    pub account_id: OptionalJsId<AccountId>,
    pub account_name: String,
    pub account_email: String,
    pub provider: String,
    pub failure_code: String,
    pub linked_notice_server: String,
    pub linked_notice_account: String,
    /// `"interactiveSession"` | `"personalAccessToken"` | `""`.
    pub credential_source: String,
    /// `false` when signed in via `--agent` personal access token (`DP-040`).
    pub can_manage_personal_access_tokens: bool,
    /// Inline alert message from the most recent self-hosted server validation failure (`DP-047`).
    pub service_switch_error: String,
    /// Discovered Relay origin from `/.well-known/sigo` when switched (`DP-047`).
    pub relay_origin: String,
    pub has_cached_jwt: bool,
    pub jwt_expires_at_ms: i64,
    /// Computers the last sign-out could not reach, until the user has seen the notice.
    pub unreached_computers: Vec<String>,
    pub has_pending_confirmation: bool,
    pub confirm_id: u64,
    pub confirm_action_kind: String,
    pub confirm_title: String,
    pub confirm_message: String,
    pub confirm_target: String,
    pub confirm_label: String,
    pub confirm_cancel_label: String,
    pub confirm_destructive: bool,
    pub revision: u64,
}

impl Default for AccountSnapshot {
    fn default() -> Self {
        Self {
            phase: "signedOut".into(),
            service_origin: DEFAULT_SERVICE_ORIGIN.into(),
            server_host: "api.sigo.sh".into(),
            official: true,
            account_id: OptionalJsId::default(),
            account_name: String::new(),
            account_email: String::new(),
            provider: String::new(),
            failure_code: String::new(),
            linked_notice_server: String::new(),
            linked_notice_account: String::new(),
            credential_source: String::new(),
            can_manage_personal_access_tokens: true,
            service_switch_error: String::new(),
            relay_origin: String::new(),
            has_cached_jwt: false,
            jwt_expires_at_ms: 0,
            unreached_computers: Vec::new(),
            has_pending_confirmation: false,
            confirm_id: 0,
            confirm_action_kind: String::new(),
            confirm_title: String::new(),
            confirm_message: String::new(),
            confirm_target: String::new(),
            confirm_label: String::new(),
            confirm_cancel_label: String::new(),
            confirm_destructive: false,
            revision: 0,
        }
    }
}

/// Account JWT summary returned to automation or embedded Web surface bridge callers.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountJwtSummary {
    pub token: String,
    pub account_id: AccountId,
    pub service_origin: String,
    pub issued_at_ms: Option<i64>,
    pub expires_at_ms: i64,
}

/// Sensitive action input payload accepted by automation / native invocation.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SensitiveActionRequest {
    CreatePersonalAccessToken {
        name: String,
        #[serde(default)]
        expires_in_days: Option<u32>,
    },
    LinkEnvironment {
        environment_id: EnvironmentId,
        name: String,
        #[serde(default)]
        public_key: Option<String>,
        #[serde(default)]
        proof: Option<String>,
        /// Origin that `proof` signs (ADR-0100).
        #[serde(default)]
        origin: Option<ReportedEnvironmentOrigin>,
    },
    ApproveDeviceCode {
        user_code: String,
        approve: bool,
    },
    IssueAddDeviceLogin {
        #[serde(default)]
        cancel: bool,
        #[serde(default)]
        token: Option<String>,
    },
    DeleteAccount,
}

struct RecordingSignOutListener {
    events: Mutex<Vec<SignOutEvent>>,
}

impl RecordingSignOutListener {
    fn new() -> Self {
        Self {
            events: Mutex::new(Vec::new()),
        }
    }

    fn snapshot(&self) -> Vec<SignOutEvent> {
        self.events
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }
}

impl SignOutListenerPort for RecordingSignOutListener {
    fn on_signed_out(&self, event: SignOutEvent) {
        if let Ok(mut guard) = self.events.lock() {
            guard.push(event);
        }
    }
}

struct ShellExternalBrowser {
    store: ShellStore,
    launch_system_browser: bool,
}

impl ExternalBrowserPort for ShellExternalBrowser {
    fn open_external(&self, url: &str) -> Result<(), AccountError> {
        validate_external_url(url).map_err(|err| AccountError::ExternalBrowser(err.to_string()))?;
        if self.launch_system_browser {
            return open_in_os_browser(url);
        }
        self.store
            .dispatch(ShellIntent::OpenExternal {
                url: url.to_owned(),
            })
            .map_err(|err| AccountError::ExternalBrowser(err.to_string()))
            .map(|_| ())
    }
}

pub(crate) fn open_in_os_browser(url: &str) -> Result<(), AccountError> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(url);
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let mut cmd = {
        return Err(AccountError::ExternalBrowser(format!(
            "unsupported platform for opening {url}"
        )));
    };
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|err| AccountError::ExternalBrowser(err.to_string()))
}

/// Composition-root controller binding `sigo-account-client`, `DesktopKeychain`,
/// `ConfirmationBroker`, self-host persistence, and reactive NSH snapshots.
#[derive(Clone)]
pub struct AccountController {
    client: Arc<AccountClient>,
    runtime: RuntimeSpawner,
    official_origin: ServiceOrigin,
    service_origin_file: PathBuf,
    extra_state: Arc<Mutex<AccountExtraState>>,
    keychain: DesktopKeychain,
    confirmation: ConfirmationBroker,
    sign_out_listener: Arc<RecordingSignOutListener>,
    state_dir: Option<PathBuf>,
    snapshot_tx: watch::Sender<AccountSnapshot>,
    revision: Arc<AtomicU64>,
}

#[derive(Debug, Default, Clone)]
struct AccountExtraState {
    service_switch_error: String,
    relay_origin: String,
}

fn resolve_account_data_dir() -> PathBuf {
    for key in ["SIGO_TEST_DATA_DIR", "SIGO_STATE_DIR", "XDG_STATE_HOME"] {
        if let Ok(value) = std::env::var(key)
            && !value.trim().is_empty()
        {
            return PathBuf::from(value);
        }
    }
    if let Ok(home) = std::env::var("HOME")
        && !home.trim().is_empty()
    {
        return PathBuf::from(home).join(".config").join("sigo");
    }
    std::env::temp_dir().join("sigo-desktop")
}

impl AccountController {
    /// Initializes the account controller from process environment variables and starts a tracked
    /// snapshot bridge on `runtime`.
    pub fn from_env(runtime: &ShellRuntime, store: ShellStore) -> Result<Self, ShellError> {
        Self::from_env_with_override(runtime, store, None)
    }

    /// Initializes the account controller, allowing an explicit origin override (e.g. `--agent`).
    pub fn from_env_with_override(
        runtime: &ShellRuntime,
        store: ShellStore,
        agent_origin: Option<ServiceOrigin>,
    ) -> Result<Self, ShellError> {
        let raw_official = std::env::var("SIGO_SERVICE_ORIGIN")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_SERVICE_ORIGIN.to_owned());
        let official_origin = ServiceOrigin::parse(&raw_official).map_err(|err| {
            ShellError::RuntimeInit(format!("invalid SIGO_SERVICE_ORIGIN: {err}"))
        })?;

        let data_dir = resolve_account_data_dir();
        let service_origin_file = resolve_service_origin_file(&data_dir);
        let persisted_override = if agent_origin.is_some() {
            None
        } else {
            read_service_override(&service_origin_file)
        };
        let service_origin = agent_origin
            .or(persisted_override)
            .unwrap_or_else(|| official_origin.clone());
        let official = service_origin == official_origin;

        let service_client = ServiceClient::new(service_origin.clone()).map_err(|err| {
            ShellError::RuntimeInit(format!("failed to create ServiceClient: {err}"))
        })?;
        let service: Arc<dyn ServiceAccountPort> =
            Arc::new(HttpServiceAccountPort::new(service_client));

        let keychain = DesktopKeychain::from_env();
        let launch_system_browser = {
            #[cfg(feature = "automation")]
            {
                std::env::var_os("SIGO_AUTOMATION_SOCKET").is_none()
            }
            #[cfg(not(feature = "automation"))]
            {
                true
            }
        };
        let computer_name = std::env::var("SIGO_COMPUTER_NAME")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .or_else(|| {
                std::env::var("HOSTNAME")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
            });
        let state_dir = std::env::var_os("SIGO_STATE_DIR")
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty());

        Ok(Self::with_ports_and_official(
            runtime,
            store,
            &service_origin,
            official_origin,
            official,
            service_origin_file,
            service,
            keychain,
            launch_system_browser,
            computer_name,
            state_dir,
        ))
    }

    /// Creates an `AccountController` with explicit ports (used by both `from_env` and unit tests).
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub fn with_ports(
        runtime: &ShellRuntime,
        store: ShellStore,
        service_origin: ServiceOrigin,
        service: Arc<dyn ServiceAccountPort>,
        keychain: DesktopKeychain,
        launch_system_browser: bool,
        computer_name: Option<String>,
        state_dir: Option<PathBuf>,
    ) -> Self {
        let official = AccountClientPorts::is_official_origin(&service_origin);
        let service_origin_file = resolve_service_origin_file(
            state_dir
                .as_deref()
                .unwrap_or_else(|| std::path::Path::new("/tmp")),
        );
        Self::with_ports_and_official(
            runtime,
            store,
            &service_origin.clone(),
            service_origin,
            official,
            service_origin_file,
            service,
            keychain,
            launch_system_browser,
            computer_name,
            state_dir,
        )
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    fn with_ports_and_official(
        runtime: &ShellRuntime,
        store: ShellStore,
        service_origin: &ServiceOrigin,
        official_origin: ServiceOrigin,
        official: bool,
        service_origin_file: PathBuf,
        service: Arc<dyn ServiceAccountPort>,
        keychain: DesktopKeychain,
        launch_system_browser: bool,
        computer_name: Option<String>,
        state_dir: Option<PathBuf>,
    ) -> Self {
        let confirmation = ConfirmationBroker::new();
        let sign_out_listener = Arc::new(RecordingSignOutListener::new());
        let extra_state = Arc::new(Mutex::new(AccountExtraState::default()));
        let browser: Arc<dyn ExternalBrowserPort> = Arc::new(ShellExternalBrowser {
            store,
            launch_system_browser,
        });

        let client = Arc::new(AccountClient::new(AccountClientPorts {
            service_origin: service_origin.clone(),
            official,
            keychain: keychain.port(),
            service,
            browser,
            confirmation: Arc::new(confirmation.clone()),
            sign_out_listener: Arc::<RecordingSignOutListener>::clone(&sign_out_listener),
            clock: Arc::new(SystemClock),
            computer_name,
        }));

        let revision = Arc::new(AtomicU64::new(0));
        let initial_extra = extra_state.lock().map(|g| g.clone()).unwrap_or_default();
        let initial_snapshot = build_snapshot(
            &client.view_model(),
            confirmation.pending().as_ref(),
            &initial_extra,
            revision.load(Ordering::Acquire),
        );
        let (snapshot_tx, _) = watch::channel(initial_snapshot);

        // Background projection loop keeping AccountSnapshot synchronized with AccountClient
        // and ConfirmationBroker updates without blocking the main AppKit thread.
        let mut account_rx = client.subscribe();
        let mut confirm_rx = confirmation.subscribe();
        let shutdown = runtime.shutdown_token();
        let tx_bg = snapshot_tx.clone();
        let rev_bg = Arc::clone(&revision);
        let extra_bg = Arc::clone(&extra_state);
        runtime.spawn_tracked(async move {
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    res = account_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                    }
                    res = confirm_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                    }
                }
                let view = account_rx.borrow_and_update().clone();
                let pending = confirm_rx.borrow_and_update().clone();
                let extra = extra_bg.lock().map(|g| g.clone()).unwrap_or_default();
                let next_rev = rev_bg.fetch_add(1, Ordering::AcqRel).saturating_add(1);
                let _ =
                    tx_bg.send_replace(build_snapshot(&view, pending.as_ref(), &extra, next_rev));
            }
        });

        let controller = Self {
            client,
            runtime: runtime.spawner(),
            official_origin,
            service_origin_file,
            extra_state,
            keychain,
            confirmation,
            sign_out_listener,
            state_dir,
            snapshot_tx,
            revision,
        };
        let resumed = controller.clone();
        runtime.spawn_tracked(async move {
            if let Some(request_id) = resumed.client.pending_desktop_sign_in().await {
                resumed.poll_sign_in_request(request_id);
            }
            if resumed.state_dir.is_some() {
                resumed.refresh_linked_notice().await;
            }
        });
        let client = Arc::<AccountClient>::clone(&controller.client);
        let shutdown = runtime.spawner().shutdown_token();
        runtime.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = client.reconcile_retired_desktop_sign_ins() => {}
            }
        });
        controller
    }

    /// Returns the latest acyclic, secret-free account snapshot.
    pub fn snapshot(&self) -> AccountSnapshot {
        self.snapshot_tx.borrow().clone()
    }

    /// Subscribes to account snapshot updates.
    pub fn subscribe(&self) -> watch::Receiver<AccountSnapshot> {
        self.snapshot_tx.subscribe()
    }

    /// Returns the configured canonical Service origin.
    pub fn service_origin(&self) -> ServiceOrigin {
        self.client.service_origin()
    }

    /// Returns the path to `service-origin.json` (`DP-047`).
    #[must_use]
    pub fn service_origin_file(&self) -> &std::path::Path {
        &self.service_origin_file
    }

    /// Signs in strictly in memory for `--agent` mode without persisting credentials (`DP-040`).
    pub async fn sign_in_agent_token(
        &self,
        bearer: SecretString,
        account: AccountProfile,
    ) -> AccountSnapshot {
        let view = self
            .client
            .sign_in_with_personal_access_token(bearer, account)
            .await;
        self.publish_now(&view)
    }

    /// Probes `raw_address`, persists `service-origin.json` (`0o600`), and switches the active
    /// Service origin live across Account, Computers/Relay, and WebSurface (`DP-047`).
    pub async fn switch_service_origin(
        &self,
        raw_address: &str,
    ) -> Result<AccountSnapshot, ShellError> {
        let probed = match probe_self_hosted_service(raw_address).await {
            Ok(p) => p,
            Err(err) => {
                let msg = err.to_string();
                if let Ok(mut guard) = self.extra_state.lock() {
                    guard.service_switch_error.clone_from(&msg);
                }
                let _ = self.publish_now(&self.client.view_model());
                return Err(ShellError::InvalidIntent(msg));
            }
        };

        let is_official = probed.origin == self.official_origin;
        let service_client = ServiceClient::new(probed.origin.clone())
            .map_err(|err| ShellError::Account(err.to_string()))?;
        let new_port: Arc<dyn ServiceAccountPort> =
            Arc::new(HttpServiceAccountPort::new(service_client));

        let view = self
            .client
            .switch_service_origin(probed.origin.clone(), new_port, is_official, || {
                if is_official {
                    clear_service_override(&self.service_origin_file)
                } else {
                    write_service_override(&self.service_origin_file, &probed.origin)
                }
                .map_err(|err| AccountError::InvalidRequest(err.to_string()))
            })
            .await
            .map_err(map_account_error)?;

        if let Ok(mut guard) = self.extra_state.lock() {
            guard.service_switch_error.clear();
            probed
                .relay_origin
                .as_str()
                .clone_into(&mut guard.relay_origin);
        }
        Ok(self.publish_now(&view))
    }

    /// Removes `service-origin.json` and restores the official Service origin live (`DP-047`).
    pub async fn use_official_service(&self) -> Result<AccountSnapshot, ShellError> {
        let service_client = ServiceClient::new(self.official_origin.clone())
            .map_err(|err| ShellError::Account(err.to_string()))?;
        let discovered_relay = service_client
            .discover()
            .await
            .ok()
            .and_then(|meta| meta.relay_origin().ok())
            .map(|origin| origin.as_str().to_owned())
            .unwrap_or_default();
        let new_port: Arc<dyn ServiceAccountPort> =
            Arc::new(HttpServiceAccountPort::new(service_client));

        let view = self
            .client
            .switch_service_origin(self.official_origin.clone(), new_port, true, || {
                clear_service_override(&self.service_origin_file)
                    .map_err(|err| AccountError::InvalidRequest(err.to_string()))
            })
            .await
            .map_err(map_account_error)?;

        if let Ok(mut guard) = self.extra_state.lock() {
            guard.service_switch_error.clear();
            guard.relay_origin = discovered_relay;
        }
        Ok(self.publish_now(&view))
    }

    /// Clears any inline self-host validation error message.
    pub fn clear_service_switch_error(&self) -> AccountSnapshot {
        if let Ok(mut guard) = self.extra_state.lock() {
            guard.service_switch_error.clear();
        }
        self.publish_now(&self.client.view_model())
    }

    pub(crate) async fn confirm_phone_pairing(
        &self,
        expected_account: &AccountId,
        origin: &ServiceOrigin,
    ) -> bool {
        use sigo_account_client::{ConfirmationPort, build_confirmation_prompt};

        let view = self.client.view_model();
        let Some(account) = view
            .account
            .filter(|account| &account.id == expected_account)
        else {
            return false;
        };
        if view.service_origin != origin.as_str() {
            return false;
        }
        let prompt = build_confirmation_prompt(
            &SensitiveAction::IssueAddDeviceLogin {
                cancel: false,
                token: None,
            },
            &account,
            origin.host(),
        );
        matches!(
            self.confirmation.confirm(prompt).await,
            Ok(ConfirmationDecision::Confirmed)
        )
    }

    /// Returns the Keychain-held session bearer for native composition-root operations
    /// (BootstrapGrant requests and local Host daemon Account linking). Never expose to JS/TSX.
    pub async fn session_bearer(&self) -> Result<SecretString, ShellError> {
        self.client
            .session_bearer()
            .await
            .map_err(map_account_error)
    }

    /// Returns a valid short-lived Account JWT secret for native Relay admission.
    pub async fn account_jwt_secret(
        &self,
        force_refresh: bool,
    ) -> Result<SecretString, ShellError> {
        let jwt = self
            .client
            .account_jwt(force_refresh)
            .await
            .map_err(map_account_error)?;
        let _ = self.publish_now(&self.client.view_model());
        Ok(jwt.token)
    }

    /// Mints or returns the cached Account JWT encoded as a base64 `NativeToWeb` push frame.
    pub async fn account_jwt_push_frame_b64(
        &self,
        force_refresh: bool,
    ) -> Result<String, ShellError> {
        let jwt = self
            .client
            .account_jwt(force_refresh)
            .await
            .map_err(map_account_error)?;
        let _ = self.publish_now(&self.client.view_model());
        Ok(BASE64_STD.encode(AccountClient::encode_account_token_push_frame(&jwt)))
    }

    /// Returns the shared keychain wrapper.
    pub fn keychain(&self) -> &DesktopKeychain {
        &self.keychain
    }

    /// Returns the confirmation broker for `DF-05` inspection and resolution.
    pub fn confirmation(&self) -> &ConfirmationBroker {
        &self.confirmation
    }

    /// Returns recorded sign-out events (ready for `WKWebsiteDataStore` wipe in `SIGO-1059`).
    pub fn sign_out_events(&self) -> Vec<SignOutEvent> {
        self.sign_out_listener.snapshot()
    }

    /// Asks the running Host daemon for an active CLI `sigo computer link` notice (`DP-046`).
    pub async fn refresh_linked_notice(&self) -> AccountSnapshot {
        let origin = self.client.service_origin();
        let notice = read_cli_linked_notice(self.state_dir.as_deref(), &origin).await;
        let view = self.client.set_linked_notice(&origin, notice).await;
        self.publish_now(&view)
    }

    /// Begins versioned system-browser Account sign-in on the selected Service.
    pub async fn begin_sign_in(&self) -> Result<AccountSnapshot, ShellError> {
        let request = self
            .client
            .begin_desktop_sign_in_request()
            .await
            .map_err(map_account_error)?;
        if let Some(request_id) = request {
            self.poll_sign_in_request(request_id);
        }
        Ok(self.publish_now(&self.client.view_model()))
    }

    fn poll_sign_in_request(&self, request_id: SignInRequestId) {
        let client = Arc::<AccountClient>::clone(&self.client);
        let shutdown = self.runtime.shutdown_token();
        self.runtime.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = client.complete_desktop_sign_in_request(&request_id) => {}
            }
        });
    }

    /// Reopens the exact pending browser sign-in URL (`DP-048`).
    pub async fn open_browser_again(&self) -> Result<AccountSnapshot, ShellError> {
        let view = self
            .client
            .open_browser_again()
            .await
            .map_err(map_account_error)?;
        Ok(self.publish_now(&view))
    }

    /// Cancels an in-progress browser sign-in (`DP-048`).
    pub async fn cancel_sign_in(&self) -> AccountSnapshot {
        let view = self.client.cancel_sign_in().await;
        self.publish_now(&view)
    }

    /// Signs out, wipes Keychain, clears cached Account JWT, and notifies listeners.
    pub async fn sign_out(&self, reason: &str) -> Result<AccountSnapshot, ShellError> {
        self.client
            .sign_out(reason)
            .await
            .map_err(map_account_error)?;
        Ok(self.publish_now(&self.client.view_model()))
    }

    /// Binds the owner of this device's trust, which every explicit sign-out ends first.
    pub(crate) fn bind_device_trust(&self, port: Arc<dyn DeviceTrustPort>) {
        self.client.bind_device_trust(port);
    }

    /// Clears the notice about computers the last sign-out could not reach.
    pub async fn dismiss_unreached_computers(&self) -> AccountSnapshot {
        let view = self.client.dismiss_unreached_computers().await;
        self.publish_now(&view)
    }

    /// Mints or returns a cached 15-minute Account JWT.
    pub async fn mint_account_jwt(
        &self,
        force_refresh: bool,
    ) -> Result<AccountJwtSummary, ShellError> {
        let jwt = self
            .client
            .account_jwt(force_refresh)
            .await
            .map_err(map_account_error)?;
        let _ = self.publish_now(&self.client.view_model());
        Ok(AccountJwtSummary {
            token: jwt.token.expose_secret().to_owned(),
            account_id: jwt.account_id,
            service_origin: jwt.service_origin,
            issued_at_ms: jwt.issued_at_ms,
            expires_at_ms: jwt.expires_at_ms,
        })
    }

    /// Executes a `SESSION_ONLY` sensitive account operation through native confirmation.
    pub async fn execute_sensitive_action(
        &self,
        request: SensitiveActionRequest,
    ) -> Result<Value, ShellError> {
        let action = match request {
            SensitiveActionRequest::CreatePersonalAccessToken {
                name,
                expires_in_days,
            } => SensitiveAction::CreatePersonalAccessToken {
                name,
                expires_in_days,
            },
            SensitiveActionRequest::LinkEnvironment {
                environment_id,
                name,
                public_key,
                proof,
                origin,
            } => {
                let proof_request = match (public_key, proof, origin) {
                    (Some(pk), Some(pr), Some(origin)) => Some(Box::new(EnvironmentLinkRequest {
                        environment_id: environment_id.clone(),
                        public_key: pk,
                        name: name.clone(),
                        proof: pr,
                        origin,
                        channel_key_certificate: None,
                        replaces: None,
                    })),
                    _ => None,
                };
                SensitiveAction::LinkEnvironment {
                    environment_id,
                    name,
                    proof_request,
                }
            }
            SensitiveActionRequest::ApproveDeviceCode { user_code, approve } => {
                SensitiveAction::ApproveDeviceCode { user_code, approve }
            }
            SensitiveActionRequest::IssueAddDeviceLogin { cancel, token } => {
                SensitiveAction::IssueAddDeviceLogin { cancel, token }
            }
            SensitiveActionRequest::DeleteAccount => SensitiveAction::DeleteAccount,
        };

        let result = self
            .client
            .execute_sensitive_action(action)
            .await
            .map_err(map_account_error)?;
        let _ = self.publish_now(&self.client.view_model());

        Ok(match result {
            SensitiveActionResult::CreatedPersonalAccessToken(pat) => json!({
                "kind": "createdPersonalAccessToken",
                "id": pat.id,
                "name": pat.name,
                "displayPrefix": pat.display_prefix,
                "expiresAt": pat.expires_at,
                "createdAt": pat.created_at,
                "token": pat.token.expose_secret(),
            }),
            SensitiveActionResult::EnvironmentLinked {
                environment_id,
                outcome,
            } => json!({
                "kind": "environmentLinked",
                "environmentId": environment_id,
                "outcome": match outcome {
                    EnvironmentLinkOutcome::Linked { .. } => "linked",
                    EnvironmentLinkOutcome::QuotaReached { .. } => "quota_reached",
                    EnvironmentLinkOutcome::EnvironmentTaken { .. } => "environment_taken",
                    EnvironmentLinkOutcome::ComputerActive { .. } => "computer_active",
                    EnvironmentLinkOutcome::UnlinkPending => "unlink_pending",
                    EnvironmentLinkOutcome::LinkPending => "link_pending",
                },
            }),
            SensitiveActionResult::DeviceCodeDecided {
                user_code,
                approved,
            } => json!({
                "kind": "deviceCodeDecided",
                "userCode": user_code,
                "approved": approved,
            }),
            SensitiveActionResult::AddDeviceLoginIssued(issued) => json!({
                "kind": "addDeviceLoginIssued",
                "token": issued.token.expose_secret(),
                "expiresAt": issued.expires_at,
            }),
            SensitiveActionResult::AddDeviceLoginCancelled => json!({
                "kind": "addDeviceLoginCancelled",
            }),
            SensitiveActionResult::AccountDeletion(outcome) => json!({
                "kind": "accountDeletion",
                "outcome": match outcome {
                    DeleteUserOutcome::Deleted => "deleted",
                    DeleteUserOutcome::OwnedWorkspacesRequireAction(_) => "owned_workspaces_require_action",
                    DeleteUserOutcome::StaleSession => "stale_session",
                    DeleteUserOutcome::AppleRevokeFailed => "apple_revoke_failed",
                },
            }),
        })
    }

    /// Lists personal access token metadata for the signed-in account (never returns secrets).
    pub async fn list_personal_access_tokens(
        &self,
    ) -> Result<Vec<sigo_service_client::pat::PersonalAccessTokenSummary>, ShellError> {
        let tokens = self
            .client
            .list_personal_access_tokens()
            .await
            .map_err(map_account_error)?;
        let _ = self.publish_now(&self.client.view_model());
        Ok(tokens)
    }

    /// Revokes an active personal access token or deletes an expired one.
    pub async fn revoke_personal_access_token(
        &self,
        id: &PersonalAccessTokenId,
    ) -> Result<(), ShellError> {
        self.client
            .revoke_personal_access_token(id)
            .await
            .map_err(map_account_error)?;
        let _ = self.publish_now(&self.client.view_model());
        Ok(())
    }

    /// Whether this app holds an interactive session, which alone can end the other ones.
    pub(crate) fn can_sign_out_other_sessions(&self) -> bool {
        let snapshot = self.snapshot();
        snapshot.phase == "signedIn" && snapshot.credential_source == "interactiveSession"
    }

    /// Signs the account out everywhere except in this app.
    pub(crate) async fn sign_out_other_sessions(&self) -> Result<(), ShellError> {
        let result = self.client.sign_out_other_sessions().await;
        let _ = self.publish_now(&self.client.view_model());
        result.map_err(map_account_error)
    }

    /// Fetches the zero-wake Cloud computer usage summary (`GET /v1/cloud/usage`).
    pub async fn fetch_cloud_usage(
        &self,
    ) -> Result<sigo_service_client::cloud::CloudUsageSummary, ShellError> {
        let summary = self
            .client
            .fetch_cloud_usage()
            .await
            .map_err(map_account_error)?;
        let _ = self.publish_now(&self.client.view_model());
        Ok(summary)
    }

    /// Dispatches a base64-encoded `sigo.desktop_bridge.v1` `WebToNative` frame through
    /// `AccountClient` and returns the base64-encoded `NativeToWeb` response frame.
    pub async fn dispatch_bridge_frame_b64(&self, frame_b64: &str) -> Result<String, ShellError> {
        let raw = BASE64_STD.decode(frame_b64).map_err(|err| {
            ShellError::InvalidIntent(format!("invalid base64 bridge frame: {err}"))
        })?;
        let reply = self
            .client
            .handle_desktop_bridge_frame(&raw, |request_id| self.poll_sign_in_request(request_id))
            .await
            .map_err(|err| ShellError::InvalidIntent(err.to_string()))?;
        let _ = self.publish_now(&self.client.view_model());
        Ok(BASE64_STD.encode(reply))
    }

    /// Resolves the active native confirmation sheet (called by TSX buttons or `DF-05` automation).
    pub fn resolve_confirmation(
        &self,
        id: Option<u64>,
        confirmed: bool,
    ) -> Result<ConfirmationRecord, ShellError> {
        let decision = if confirmed {
            ConfirmationDecision::Confirmed
        } else {
            ConfirmationDecision::Cancelled
        };
        let record = self.confirmation.resolve(id, decision)?;
        let _ = self.publish_now(&self.client.view_model());
        Ok(record)
    }

    fn publish_now(&self, view: &AccountViewModel) -> AccountSnapshot {
        let next_rev = self
            .revision
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        let extra = self
            .extra_state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let snap = build_snapshot(view, self.confirmation.pending().as_ref(), &extra, next_rev);
        let _ = self.snapshot_tx.send_replace(snap.clone());
        snap
    }
}

fn build_snapshot(
    view: &AccountViewModel,
    pending: Option<&PendingConfirmation>,
    extra: &AccountExtraState,
    revision: u64,
) -> AccountSnapshot {
    let phase = match view.phase {
        AccountPhase::SignedOut => "signedOut",
        AccountPhase::SigningIn => "signingIn",
        AccountPhase::SignedIn => "signedIn",
        AccountPhase::Failed => "failed",
    };
    let provider = match view.provider {
        Some(AccountProvider::Github) => "github",
        Some(AccountProvider::Google) => "google",
        Some(AccountProvider::Apple) => "apple",
        None => "",
    };
    let failure_code = match view.failure {
        Some(SignInFailure::SignInFailed) => "sign_in_failed",
        Some(SignInFailure::ServiceUnreachable) => "service_unreachable",
        Some(SignInFailure::KeychainDenied) => "keychain_denied",
        Some(SignInFailure::BrowserUnavailable) => "browser_unavailable",
        Some(SignInFailure::RequestExpired) => "request_expired",
        Some(SignInFailure::ServiceUpdateRequired) => "service_update_required",
        Some(SignInFailure::DesktopUpdateRequired) => "desktop_update_required",
        None => "",
    };
    let credential_source = match view.credential_source {
        Some(CredentialSource::InteractiveSession) => "interactiveSession",
        Some(CredentialSource::PersonalAccessToken) => "personalAccessToken",
        None => "",
    };

    AccountSnapshot {
        phase: phase.into(),
        service_origin: view.service_origin.clone(),
        server_host: view.server_host.clone(),
        official: view.official,
        account_id: view.account.as_ref().map(|a| a.id.clone()).into(),
        account_name: view
            .account
            .as_ref()
            .map(|a| a.name.clone())
            .unwrap_or_default(),
        account_email: view
            .account
            .as_ref()
            .map(|a| a.email.clone())
            .unwrap_or_default(),
        provider: provider.into(),
        failure_code: failure_code.into(),
        linked_notice_server: view
            .linked_notice
            .as_ref()
            .map(|n| n.server.clone())
            .unwrap_or_default(),
        linked_notice_account: view
            .linked_notice
            .as_ref()
            .and_then(|n| n.account_name.clone())
            .unwrap_or_default(),
        credential_source: credential_source.into(),
        can_manage_personal_access_tokens: view.can_manage_personal_access_tokens,
        service_switch_error: extra.service_switch_error.clone(),
        relay_origin: extra.relay_origin.clone(),
        has_cached_jwt: view.has_cached_account_jwt,
        jwt_expires_at_ms: view.account_jwt_expires_at_ms.unwrap_or(0),
        unreached_computers: view.unreached_computers.clone(),
        has_pending_confirmation: pending.is_some(),
        confirm_id: pending.map_or(0, |p| p.id),
        confirm_action_kind: pending.map(|p| p.action_kind.clone()).unwrap_or_default(),
        confirm_title: pending.map(|p| p.title.clone()).unwrap_or_default(),
        confirm_message: pending.map(|p| p.message.clone()).unwrap_or_default(),
        confirm_target: pending.map(|p| p.target.clone()).unwrap_or_default(),
        confirm_label: pending.map(|p| p.confirm_label.clone()).unwrap_or_default(),
        confirm_cancel_label: pending.map(|p| p.cancel_label.clone()).unwrap_or_default(),
        confirm_destructive: pending.is_some_and(|p| p.destructive),
        revision,
    }
}

async fn read_cli_linked_notice(
    state_dir: Option<&std::path::Path>,
    active_origin: &ServiceOrigin,
) -> Option<LinkedAccountNotice> {
    let link = LocalHost::account_link(state_dir?).await?;
    linked_notice(link, active_origin)
}

fn linked_notice(
    link: LocalAccountLink,
    active_origin: &ServiceOrigin,
) -> Option<LinkedAccountNotice> {
    if link.service != active_origin.as_str() {
        return None;
    }
    Some(LinkedAccountNotice {
        server: server_host_from_origin(active_origin),
        account_name: link.account_name,
    })
}

fn map_account_error(err: AccountError) -> ShellError {
    match err {
        AccountError::ActionCancelled => ShellError::ActionCancelled,
        AccountError::Unauthenticated | AccountError::SessionExpired => {
            ShellError::Unauthenticated(err.to_string())
        }
        AccountError::InvalidRequest(msg) | AccountError::ExternalBrowser(msg) => {
            ShellError::InvalidIntent(msg)
        }
        other => ShellError::Account(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_state_dir() -> PathBuf {
        // The macOS temporary path can exceed the Unix socket length limit.
        let dir = PathBuf::from("/tmp").join(format!("sigo-account-{}", uuid::Uuid::new_v4()));
        sigo_host_state::ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn offline_link_notice_leaves_the_state_directory_empty() {
        let dir = test_state_dir();
        let origin = ServiceOrigin::parse("https://api.sigo.test").unwrap();
        assert!(read_cli_linked_notice(Some(&dir), &origin).await.is_none());
        assert!(std::fs::read_dir(&dir).unwrap().next().is_none());
        std::fs::remove_dir(&dir).unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn an_unresponsive_daemon_does_not_hold_the_link_notice_open() {
        use std::os::unix::fs::PermissionsExt;

        let dir = test_state_dir();
        let socket = dir.join(sigo_host_state::DAEMON_SOCKET_FILE);
        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        let origin = ServiceOrigin::parse("https://api.sigo.test").unwrap();
        let notice = tokio::time::timeout(
            std::time::Duration::from_secs(4),
            read_cli_linked_notice(Some(&dir), &origin),
        )
        .await
        .unwrap();
        assert!(notice.is_none());
        drop(listener);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn linked_notice_is_scoped_to_the_active_service() {
        let origin = ServiceOrigin::parse("http://127.0.0.1:8080").unwrap();
        let link = |account_name| LocalAccountLink {
            service: origin.as_str().to_owned(),
            account_id: "acct-1".parse().unwrap(),
            account_name,
        };
        let notice = linked_notice(link(None), &origin).unwrap();
        assert_eq!(notice.server, "127.0.0.1:8080");
        assert_eq!(notice.account_name, None);
        assert_eq!(
            linked_notice(link(Some("Ada".into())), &origin)
                .unwrap()
                .account_name
                .as_deref(),
            Some("Ada")
        );
        let other = ServiceOrigin::parse("https://api.sigo.test").unwrap();
        assert!(linked_notice(link(None), &other).is_none());
    }

    #[test]
    fn sign_in_opens_web_pages_only() {
        let store = ShellStore::new();
        for launch_system_browser in [false, true] {
            let browser = ShellExternalBrowser {
                store: store.clone(),
                launch_system_browser,
            };
            assert!(matches!(
                browser.open_external("mailto:a@b.c"),
                Err(AccountError::ExternalBrowser(_))
            ));
        }
        assert_eq!(
            store.with_hooks(|hooks| hooks.opened_urls.len()).unwrap(),
            0
        );
    }
}
