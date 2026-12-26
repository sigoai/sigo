//! Consumer-owned port traits and standard adapters for `sigo-account-client` (ADR-0087 §9).

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_platform::keychain::{KeychainBackend, KeychainError};
use sigo_service_client::account::{AccountSession, AddDeviceLogin, DeleteUserOutcome};
use sigo_service_client::cloud::CloudUsageSummary;
use sigo_service_client::environments::{
    AccountEnvironments, EnvironmentLinkOutcome, EnvironmentLinkRequest,
};
use sigo_service_client::pat::{
    CreatePersonalAccessTokenRequest, CreatedPersonalAccessToken, PersonalAccessTokenSummary,
};
use sigo_service_client::{ServiceClient, ServiceError};
use sigo_types::secret::SecretString;

use crate::error::AccountError;
use crate::lifecycle::{AccountProfile, CredentialSource};

/// Boxed `Send` future alias used by object-safe async ports.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// macOS / OS Keychain service identifier for the Sigo Desktop app.
pub const DESKTOP_KEYCHAIN_SERVICE: &str = "sh.sigo.desktop";

const DESKTOP_SIGN_IN_KEY: &str = "desktop-sign-in:v1";

/// Long-lived Desktop account session stored in Keychain (never exposed to TSX or Web surfaces).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredDesktopSession {
    pub service_origin: String,
    pub bearer: SecretString,
    pub account: AccountProfile,
    #[serde(default = "default_credential_source")]
    pub credential_source: CredentialSource,
    #[serde(default)]
    pub pending_confirmation: Option<PendingDesktopConfirmation>,
}

fn default_credential_source() -> CredentialSource {
    CredentialSource::InteractiveSession
}

/// Proof associated with a Keychain session that has not yet been confirmed.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingDesktopConfirmation {
    pub request_id: String,
    pub verifier: SecretString,
    pub expires_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PendingDesktopConfirmationWire<'a> {
    request_id: &'a str,
    verifier: &'a str,
    expires_at: i64,
}

impl<'a> From<&'a PendingDesktopConfirmation> for PendingDesktopConfirmationWire<'a> {
    fn from(proof: &'a PendingDesktopConfirmation) -> Self {
        Self {
            request_id: &proof.request_id,
            verifier: proof.verifier.expose_secret(),
            expires_at: proof.expires_at,
        }
    }
}

pub(crate) fn serialize_pending_confirmation<S>(
    proof: &PendingDesktopConfirmation,
    serializer: S,
) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    PendingDesktopConfirmationWire::from(proof).serialize(serializer)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredDesktopSessionWire<'a> {
    service_origin: &'a str,
    bearer: &'a str,
    account: &'a AccountProfile,
    credential_source: CredentialSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_confirmation: Option<PendingDesktopConfirmationWire<'a>>,
}

