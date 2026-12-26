//! Single-owner `AccountClient` managing Desktop sign-in, Keychain bearer storage,
//! 15-minute Account JWT caching/refresh, sign-out wipe, and native-confirmed sensitive actions.

use sigo_types::id::{PersonalAccessTokenId, SignInRequestId};
use std::sync::{Arc, OnceLock, RwLock as StdRwLock};

use sigo_service_client::account::DeleteUserOutcome;
use sigo_service_client::cloud::CloudUsageSummary;
use sigo_service_client::pat::{
    CreatePersonalAccessTokenRequest, PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE,
    PersonalAccessTokenSummary,
};
use sigo_service_client::{DEFAULT_SERVICE_ORIGIN, ServiceError, ServiceOrigin};
use sigo_types::secret::SecretString;
use sigo_types::time::Clock;
use tokio::sync::{Mutex, Notify, watch};

mod desktop_sign_in;

use crate::bridge;
use crate::error::{AccountError, BridgeDecodeError};
use crate::jwt::{AccountJwt, parse_and_validate_account_jwt};
use crate::lifecycle::{
    AccountLifecycle, AccountProfile, AccountViewModel, CredentialSource, LinkedAccountNotice,
    SignInFailure, generate_pkce, server_host_from_origin,
};
use crate::ports::{
    ConfirmationDecision, ConfirmationPort, DeviceTrustPort, ExternalBrowserPort, KeychainPort,
    NoopSignOutListener, ServiceAccountPort, SignOutEvent, SignOutListenerPort,
    StoredDesktopSession,
};
use crate::sensitive::{
    SensitiveAction, SensitiveActionResult, build_confirmation_prompt, normalize_user_code,
    validate_sensitive_action,
};

/// Dependencies injected into `AccountClient` by the composition root (`sigo-native` or tests).
pub struct AccountClientPorts {
    pub service_origin: ServiceOrigin,
    pub official: bool,
    pub keychain: Arc<dyn KeychainPort>,
    pub service: Arc<dyn ServiceAccountPort>,
    pub browser: Arc<dyn ExternalBrowserPort>,
    pub confirmation: Arc<dyn ConfirmationPort>,
    pub sign_out_listener: Arc<dyn SignOutListenerPort>,
    pub clock: Arc<dyn Clock>,
    /// Optional display-only computer name shown for browser sign-in.
    pub computer_name: Option<String>,
}

impl AccountClientPorts {
    /// Returns whether `origin` matches the default official Sigo Service origin.
    pub fn is_official_origin(origin: &ServiceOrigin) -> bool {
        origin.as_str() == DEFAULT_SERVICE_ORIGIN
    }

    /// Creates a `NoopSignOutListener` wrapped in `Arc`.
    pub fn noop_sign_out_listener() -> Arc<dyn SignOutListenerPort> {
        Arc::new(NoopSignOutListener)
    }
}

struct AccountState {
    lifecycle: AccountLifecycle,
    bearer: Option<SecretString>,
    cached_jwt: Option<AccountJwt>,
    linked_notice: Option<LinkedAccountNotice>,
    unreached_computers: Vec<String>,
}

impl AccountState {
    fn restored(
        session: Option<StoredDesktopSession>,
        linked_notice: Option<LinkedAccountNotice>,
    ) -> Self {
        let (lifecycle, bearer) = match session {
            Some(stored) => match stored.pending_confirmation.clone() {
                Some(pending) => (
                    AccountLifecycle::BrowserRequest {
                        pending,
                        browser_url: None,
                        staged: Some(Box::new(stored)),
                        retire_requested: false,
                        failure: None,
                        linked_notice: linked_notice.clone(),
                    },
                    None,
                ),
                None => (
                    AccountLifecycle::SignedIn {
                        account: stored.account,
                        service_origin: stored.service_origin,
                        credential_source: stored.credential_source,
                    },
                    Some(stored.bearer),
                ),
            },
            None => (
                AccountLifecycle::SignedOut {
                    linked_notice: linked_notice.clone(),
                },
                None,
            ),
        };
        Self {
            lifecycle,
            bearer,
            cached_jwt: None,
            linked_notice,
            unreached_computers: Vec::new(),
        }
    }

