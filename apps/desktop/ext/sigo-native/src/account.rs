//! Desktop Account controller and NSH `SigoAccount` module for `sigo-native` (SIGO-1050).

pub use crate::bindings::account::requests::SensitiveActionRequest;
pub use crate::bindings::account::snapshot::{AccountSnapshot, AccountStatus};
use crate::confirm_dialog::{ConfirmationBroker, ConfirmationRecord};
use crate::keychain::DesktopKeychain;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::self_host::{read_service_override, resolve_service_origin_file};
use crate::state::{ShellError, ShellIntent, ShellStore, validate_external_url};
use serde::{Deserialize, Serialize};
use sigo_account_client::{
    AccountError, AccountProfile, ConfirmationDecision, DesktopAccount, DesktopAccountPorts,
    DeviceTrustPort, ExternalBrowserPort, HttpServiceAccountPort, LinkedAccountNotice,
    LinkedNoticePort, SensitiveActionResult, ServiceAccountPort, server_host_from_origin,
};
use sigo_daemon_client::{LocalAccountLink, LocalHost};
use sigo_service_client::{DEFAULT_SERVICE_ORIGIN, ServiceClient, ServiceOrigin};
use sigo_types::id::{AccountId, PersonalAccessTokenId, SignInRequestId};
use sigo_types::{BoxFuture, secret::SecretString};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::watch;

/// Account JWT summary returned to automation or embedded Web surface bridge callers.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountJwtSummary {
    pub token: String,
    pub account_id: AccountId,
    pub service_origin: String,
    pub issued_at_ms: Option<i64>,
    pub expires_at_ms: i64,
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

/// Native ports and the typed NSH projection of the account client.
#[derive(Clone)]
pub struct AccountController {
    account: DesktopAccount,
    runtime: RuntimeSpawner,
    keychain: DesktopKeychain,
    snapshot_rx: watch::Receiver<AccountSnapshot>,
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
        #[cfg(any(debug_assertions, feature = "automation"))]
        let agent_launch = agent_origin.is_some();
        let service_origin = agent_origin
            .or(persisted_override)
            .unwrap_or_else(|| official_origin.clone());

        let service_client = ServiceClient::new(service_origin.clone()).map_err(|err| {
            ShellError::RuntimeInit(format!("failed to create ServiceClient: {err}"))
        })?;
        let service: Arc<dyn ServiceAccountPort> =
            Arc::new(HttpServiceAccountPort::new(service_client));