/// Computes the deterministic Keychain item name for a Service origin.
pub fn desktop_keychain_account_key(service_origin: &str) -> String {
    let digest = Sha256::digest(service_origin.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    format!("desktop-session:{hex}")
}

fn desktop_session_v2_key(service_origin: &str) -> String {
    desktop_keychain_account_key(service_origin).replacen(
        "desktop-session:",
        "desktop-session:v2:",
        1,
    )
}

/// Port for persisting and wiping the long-lived Desktop Account bearer credential.
pub trait KeychainPort: Send + Sync {
    /// Loads the versioned Desktop sign-in record.
    fn load_desktop_sign_in(&self) -> Result<Option<SecretString>, AccountError>;

    /// Atomically replaces the versioned Desktop sign-in record.
    fn save_desktop_sign_in(&self, record: &SecretString) -> Result<(), AccountError>;

    /// Clears the sign-in record once there are no attempts to recover or retire.
    fn clear_desktop_sign_in(&self) -> Result<(), AccountError>;

    /// Loads a stored session for `service_origin`, if present.
    fn load_session(
        &self,
        service_origin: &str,
    ) -> Result<Option<StoredDesktopSession>, AccountError>;

    /// Persists or replaces a stored session for `session.service_origin`.
    fn save_session(&self, session: &StoredDesktopSession) -> Result<(), AccountError>;

    /// Removes any stored session for `service_origin`. Returns `true` if one existed.
    fn clear_session(&self, service_origin: &str) -> Result<bool, AccountError>;
}

/// Keychain adapter backed by `sigo-platform`'s `KeychainBackend` (`SystemKeychain` in prod,
/// `FakeKeychain` in unit tests).
pub struct PlatformKeychainPort<K: KeychainBackend> {
    backend: K,
    service_name: String,
}

impl<K: KeychainBackend> PlatformKeychainPort<K> {
    /// Creates a Keychain port backed by a caller-provided `KeychainBackend`.
    pub fn with_backend(backend: K, service_name: impl Into<String>) -> Self {
        Self {
            backend,
            service_name: service_name.into(),
        }
    }

    fn map_err(err: &KeychainError) -> AccountError {
        AccountError::Keychain(err.to_string())
    }
}

impl<K: KeychainBackend> KeychainPort for PlatformKeychainPort<K> {
    fn load_desktop_sign_in(&self) -> Result<Option<SecretString>, AccountError> {
        self.backend
            .get(&self.service_name, DESKTOP_SIGN_IN_KEY)
            .map_err(|err| Self::map_err(&err))
    }

    fn save_desktop_sign_in(&self, record: &SecretString) -> Result<(), AccountError> {
        self.backend
            .set(
                &self.service_name,
                DESKTOP_SIGN_IN_KEY,
                record.expose_secret(),
            )
            .map_err(|err| Self::map_err(&err))
    }

    fn clear_desktop_sign_in(&self) -> Result<(), AccountError> {
        self.backend
            .delete(&self.service_name, DESKTOP_SIGN_IN_KEY)
            .map_err(|err| Self::map_err(&err))?;
        Ok(())
    }

    fn load_session(
        &self,
        service_origin: &str,
    ) -> Result<Option<StoredDesktopSession>, AccountError> {
        let legacy_key = desktop_keychain_account_key(service_origin);
        let key = desktop_session_v2_key(service_origin);
        let current = self
            .backend
            .get(&self.service_name, &key)
            .map_err(|err| Self::map_err(&err))?;
        let legacy = current.is_none();
        let raw = match current {
            Some(raw) => Some(raw),
            None => self
                .backend
                .get(&self.service_name, &legacy_key)
                .map_err(|err| Self::map_err(&err))?,
        };
        let Some(raw) = raw else {
            return Ok(None);
        };
        let parsed: StoredDesktopSession = serde_json::from_str(raw.expose_secret())
            .map_err(|err| AccountError::Keychain(format!("corrupt stored session: {err}")))?;
        if parsed.service_origin != service_origin
            || parsed.bearer.expose_secret().is_empty()
            || (legacy && parsed.pending_confirmation.is_some())
        {
            return Ok(None);
        }
        Ok(Some(parsed))
    }

    fn save_session(&self, session: &StoredDesktopSession) -> Result<(), AccountError> {
        let key = desktop_session_v2_key(&session.service_origin);
        let wire = StoredDesktopSessionWire {
            service_origin: &session.service_origin,
            bearer: session.bearer.expose_secret(),
            account: &session.account,
            credential_source: session.credential_source,
            pending_confirmation: session
                .pending_confirmation
                .as_ref()
                .map(PendingDesktopConfirmationWire::from),
        };
        let encoded = serde_json::to_string(&wire)
            .map_err(|err| AccountError::Keychain(format!("failed to serialize session: {err}")))?;
        self.backend
            .set(&self.service_name, &key, &encoded)
            .map_err(|err| Self::map_err(&err))
    }

    fn clear_session(&self, service_origin: &str) -> Result<bool, AccountError> {
        // Clear the fallback first so a partial failure cannot restore an older session.
        let legacy = self
            .backend
            .delete(
                &self.service_name,
                &desktop_keychain_account_key(service_origin),
            )
            .map_err(|err| Self::map_err(&err))?;
        let current = self
            .backend
            .delete(&self.service_name, &desktop_session_v2_key(service_origin))
            .map_err(|err| Self::map_err(&err))?;
        Ok(legacy || current)
    }
}

/// Port for opening validated `http://` / `https://` URLs in the user's system browser.
pub trait ExternalBrowserPort: Send + Sync {
    /// Opens a validated `http://` or `https://` URL in the system browser.
    fn open_external(&self, url: &str) -> Result<(), AccountError>;
}

/// Structured native confirmation prompt describing a sensitive account operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmationPrompt {
    /// Stable action identifier (e.g. `"create_personal_access_token"`, `"delete_account"`).
    pub action_kind: String,
    /// Human-readable dialog title naming the operation.
    pub title: String,
    /// Clear description naming both the operation and the target object / account / server.
    pub message: String,
    /// Target object name or identifier (e.g. token name, computer name, user code, account email).
    pub target: String,
    /// Label for the confirming button.
    pub confirm_label: String,
    /// Label for the cancelling button.
    pub cancel_label: String,
    /// Whether the operation is destructive (rendered with danger styling).
    pub destructive: bool,
}