    fn view_model(&self, service_origin: &ServiceOrigin, official: bool) -> AccountViewModel {
        let server_host = server_host_from_origin(service_origin);
        let (account, provider, failure, linked_notice, credential_source) = match &self.lifecycle {
            AccountLifecycle::SignedOut { linked_notice }
            | AccountLifecycle::StartingBrowserRequest { linked_notice, .. } => {
                (None, None, None, linked_notice.clone(), None)
            }
            AccountLifecycle::BrowserRequest {
                failure,
                linked_notice,
                ..
            } => (None, None, failure.clone(), linked_notice.clone(), None),
            AccountLifecycle::SignedIn {
                account,
                credential_source,
                ..
            } => (
                Some(account.clone()),
                account.provider.clone(),
                None,
                None,
                Some(*credential_source),
            ),
            AccountLifecycle::Failed {
                failure,
                linked_notice,
            } => (
                None,
                None,
                Some(failure.clone()),
                linked_notice.clone(),
                None,
            ),
        };
        let can_manage_personal_access_tokens =
            credential_source != Some(CredentialSource::PersonalAccessToken);

        AccountViewModel {
            phase: self.lifecycle.phase(),
            service_origin: service_origin.as_str().to_owned(),
            server_host,
            official,
            account,
            provider,
            failure,
            linked_notice,
            credential_source,
            can_manage_personal_access_tokens,
            has_cached_account_jwt: self.cached_jwt.is_some(),
            account_jwt_expires_at_ms: self.cached_jwt.as_ref().map(|jwt| jwt.expires_at_ms),
            unreached_computers: self.unreached_computers.clone(),
        }
    }
}

struct ServiceTarget {
    origin: ServiceOrigin,
    official: bool,
    port: Arc<dyn ServiceAccountPort>,
}

/// Desktop Account session client (Layer 3, ADR-0087 §3 & §9).
///
/// Owns the exhaustive `AccountLifecycle`, reads/writes the long-lived bearer exclusively through
/// `KeychainPort`, mints and caches 15-minute Account JWTs in memory for Web surfaces, and gates
/// every `SESSION_ONLY` sensitive operation behind explicit native confirmation.
pub struct AccountClient {
    target: StdRwLock<ServiceTarget>,
    keychain: Arc<dyn KeychainPort>,
    browser: Arc<dyn ExternalBrowserPort>,
    confirmation: Arc<dyn ConfirmationPort>,
    sign_out_listener: Arc<dyn SignOutListenerPort>,
    device_trust: OnceLock<Arc<dyn DeviceTrustPort>>,
    clock: Arc<dyn Clock>,
    computer_name: Option<String>,
    state: Mutex<AccountState>,
    desktop_sign_in_cleanup: Notify,
    view_tx: watch::Sender<AccountViewModel>,
}

impl AccountClient {
    /// Creates an `AccountClient` and restores any persisted Keychain session without blocking
    /// signed-out local startup.
    pub fn new(ports: AccountClientPorts) -> Self {
        let initial_state =
            Self::restore_account_state(ports.keychain.as_ref(), &ports.service_origin, None)
                .unwrap_or_else(|err| {
                    tracing::warn!(error = %err, "failed to restore Desktop account state");
                    let mut state = AccountState::restored(None, None);
                    state.lifecycle = AccountLifecycle::Failed {
                        failure: SignInFailure::KeychainDenied,
                        linked_notice: None,
                    };
                    state
                });
        let initial_view = initial_state.view_model(&ports.service_origin, ports.official);
        let (view_tx, _) = watch::channel(initial_view);

        Self {
            target: StdRwLock::new(ServiceTarget {
                origin: ports.service_origin,
                official: ports.official,
                port: ports.service,
            }),
            keychain: ports.keychain,
            browser: ports.browser,
            confirmation: ports.confirmation,
            sign_out_listener: ports.sign_out_listener,
            device_trust: OnceLock::new(),
            clock: ports.clock,
            computer_name: ports.computer_name,
            state: Mutex::new(initial_state),
            desktop_sign_in_cleanup: Notify::new(),
            view_tx,
        }
    }