        // A pending agent launch must never resume a persisted session or browser request.
        #[cfg(any(debug_assertions, feature = "automation"))]
        let keychain = if agent_launch {
            DesktopKeychain::with_isolated_backend(None)
        } else {
            DesktopKeychain::from_env()
        };
        #[cfg(not(any(debug_assertions, feature = "automation")))]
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
        service_origin_file: PathBuf,
        service: Arc<dyn ServiceAccountPort>,
        keychain: DesktopKeychain,
        launch_system_browser: bool,
        computer_name: Option<String>,
        state_dir: Option<PathBuf>,
    ) -> Self {
        let has_host = state_dir.is_some();
        let (account, owner) = DesktopAccount::new(DesktopAccountPorts {
            origin: service_origin.clone(),
            official_origin,
            service_origin_file,
            service,
            browser: Arc::new(ShellExternalBrowser {
                store,
                launch_system_browser,
            }),
            keychain: keychain.port(),
            computer_name,
            linked_notice: Arc::new(HostNotice(state_dir)),
        });
        let (snapshot_rx, projection) = account.observe(AccountSnapshot::from);
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = async { tokio::join!(owner, projection); } => {}
            }
        });
        let controller = Self {
            account,
            runtime: runtime.spawner(),
            keychain,
            snapshot_rx,
        };
        let resumed = controller.clone();
        runtime.spawn_tracked(async move {
            if let Some(request_id) = resumed.account.client().pending_desktop_sign_in().await {
                resumed.poll_sign_in_request(request_id);
            }
            if has_host {
                resumed.refresh_linked_notice().await;
            }
        });
        let account = controller.account.clone();
        let shutdown = runtime.spawner().shutdown_token();
        runtime.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = account.client().reconcile_retired_desktop_sign_ins() => {}
            }
        });
        controller
    }

    /// Returns the latest acyclic, secret-free account snapshot.
    pub fn snapshot(&self) -> AccountSnapshot {
        self.account.snapshot().into()
    }

    /// Subscribes to account snapshot updates.
    pub fn subscribe(&self) -> watch::Receiver<AccountSnapshot> {
        self.snapshot_rx.clone()
    }

    /// Returns the configured canonical Service origin.
    pub fn service_origin(&self) -> ServiceOrigin {
        self.account.client().service_origin()
    }

    /// Returns the path to `service-origin.json` (`DP-047`).
    #[must_use]
    pub fn service_origin_file(&self) -> &std::path::Path {
        self.account.service_origin_file()
    }

    /// Signs in strictly in memory for `--agent` mode without persisting credentials (`DP-040`).
    pub async fn sign_in_agent_token(
        &self,
        bearer: SecretString,
        account: AccountProfile,
    ) -> AccountSnapshot {
        self.account
            .client()
            .sign_in_with_personal_access_token(bearer, account)
            .await;
        self.snapshot()
    }

    /// Probes `raw_address`, persists `service-origin.json` (`0o600`), and switches the active
    /// Service origin live across Account, Computers/Relay, and WebSurface (`DP-047`).
    pub async fn switch_service_origin(
        &self,
        raw_address: &str,
    ) -> Result<AccountSnapshot, ShellError> {
        self.account
            .switch_service_origin(raw_address)
            .await
            .map(Into::into)
            .map_err(map_account_error)
    }

    /// Removes the saved override and restores the official Service.
    pub async fn use_official_service(&self) -> Result<AccountSnapshot, ShellError> {
        self.account
            .use_official_service()
            .await
            .map(Into::into)
            .map_err(map_account_error)
    }

    pub fn clear_service_switch_error(&self) -> Result<AccountSnapshot, ShellError> {
        self.account
            .clear_service_switch_error()
            .map(Into::into)
            .map_err(map_account_error)
    }

    pub(crate) async fn confirm_phone_pairing(
        &self,
        expected_account: &AccountId,
        origin: &ServiceOrigin,
    ) -> bool {
        self.account
            .confirm_phone_pairing(expected_account, origin)
            .await
    }

    /// Returns the Keychain-held session bearer for native composition-root operations
    /// (BootstrapGrant requests and local Host daemon Account linking). Never expose to JS/TSX.
    pub async fn session_bearer(&self) -> Result<SecretString, ShellError> {
        self.account
            .client()
            .session_bearer()
            .await
            .map_err(map_account_error)
    }

    /// Returns a valid short-lived Account JWT secret for native Relay admission.
    pub async fn account_jwt_secret(
        &self,
        force_refresh: bool,
    ) -> Result<SecretString, ShellError> {
        self.account
            .client()
            .account_jwt(force_refresh)
            .await
            .map(|jwt| jwt.token)
            .map_err(map_account_error)
    }

    /// Mints or returns the cached Account JWT encoded as a base64 push frame.
    pub async fn account_jwt_push_frame_b64(
        &self,
        force_refresh: bool,
    ) -> Result<String, ShellError> {
        self.account
            .account_jwt_push_frame_b64(force_refresh)
            .await
            .map_err(map_account_error)
    }

    /// Returns the shared keychain wrapper.
    pub fn keychain(&self) -> &DesktopKeychain {
        &self.keychain
    }

    /// Returns the confirmation broker for `DF-05` inspection and resolution.
    pub fn confirmation(&self) -> &ConfirmationBroker {
        self.account.confirmation()
    }

    #[cfg(feature = "automation")]
    pub fn sign_out_events(&self) -> Vec<sigo_account_client::SignOutEvent> {
        self.account.sign_out_events()
    }

    pub async fn refresh_linked_notice(&self) -> AccountSnapshot {
        self.account.refresh_linked_notice().await;
        self.snapshot()
    }

    /// Begins versioned system-browser Account sign-in on the selected Service.
    pub async fn begin_sign_in(&self) -> Result<AccountSnapshot, ShellError> {
        let request = self
            .account
            .client()
            .begin_desktop_sign_in_request()
            .await
            .map_err(map_account_error)?;
        if let Some(request_id) = request {
            self.poll_sign_in_request(request_id);
        }
        Ok(self.snapshot())
    }

    fn poll_sign_in_request(&self, request_id: SignInRequestId) {
        let account = self.account.clone();
        let shutdown = self.runtime.shutdown_token();
        self.runtime.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = account.client().complete_desktop_sign_in_request(&request_id) => {}
            }
        });
    }

    /// Reopens the exact pending browser sign-in URL (`DP-048`).
    pub async fn open_browser_again(&self) -> Result<AccountSnapshot, ShellError> {
        self.account
            .client()
            .open_browser_again()
            .await
            .map_err(map_account_error)?;
        Ok(self.snapshot())
    }

    /// Cancels an in-progress browser sign-in (`DP-048`).
    pub async fn cancel_sign_in(&self) -> AccountSnapshot {
        self.account.client().cancel_sign_in().await;
        self.snapshot()
    }

    /// Signs out, wipes Keychain, clears cached Account JWT, and notifies listeners.
    pub async fn sign_out(&self, reason: &str) -> Result<AccountSnapshot, ShellError> {
        self.account
            .client()
            .sign_out(reason)
            .await
            .map_err(map_account_error)?;
        Ok(self.snapshot())
    }

    /// Binds the owner of this device's trust, which every explicit sign-out ends first.
    pub(crate) fn bind_device_trust(&self, port: Arc<dyn DeviceTrustPort>) {
        self.account.client().bind_device_trust(port);
    }

    /// Clears the notice about computers the last sign-out could not reach.
    pub async fn dismiss_unreached_computers(&self) -> AccountSnapshot {
        self.account.client().dismiss_unreached_computers().await;
        self.snapshot()
    }

    /// Mints or returns a cached 15-minute Account JWT.
    pub async fn mint_account_jwt(
        &self,
        force_refresh: bool,
    ) -> Result<AccountJwtSummary, ShellError> {
        let jwt = self
            .account
            .client()
            .account_jwt(force_refresh)
            .await
            .map_err(map_account_error)?;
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
    ) -> Result<SensitiveActionResult, ShellError> {
        self.account
            .client()
            .execute_sensitive_action(request.into())
            .await
            .map_err(map_account_error)
    }

    /// Lists personal access token metadata for the signed-in account (never returns secrets).
    pub async fn list_personal_access_tokens(
        &self,
    ) -> Result<Vec<sigo_service_client::PersonalAccessTokenSummary>, ShellError> {
        let tokens = self
            .account
            .client()
            .list_personal_access_tokens()
            .await
            .map_err(map_account_error)?;
        Ok(tokens)
    }

    /// Revokes an active personal access token or deletes an expired one.
    pub async fn revoke_personal_access_token(
        &self,
        id: &PersonalAccessTokenId,
    ) -> Result<(), ShellError> {
        self.account
            .client()
            .revoke_personal_access_token(id)
            .await
            .map_err(map_account_error)?;
        Ok(())
    }

    /// Whether this app holds an interactive session, which alone can end the other ones.
    pub(crate) fn can_sign_out_other_sessions(&self) -> bool {
        let view = self.account.client().view_model();
        view.phase == sigo_account_client::AccountPhase::SignedIn
            && view.credential_source
                == Some(sigo_account_client::CredentialSource::InteractiveSession)
    }

    /// Signs the account out everywhere except in this app.
    pub(crate) async fn sign_out_other_sessions(&self) -> Result<(), ShellError> {
        let result = self.account.client().sign_out_other_sessions().await;
        result.map_err(map_account_error)
    }

    /// Fetches the zero-wake Cloud computer usage summary (`GET /v1/cloud/usage`).
    pub async fn fetch_cloud_usage(
        &self,
    ) -> Result<sigo_service_client::CloudUsageSummary, ShellError> {
        let summary = self
            .account
            .client()
            .fetch_cloud_usage()
            .await
            .map_err(map_account_error)?;
        Ok(summary)
    }

    /// Dispatches a base64-encoded `sigo.desktop_bridge.v1` `WebToNative` frame through
    /// `AccountClient` and returns the base64-encoded `NativeToWeb` response frame.
    pub async fn dispatch_bridge_frame_b64(&self, frame_b64: &str) -> Result<String, ShellError> {
        self.account
            .dispatch_bridge_frame_b64(frame_b64, |request_id| {
                self.poll_sign_in_request(request_id)
            })
            .await
            .map_err(map_account_error)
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
        self.account
            .confirmation()
            .resolve(id, decision)
            .map_err(map_account_error)
    }
}

struct HostNotice(Option<PathBuf>);

impl LinkedNoticePort for HostNotice {
    fn linked_notice<'a>(
        &'a self,
        origin: &'a ServiceOrigin,
    ) -> BoxFuture<'a, Option<LinkedAccountNotice>> {
        Box::pin(read_cli_linked_notice(self.0.as_deref(), origin))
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

pub(crate) fn map_account_error(err: AccountError) -> ShellError {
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