/// User decision from a native confirmation sheet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfirmationDecision {
    Confirmed,
    Cancelled,
}

/// Port for presenting native confirmation sheets before executing sensitive Service operations.
pub trait ConfirmationPort: Send + Sync {
    /// Presents `prompt` natively and resolves with the user's explicit decision.
    fn confirm(
        &self,
        prompt: ConfirmationPrompt,
    ) -> BoxFuture<'_, Result<ConfirmationDecision, AccountError>>;
}

/// Notification delivered to listeners whenever an Account session ends (sign-out, expiry, deletion).
///
/// Used by Web surfaces (`SIGO-1059`) to wipe per-account `WKWebsiteDataStore` and push
/// `SessionCleared` envelopes over `sigo.desktop_bridge.v1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignOutEvent {
    pub service_origin: String,
    pub account_id: Option<String>,
    pub reason: String,
}

/// Listener notified when an Account session is cleared.
pub trait SignOutListenerPort: Send + Sync {
    fn on_signed_out(&self, event: SignOutEvent);
}

/// Ends this device's trust when the user signs out or deletes the account (ADR-0098).
///
/// An expired session is not a sign-out: it never reaches this port, so the device key stays and
/// signing in again needs no new approval.
pub trait DeviceTrustPort: Send + Sync {
    /// Revokes this device on every reachable computer while the session still works, and returns
    /// the names of the computers that could not be told.
    fn end_trust(&self) -> BoxFuture<'_, Vec<String>>;

    /// Deletes the device key. Called once the session is gone, so nothing can enroll a new one.
    fn forget_device(&self) -> BoxFuture<'_, ()>;
}

/// No-op sign-out listener for callers that do not yet host Web surfaces.
#[derive(Debug, Default)]
pub struct NoopSignOutListener;

impl SignOutListenerPort for NoopSignOutListener {
    fn on_signed_out(&self, _event: SignOutEvent) {}
}

/// Port abstracting Service HTTP operations (backed in production by `sigo_service_client::ServiceClient`).
pub trait ServiceAccountPort: Send + Sync {
    fn get_session<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<Option<AccountSession>, ServiceError>>;

    fn sign_out<'a>(&'a self, bearer: &'a str) -> BoxFuture<'a, Result<(), ServiceError>>;

    fn mint_account_token<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<SecretString, ServiceError>>;

    fn create_personal_access_token<'a>(
        &'a self,
        bearer: &'a str,
        request: &'a CreatePersonalAccessTokenRequest,
    ) -> BoxFuture<'a, Result<CreatedPersonalAccessToken, ServiceError>>;

    fn list_personal_access_tokens<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<Vec<PersonalAccessTokenSummary>, ServiceError>>;

    fn revoke_personal_access_token<'a>(
        &'a self,
        bearer: &'a str,
        id: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>>;

    /// Ends every session of the account except the one of `bearer`.
    fn revoke_other_sessions<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>>;

    fn fetch_cloud_usage<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<CloudUsageSummary, ServiceError>>;

    fn link_environment<'a>(
        &'a self,
        bearer: &'a str,
        request: &'a EnvironmentLinkRequest,
    ) -> BoxFuture<'a, Result<EnvironmentLinkOutcome, ServiceError>>;

    fn list_environments<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<AccountEnvironments, ServiceError>>;

    fn approve_device_code<'a>(
        &'a self,
        bearer: &'a str,
        user_code: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>>;

    fn deny_device_code<'a>(
        &'a self,
        bearer: &'a str,
        user_code: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>>;

    fn issue_add_device_login<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<AddDeviceLogin, ServiceError>>;

    fn cancel_add_device_login<'a>(
        &'a self,
        bearer: &'a str,
        token: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>>;

    fn delete_user<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<DeleteUserOutcome, ServiceError>>;
}