    fn restore_account_state(
        keychain: &dyn KeychainPort,
        origin: &ServiceOrigin,
        notice: Option<LinkedAccountNotice>,
    ) -> Result<AccountState, AccountError> {
        let mut state = AccountState::restored(keychain.load_session(origin.as_str())?, notice);
        desktop_sign_in::restore_browser_request(keychain, origin, &mut state)?;
        Ok(state)
    }

    fn retry_account_restore(&self, state: &mut AccountState) -> Result<bool, AccountError> {
        if matches!(
            state.lifecycle,
            AccountLifecycle::Failed {
                failure: SignInFailure::KeychainDenied,
                ..
            }
        ) {
            *state = Self::restore_account_state(
                self.keychain.as_ref(),
                &self.service_origin(),
                state.linked_notice.clone(),
            )?;
            self.publish(state);
            return Ok(true);
        }
        Ok(false)
    }

    fn current_target(&self) -> (ServiceOrigin, bool, Arc<dyn ServiceAccountPort>) {
        let guard = self
            .target
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        (
            guard.origin.clone(),
            guard.official,
            Arc::clone(&guard.port),
        )
    }

    /// Returns the configured canonical Service origin.
    pub fn service_origin(&self) -> ServiceOrigin {
        self.target
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .origin
            .clone()
    }

    /// Signs in strictly in memory using an agent personal access token (`--agent`, `DP-040`).
    /// Never persists the token to Keychain.
    pub async fn sign_in_with_personal_access_token(
        &self,
        bearer: SecretString,
        account: AccountProfile,
    ) -> AccountViewModel {
        let (origin, _, _) = self.current_target();
        let mut guard = self.state.lock().await;
        guard.bearer = Some(bearer);
        guard.cached_jwt = None;
        guard.lifecycle = AccountLifecycle::SignedIn {
            account,
            service_origin: origin.as_str().to_owned(),
            credential_source: CredentialSource::PersonalAccessToken,
        };
        self.publish(&guard)
    }

    /// Switches the active Service origin live without restarting the app (`DP-047`).
    ///
    /// Must be called while signed out. Retires any pending request before persisting the
    /// new origin, then reloads the Keychain session for that origin.
    pub async fn switch_service_origin(
        &self,
        new_origin: ServiceOrigin,
        new_service: Arc<dyn ServiceAccountPort>,
        official: bool,
        persist_origin: impl FnOnce() -> Result<(), AccountError>,
    ) -> Result<AccountViewModel, AccountError> {
        let mut guard = self.state.lock().await;
        self.retry_account_restore(&mut guard)?;
        if matches!(guard.lifecycle, AccountLifecycle::SignedIn { .. }) {
            return Err(AccountError::InvalidRequest(
                "Sign out before switching the server address.".into(),
            ));
        }
        if let Err(error) = self.cancel_browser_request(&mut guard) {
            self.publish(&guard);
            return Err(error);
        }
        let notice = (self.service_origin() == new_origin)
            .then(|| guard.linked_notice.clone())
            .flatten();
        let restored = Self::restore_account_state(self.keychain.as_ref(), &new_origin, notice);
        let restored = match restored {
            Ok(restored) => restored,
            Err(error) => {
                self.publish(&guard);
                return Err(error);
            }
        };
        if let Err(error) = persist_origin() {
            self.publish(&guard);
            return Err(error);
        }
        {
            let mut target = self
                .target
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            target.origin = new_origin.clone();
            target.official = official;
            target.port = new_service;
        }
        *guard = restored;
        Ok(self.publish(&guard))
    }

    /// Returns the latest acyclic, secret-free view-model snapshot.
    pub fn view_model(&self) -> AccountViewModel {
        self.view_tx.borrow().clone()
    }

    /// Returns the Keychain-held Account session bearer for native composition-root operations
    /// (such as `BootstrapGrant` requests and local Host daemon Account linking).
    ///
    /// Never expose this secret to TSX, JS, or embedded Web surfaces.
    pub async fn session_bearer(&self) -> Result<SecretString, AccountError> {
        let guard = self.state.lock().await;
        guard.bearer.clone().ok_or(AccountError::Unauthenticated)
    }

    /// Subscribes to view-model snapshot updates.
    pub fn subscribe(&self) -> watch::Receiver<AccountViewModel> {
        self.view_tx.subscribe()
    }

    /// Sets or clears the CLI-linked notice (`DP-046`) surfaced when Desktop itself is signed out.
    /// Check the origin under the same lock as a Service switch so late replies cannot leak.
    pub async fn set_linked_notice(
        &self,
        origin: &ServiceOrigin,
        notice: Option<LinkedAccountNotice>,
    ) -> AccountViewModel {
        let mut guard = self.state.lock().await;
        if &self.service_origin() != origin {
            return self.view_model();
        }
        guard.linked_notice.clone_from(&notice);
        match &mut guard.lifecycle {
            AccountLifecycle::SignedOut { linked_notice }
            | AccountLifecycle::StartingBrowserRequest { linked_notice, .. }
            | AccountLifecycle::BrowserRequest { linked_notice, .. }
            | AccountLifecycle::Failed { linked_notice, .. } => {
                *linked_notice = notice;
            }
            AccountLifecycle::SignedIn { .. } => {}
        }
        self.publish(&guard)
    }

    /// Reloads session state from Keychain (useful when an external test seeds the keychain file).
    pub async fn reload_from_keychain(&self) -> Result<AccountViewModel, AccountError> {
        let mut guard = self.state.lock().await;
        let origin = self.service_origin();
        if !matches!(
            &guard.lifecycle,
            AccountLifecycle::BrowserRequest { .. }
                | AccountLifecycle::StartingBrowserRequest { .. }
        ) {
            *guard = Self::restore_account_state(
                self.keychain.as_ref(),
                &origin,
                guard.linked_notice.clone(),
            )?;
        }
        Ok(self.publish(&guard))
    }

    /// Reopens the exact pending browser sign-in URL so an existing browser flow stays valid (`DP-048`).
    pub async fn open_browser_again(&self) -> Result<AccountViewModel, AccountError> {
        let mut guard = self.state.lock().await;
        if let AccountLifecycle::BrowserRequest {
            browser_url: Some(url),
            failure,
            retire_requested: false,
            ..
        } = &mut guard.lifecycle
        {
            if self.browser.open_external(url).is_err() {
                *failure = Some(SignInFailure::BrowserUnavailable);
            } else if *failure == Some(SignInFailure::BrowserUnavailable) {
                *failure = None;
            }
        }
        Ok(self.publish(&guard))
    }

    /// Cancels an in-flight browser sign-in and returns cleanly to `SignedOut` (`DP-048`).
    pub async fn cancel_sign_in(&self) -> AccountViewModel {
        let mut guard = self.state.lock().await;
        if self.cancel_browser_request(&mut guard).is_err() {
            return self.publish(&guard);
        }
        if matches!(
            guard.lifecycle,
            AccountLifecycle::StartingBrowserRequest { .. }
        ) {
            let linked_notice = guard.linked_notice.clone();
            guard.lifecycle = AccountLifecycle::SignedOut { linked_notice };
        }
        self.publish(&guard)
    }

    /// Validates the active Keychain session against Service `GET /api/auth/get-session`.
    ///
    /// If the session was revoked or expired (HTTP 401 or `null` response), wipes Keychain,
    /// transitions to `SignedOut`, and notifies sign-out listeners.
    pub async fn verify_session(&self) -> Result<Option<AccountProfile>, AccountError> {
        let bearer = {
            let guard = self.state.lock().await;
            guard.bearer.clone()
        };
        let Some(bearer) = bearer else {
            return Ok(None);
        };

        let (_, _, service) = self.current_target();
        match service.get_session(bearer.expose_secret()).await {
            Ok(Some(session)) => {
                let mut guard = self.state.lock().await;
                if let AccountLifecycle::SignedIn { account, .. } = &mut guard.lifecycle {
                    account.id = session.user.id;
                    account.name = session.user.name;
                    account.email = session.user.email;
                    account.image = session.user.image;
                    let updated = account.clone();
                    self.publish(&guard);
                    return Ok(Some(updated));
                }
                Ok(None)
            }
            Ok(None) | Err(ServiceError::Unauthorized) => {
                self.wipe_local_session("session_expired").await?;
                Err(AccountError::SessionExpired)
            }
            Err(err) => Err(AccountError::Service(err)),
        }
    }