/// Production `ServiceAccountPort` delegating directly to the single workspace `ServiceClient`.
#[derive(Debug, Clone)]
pub struct HttpServiceAccountPort {
    client: Arc<ServiceClient>,
}

impl HttpServiceAccountPort {
    /// Wraps an existing `sigo_service_client::ServiceClient`.
    pub fn new(client: ServiceClient) -> Self {
        Self {
            client: Arc::new(client),
        }
    }

    /// Returns a reference to the underlying `ServiceClient`.
    pub fn client(&self) -> &ServiceClient {
        &self.client
    }
}

impl ServiceAccountPort for HttpServiceAccountPort {
    fn get_session<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<Option<AccountSession>, ServiceError>> {
        Box::pin(async move { self.client.get_session(bearer).await })
    }

    fn sign_out<'a>(&'a self, bearer: &'a str) -> BoxFuture<'a, Result<(), ServiceError>> {
        Box::pin(async move { self.client.sign_out(bearer).await })
    }

    fn mint_account_token<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<SecretString, ServiceError>> {
        Box::pin(async move { self.client.mint_account_token(bearer).await })
    }

    fn create_personal_access_token<'a>(
        &'a self,
        bearer: &'a str,
        request: &'a CreatePersonalAccessTokenRequest,
    ) -> BoxFuture<'a, Result<CreatedPersonalAccessToken, ServiceError>> {
        Box::pin(async move {
            self.client
                .create_personal_access_token(bearer, request)
                .await
        })
    }

    fn list_personal_access_tokens<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<Vec<PersonalAccessTokenSummary>, ServiceError>> {
        Box::pin(async move { self.client.list_personal_access_tokens(bearer).await })
    }

    fn revoke_personal_access_token<'a>(
        &'a self,
        bearer: &'a str,
        id: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        Box::pin(async move { self.client.revoke_personal_access_token(bearer, id).await })
    }

    fn revoke_other_sessions<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        Box::pin(async move { self.client.revoke_other_sessions(bearer).await })
    }

    fn fetch_cloud_usage<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<CloudUsageSummary, ServiceError>> {
        Box::pin(async move { self.client.fetch_cloud_usage(bearer).await })
    }

    fn link_environment<'a>(
        &'a self,
        bearer: &'a str,
        request: &'a EnvironmentLinkRequest,
    ) -> BoxFuture<'a, Result<EnvironmentLinkOutcome, ServiceError>> {
        Box::pin(async move { self.client.link_environment(bearer, request).await })
    }

    fn list_environments<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<AccountEnvironments, ServiceError>> {
        Box::pin(async move { self.client.list_environments(bearer).await })
    }

    fn approve_device_code<'a>(
        &'a self,
        bearer: &'a str,
        user_code: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        Box::pin(async move {
            // Claim the short code under this interactive session first because embedded Web
            // surfaces (holding only an Account JWT) cannot call SESSION_ONLY GET /api/auth/device.
            let _ = self.client.review_device_code(bearer, user_code).await?;
            self.client.approve_device_code(bearer, user_code).await
        })
    }

    fn deny_device_code<'a>(
        &'a self,
        bearer: &'a str,
        user_code: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        Box::pin(async move {
            let _ = self.client.review_device_code(bearer, user_code).await?;
            self.client.deny_device_code(bearer, user_code).await
        })
    }

    fn issue_add_device_login<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<AddDeviceLogin, ServiceError>> {
        Box::pin(async move { self.client.issue_add_device_login(bearer).await })
    }

    fn cancel_add_device_login<'a>(
        &'a self,
        bearer: &'a str,
        token: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        Box::pin(async move { self.client.cancel_add_device_login(bearer, token).await })
    }

    fn delete_user<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<DeleteUserOutcome, ServiceError>> {
        Box::pin(async move { self.client.delete_user(bearer).await })
    }
}