    /// Mints or returns a cached 15-minute Account JWT for Web surfaces and Relay admission.
    ///
    /// Proactively refreshes when within `ACCOUNT_JWT_REFRESH_LEAD_MS` of expiry or when
    /// `force_refresh` is true. Never writes the Account JWT to Keychain.
    pub async fn account_jwt(&self, force_refresh: bool) -> Result<AccountJwt, AccountError> {
        let now_ms = self.clock.now().0;
        let (bearer, account_id) = {
            let guard = self.state.lock().await;
            let Some(account) = guard.lifecycle.account() else {
                return Err(AccountError::Unauthenticated);
            };
            let Some(bearer) = guard.bearer.clone() else {
                return Err(AccountError::Unauthenticated);
            };
            if !force_refresh
                && let Some(cached) = &guard.cached_jwt
                && !cached.needs_refresh(now_ms)
                && cached.account_id == account.id
            {
                return Ok(cached.clone());
            }
            (bearer, account.id.clone())
        };

        let (origin, _, service) = self.current_target();
        let raw_jwt = match service.mint_account_token(bearer.expose_secret()).await {
            Ok(jwt) => jwt,
            Err(ServiceError::Unauthorized) => {
                self.wipe_local_session("session_expired").await?;
                return Err(AccountError::SessionExpired);
            }
            Err(err) => return Err(AccountError::Service(err)),
        };

        let parsed = parse_and_validate_account_jwt(raw_jwt, origin.as_str(), &account_id, now_ms)?;

        let mut guard = self.state.lock().await;
        if guard.lifecycle.account().map(|a| a.id.as_str()) == Some(account_id.as_str()) {
            guard.cached_jwt = Some(parsed.clone());
            self.publish(&guard);
        }
        Ok(parsed)
    }

    /// Binds the owner of this device's trust, which is built after the account client.
    pub fn bind_device_trust(&self, port: Arc<dyn DeviceTrustPort>) {
        if self.device_trust.set(port).is_err() {
            tracing::warn!("device trust is already bound");
        }
    }

    /// Forgets which computers the last sign-out could not reach, once the user has seen them.
    pub async fn dismiss_unreached_computers(&self) -> AccountViewModel {
        let mut guard = self.state.lock().await;
        guard.unreached_computers.clear();
        self.publish(&guard)
    }

    async fn forget_device(&self) {
        if let Some(port) = self.device_trust.get() {
            port.forget_device().await;
        }
    }

    /// Signs out: ends this device's trust on reachable computers, calls Service sign-out (ignoring
    /// 401/network errors after attempting), wipes Keychain bearer, clears cached JWT, transitions to
    /// `SignedOut`, notifies listeners, and deletes the device key.
    pub async fn sign_out(&self, reason: &str) -> Result<(), AccountError> {
        let bearer = {
            let guard = self.state.lock().await;
            guard.bearer.clone()
        };
        let mut unreached = Vec::new();
        if bearer.is_some()
            && let Some(port) = self.device_trust.get()
        {
            unreached = port.end_trust().await;
        }
        let (_, _, service) = self.current_target();
        if let Some(bearer) = bearer
            && let Err(err) = service.sign_out(bearer.expose_secret()).await
        {
            match err {
                ServiceError::Unauthorized => {}
                other => {
                    tracing::warn!(error = %other, "remote sign-out call failed; wiping local session anyway");
                }
            }
        }
        self.wipe_local_session(reason).await?;
        self.forget_device().await;
        if !unreached.is_empty() {
            let mut guard = self.state.lock().await;
            guard.unreached_computers = unreached;
            self.publish(&guard);
        }
        Ok(())
    }

    /// Executes a `SESSION_ONLY` sensitive account operation after explicit native confirmation.
    ///
    /// Guarantees:
    /// 1. Refuses immediately with `Unauthenticated` when signed out (no prompt, no Service call).
    /// 2. Validates action parameters before prompting.
    /// 3. Presents a native confirmation prompt naming the operation and target object.
    /// 4. If cancelled, returns `Err(AccountError::ActionCancelled)` with **zero** Service calls.
    /// 5. If confirmed, executes against Service using the Keychain bearer (never an Account JWT).
    pub async fn execute_sensitive_action(
        &self,
        action: SensitiveAction,
    ) -> Result<SensitiveActionResult, AccountError> {
        let (account, credential_source) = {
            let guard = self.state.lock().await;
            match &guard.lifecycle {
                AccountLifecycle::SignedIn {
                    account,
                    credential_source,
                    ..
                } => (account.clone(), *credential_source),
                _ => return Err(AccountError::Unauthenticated),
            }
        };
        if credential_source == CredentialSource::PersonalAccessToken
            && matches!(action, SensitiveAction::CreatePersonalAccessToken { .. })
        {
            return Err(AccountError::Forbidden(
                "personal_access_token_not_allowed".into(),
            ));
        }
        validate_sensitive_action(&action)?;

        let (origin, _, service) = self.current_target();
        let server_host = server_host_from_origin(&origin);
        let prompt = build_confirmation_prompt(&action, &account, &server_host);
        let decision = self.confirmation.confirm(prompt).await?;
        if decision != ConfirmationDecision::Confirmed {
            return Err(AccountError::ActionCancelled);
        }

        let bearer = {
            let guard = self.state.lock().await;
            guard.bearer.clone().ok_or(AccountError::Unauthenticated)?
        };

        let result = match action {
            SensitiveAction::CreatePersonalAccessToken {
                name,
                expires_in_days,
            } => {
                let req = CreatePersonalAccessTokenRequest {
                    name: name.trim().to_owned(),
                    expires_in_days,
                };
                service
                    .create_personal_access_token(bearer.expose_secret(), &req)
                    .await
                    .map(SensitiveActionResult::CreatedPersonalAccessToken)
            }
            SensitiveAction::LinkEnvironment {
                environment_id,
                proof_request,
                ..
            } => {
                let Some(req) = proof_request else {
                    return Err(AccountError::Unsupported(
                        "Linking a computer requires a signed proof from the local Host daemon."
                            .into(),
                    ));
                };
                service
                    .link_environment(bearer.expose_secret(), &req)
                    .await
                    .map(|outcome| SensitiveActionResult::EnvironmentLinked {
                        environment_id,
                        outcome,
                    })
            }
            SensitiveAction::ApproveDeviceCode { user_code, approve } => {
                let normalized = normalize_user_code(&user_code);
                let call = if approve {
                    service
                        .approve_device_code(bearer.expose_secret(), &normalized)
                        .await
                } else {
                    service
                        .deny_device_code(bearer.expose_secret(), &normalized)
                        .await
                };
                call.map(|()| SensitiveActionResult::DeviceCodeDecided {
                    user_code: normalized,
                    approved: approve,
                })
            }
            SensitiveAction::IssueAddDeviceLogin { cancel, token } => {
                if cancel {
                    let raw = token.unwrap_or_default();
                    service
                        .cancel_add_device_login(bearer.expose_secret(), &raw)
                        .await
                        .map(|()| SensitiveActionResult::AddDeviceLoginCancelled)
                } else {
                    service
                        .issue_add_device_login(bearer.expose_secret())
                        .await
                        .map(SensitiveActionResult::AddDeviceLoginIssued)
                }
            }
            SensitiveAction::DeleteAccount => service
                .delete_user(bearer.expose_secret())
                .await
                .map(SensitiveActionResult::AccountDeletion),
        };

        match result {
            Ok(SensitiveActionResult::AccountDeletion(DeleteUserOutcome::Deleted)) => {
                self.wipe_local_session("account_deleted").await?;
                self.forget_device().await;
                Ok(SensitiveActionResult::AccountDeletion(
                    DeleteUserOutcome::Deleted,
                ))
            }
            Ok(ok) => Ok(ok),
            Err(ServiceError::Unauthorized) => {
                self.wipe_local_session("session_expired").await?;
                Err(AccountError::SessionExpired)
            }
            Err(ServiceError::Forbidden { code }) => Err(AccountError::Forbidden(
                code.unwrap_or_else(|| "operation_forbidden".into()),
            )),
            Err(ServiceError::Status {
                status: 409,
                code,
                message,
            }) if code.as_deref() == Some(PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE) => {
                Err(AccountError::LimitReached(message.unwrap_or_else(|| {
                    "Personal access token limit reached.".into()
                })))
            }
            Err(err) => Err(AccountError::Service(err)),
        }
    }

    /// Lists personal access tokens for the signed-in account.
    ///
    /// Metadata only; plaintext tokens are never returned after creation.
    pub async fn list_personal_access_tokens(
        &self,
    ) -> Result<Vec<PersonalAccessTokenSummary>, AccountError> {
        let (bearer, credential_source) = {
            let guard = self.state.lock().await;
            let source = match &guard.lifecycle {
                AccountLifecycle::SignedIn {
                    credential_source, ..
                } => *credential_source,
                _ => return Err(AccountError::Unauthenticated),
            };
            let bearer = guard.bearer.clone().ok_or(AccountError::Unauthenticated)?;
            (bearer, source)
        };
        if credential_source == CredentialSource::PersonalAccessToken {
            return Err(AccountError::Forbidden(
                "personal_access_token_not_allowed".into(),
            ));
        }
        let (_, _, service) = self.current_target();
        match service
            .list_personal_access_tokens(bearer.expose_secret())
            .await
        {
            Ok(tokens) => Ok(tokens),
            Err(ServiceError::Unauthorized) => {
                self.wipe_local_session("session_expired").await?;
                Err(AccountError::SessionExpired)
            }
            Err(ServiceError::Forbidden { code }) => Err(AccountError::Forbidden(
                code.unwrap_or_else(|| "operation_forbidden".into()),
            )),
            Err(err) => Err(AccountError::Service(err)),
        }
    }

    /// Revokes an active personal access token or deletes an expired one.
    pub async fn revoke_personal_access_token(
        &self,
        id: &PersonalAccessTokenId,
    ) -> Result<(), AccountError> {
        let (bearer, credential_source) = {
            let guard = self.state.lock().await;
            let source = match &guard.lifecycle {
                AccountLifecycle::SignedIn {
                    credential_source, ..
                } => *credential_source,
                _ => return Err(AccountError::Unauthenticated),
            };
            let bearer = guard.bearer.clone().ok_or(AccountError::Unauthenticated)?;
            (bearer, source)
        };
        if credential_source == CredentialSource::PersonalAccessToken {
            return Err(AccountError::Forbidden(
                "personal_access_token_not_allowed".into(),
            ));
        }
        let (_, _, service) = self.current_target();
        match service
            .revoke_personal_access_token(bearer.expose_secret(), id)
            .await
        {
            Ok(()) => Ok(()),
            Err(ServiceError::Unauthorized) => {
                self.wipe_local_session("session_expired").await?;
                Err(AccountError::SessionExpired)
            }
            Err(ServiceError::Forbidden { code }) => Err(AccountError::Forbidden(
                code.unwrap_or_else(|| "operation_forbidden".into()),
            )),
            Err(err) => Err(AccountError::Service(err)),
        }
    }

    /// Signs the account out everywhere except here. Personal access tokens stay active.
    pub async fn sign_out_other_sessions(&self) -> Result<(), AccountError> {
        let (bearer, credential_source) = {
            let guard = self.state.lock().await;
            let source = match &guard.lifecycle {
                AccountLifecycle::SignedIn {
                    credential_source, ..
                } => *credential_source,
                _ => return Err(AccountError::Unauthenticated),
            };
            let bearer = guard.bearer.clone().ok_or(AccountError::Unauthenticated)?;
            (bearer, source)
        };
        if credential_source == CredentialSource::PersonalAccessToken {
            return Err(AccountError::Forbidden(
                "personal_access_token_not_allowed".into(),
            ));
        }
        let (_, _, service) = self.current_target();
        match service.revoke_other_sessions(bearer.expose_secret()).await {
            Ok(()) => Ok(()),
            Err(ServiceError::Unauthorized) => {
                self.wipe_local_session("session_expired").await?;
                Err(AccountError::SessionExpired)
            }
            Err(ServiceError::Forbidden { code }) => Err(AccountError::Forbidden(
                code.unwrap_or_else(|| "operation_forbidden".into()),
            )),
            Err(err) => Err(AccountError::Service(err)),
        }
    }

    /// Fetches the zero-wake Cloud computer usage summary (`GET /v1/cloud/usage`).
    pub async fn fetch_cloud_usage(&self) -> Result<CloudUsageSummary, AccountError> {
        let bearer = {
            let guard = self.state.lock().await;
            if !matches!(guard.lifecycle, AccountLifecycle::SignedIn { .. }) {
                return Err(AccountError::Unauthenticated);
            }
            guard.bearer.clone().ok_or(AccountError::Unauthenticated)?
        };
        let (_, _, service) = self.current_target();
        match service.fetch_cloud_usage(bearer.expose_secret()).await {
            Ok(summary) => Ok(summary),
            Err(ServiceError::Unauthorized) => {
                self.wipe_local_session("session_expired").await?;
                Err(AccountError::SessionExpired)
            }
            Err(ServiceError::Forbidden { code }) => Err(AccountError::Forbidden(
                code.unwrap_or_else(|| "operation_forbidden".into()),
            )),
            Err(err) => Err(AccountError::Service(err)),
        }
    }

    /// Dispatches an incoming `sigo.desktop_bridge.v1` `WebToNative` protobuf frame and returns
    /// the encoded `NativeToWeb` protobuf reply bytes.
    pub async fn handle_desktop_bridge_frame(
        &self,
        frame: &[u8],
        on_sign_in_started: impl FnOnce(SignInRequestId),
    ) -> Result<Vec<u8>, BridgeDecodeError> {
        bridge::dispatch_bridge_frame(self, frame, on_sign_in_started).await
    }

    /// Encodes an unsolicited `NativeToWeb` `SessionCleared` protobuf push frame.
    pub fn encode_session_cleared_frame(service_origin: &str, reason: &str) -> Vec<u8> {
        bridge::encode_session_cleared_frame(service_origin, reason)
    }

    /// Encodes an unsolicited `NativeToWeb` `AccountTokenResponse` protobuf push frame.
    pub fn encode_account_token_push_frame(jwt: &AccountJwt) -> Vec<u8> {
        bridge::encode_account_token_push_frame(jwt)
    }

    async fn wipe_local_session(&self, reason: &str) -> Result<(), AccountError> {
        let (origin, account_id) = {
            let mut guard = self.state.lock().await;
            let origin = self.service_origin();
            self.cancel_browser_request(&mut guard)?;
            self.clear_browser_request_record(&origin)?;
            let _ = self.keychain.clear_session(origin.as_str())?;
            let prev_id = guard.lifecycle.account().map(|a| a.id.clone());
            guard.bearer = None;
            guard.cached_jwt = None;
            let linked_notice = guard.linked_notice.clone();
            guard.lifecycle = AccountLifecycle::SignedOut { linked_notice };
            self.publish(&guard);
            (origin, prev_id)
        };
        self.sign_out_listener.on_signed_out(SignOutEvent {
            service_origin: origin.as_str().to_owned(),
            account_id,
            reason: reason.to_owned(),
        });
        Ok(())
    }

    fn publish(&self, state: &AccountState) -> AccountViewModel {
        let (origin, official, _) = self.current_target();
        let view = state.view_model(&origin, official);
        let _ = self.view_tx.send_replace(view.clone());
        view
    }
}
