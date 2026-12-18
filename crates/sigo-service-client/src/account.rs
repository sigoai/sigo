//! Account discovery, session lookup, browser PKCE exchange, sign-out, and account JWT minting.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sigo_types::secret::SecretString;
use url::Url;

use crate::ServiceClient;
use crate::error::{ServiceError, ServiceResult};
use crate::origin::ServiceOrigin;

pub const SERVICE_METADATA_PATH: &str = "/.well-known/sigo";
pub const SERVICE_METADATA_VERSION: u32 = 2;
pub const ACCOUNT_AUTH_PATH: &str = "/api/auth";
pub const CLI_SIGN_IN_PATH: &str = "/v1/cli/sign-in";
pub const CLI_CALLBACK_PATH: &str = "/auth/callback";
pub const DESKTOP_PROTOCOL: &str = "sh.sigo.desktop";
pub const DESKTOP_CALLBACK_URL: &str = "sh.sigo.desktop:/auth/callback";
pub const DESKTOP_RETRY_URL: &str = "sh.sigo.desktop:/auth/retry";
pub const DESKTOP_SIGN_IN_PATH: &str = "/v1/desktop/sign-in";
pub const DESKTOP_SIGN_IN_COMPUTER_PARAM: &str = "computer";
pub const ADD_DEVICE_LOGIN_PATH: &str = "/add-device-login";
pub const DEVICE_CLIENT_ID: &str = "sigo-cli";
pub const DEVICE_GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";
pub const STALE_SESSION_CODE: &str = "SESSION_EXPIRED";
pub const APPLE_REVOKE_FAILED_CODE: &str = "APPLE_REVOKE_FAILED";
pub const OWNED_WORKSPACES_REQUIRE_ACTION_CODE: &str = "OWNED_WORKSPACES_REQUIRE_ACTION";

/// RFC 8628 §3.2 device authorization code returned by `POST /api/auth/device/code`.
#[derive(Debug, Clone, Deserialize)]
pub struct DeviceCode {
    pub device_code: SecretString,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: String,
    pub expires_in: u64,
    pub interval: u64,
}

/// Outcome of a single `POST /api/auth/device/token` poll (RFC 8628 §3.5).
#[derive(Debug, Clone)]
pub enum DeviceTokenPoll {
    Token(SecretString),
    AuthorizationPending,
    SlowDown,
    RateLimited { retry_after_ms: Option<u64> },
    AccessDenied,
    ExpiredToken,
}

/// Formats an 8-character device user code as `XXXX-XXXX` for display.
pub fn format_user_code(code: &str) -> String {
    if code.len() == 8 && code.is_ascii() {
        format!("{}-{}", &code[..4], &code[4..])
    } else {
        code.to_owned()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccountProvider {
    Github,
    Google,
    Apple,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ServiceMetadata {
    pub service: String,
    pub version: u32,
    pub providers: Vec<AccountProvider>,
    pub jwks: String,
    #[serde(default)]
    pub web: Option<String>,
    pub relay: String,
}

/// Ed25519 public signing key published in a Service's JWKS document.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ServiceSigningKey {
    pub kid: String,
    pub kty: String,
    pub crv: String,
    pub x: String,
}

#[derive(Deserialize)]
struct RawJwksDocument {
    keys: Vec<serde_json::Value>,
}

impl ServiceMetadata {
    pub fn relay_origin(&self) -> ServiceResult<ServiceOrigin> {
        ServiceOrigin::parse(&self.relay)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountUser {
    pub id: String,
    pub name: String,
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub expires_at: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalAccessTokenInfo {
    pub id: String,
    pub expires_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSession {
    pub user: AccountUser,
    pub session: SessionInfo,
    #[serde(default)]
    pub personal_access_token: Option<PersonalAccessTokenInfo>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BrowserTokenExchange {
    pub token: SecretString,
    pub user: AccountUser,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PkceAuthorizationCode {
    pub identifier: SecretString,
    pub state: String,
}

/// One-time "Add phone" login handoff token issued by `POST /api/auth/add-device-login/issue`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddDeviceLogin {
    pub token: SecretString,
    pub expires_at: i64,
}

/// Pending Workspace ownership transfer blocking account deletion (ADR-0052).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDeletionPendingTransfer {
    pub id: String,
    pub to_account_id: String,
    pub to_name: String,
    pub created_at: i64,
}

/// Multi-member Workspace owned by the Account that must be transferred or deleted before account deletion.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDeletionBlockingWorkspace {
    pub id: String,
    pub name: String,
    pub key: String,
    pub color: String,
    pub version: u64,
    pub member_count: u64,
    pub pending_transfer: Option<AccountDeletionPendingTransfer>,
}

/// Outcome of `POST /api/auth/delete-user` (SESSION_ONLY).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeleteUserOutcome {
    Deleted,
    OwnedWorkspacesRequireAction(Vec<AccountDeletionBlockingWorkspace>),
    StaleSession,
    AppleRevokeFailed,
}

/// Review status returned by `GET /api/auth/device?user_code=`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceReviewStatus {
    Pending,
    Approved,
    Denied,
}

/// Response from `GET /api/auth/device?user_code=` (SESSION_ONLY), claiming the code for review.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct DeviceReview {
    pub status: DeviceReviewStatus,
    #[serde(default)]
    pub client_id: Option<String>,
}

/// Decodes the base64url JSON authorization code `{ identifier, state }` returned via loopback callback.
pub fn decode_pkce_authorization_code(raw: &str) -> Option<PkceAuthorizationCode> {
    if !(16..=1024).contains(&raw.len())
        || !raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
    let parsed: PkceAuthorizationCode = serde_json::from_slice(&bytes).ok()?;
    if !(16..=128).contains(&parsed.identifier.expose_secret().len())
        || !parsed
            .identifier
            .expose_secret()
            .bytes()
            .all(|b| b.is_ascii_alphanumeric())
    {
        return None;
    }
    if !(8..=128).contains(&parsed.state.len())
        || !parsed
            .state
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    Some(parsed)
}

#[derive(Serialize)]
struct BrowserTokenRequest<'a> {
    token: &'a str,
    state: &'a str,
    code_verifier: &'a str,
}

#[derive(Deserialize)]
struct AccountTokenResponse {
    token: SecretString,
}

#[derive(Serialize)]
struct DeviceCodeRequest<'a> {
    client_id: &'a str,
}

#[derive(Serialize)]
struct DeviceTokenRequest<'a> {
    grant_type: &'a str,
    device_code: &'a str,
    client_id: &'a str,
}

#[derive(Deserialize)]
struct DeviceTokenSuccessBody {
    access_token: SecretString,
    token_type: String,
}

#[derive(Deserialize)]
struct DeviceTokenErrorBody {
    error: String,
}

#[derive(Serialize)]
struct AddDeviceLoginTokenRequest<'a> {
    token: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceDecisionRequest<'a> {
    user_code: &'a str,
}

#[derive(Deserialize)]
struct AuthErrorBody {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Deserialize)]
struct OwnedWorkspacesErrorBody {
    code: String,
    workspaces: Vec<AccountDeletionBlockingWorkspace>,
}

fn is_valid_add_device_login_token(token: &str) -> bool {
    token.len() == 43
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn parse_retry_after_ms(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    let raw = headers
        .get("retry-after")
        .or_else(|| headers.get("x-retry-after"))
        .and_then(|v| v.to_str().ok())?
        .trim();
    raw.parse::<u64>()
        .ok()
        .map(|secs| secs.saturating_mul(1000))
}

impl ServiceClient {
    /// Reads and validates `GET /.well-known/sigo`.
    pub async fn discover(&self) -> ServiceResult<ServiceMetadata> {
        let url = self.endpoint(SERVICE_METADATA_PATH)?;
        let response = self.http().get(url).send().await?;
        let status = response.status();
        if !status.is_success() {
            return Err(ServiceError::Status {
                status: status.as_u16(),
                code: None,
                message: Some("service discovery failed".to_owned()),
            });
        }
        let metadata: ServiceMetadata = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        if metadata.service != "sigo" {
            return Err(ServiceError::InvalidResponse(
                "not a Sigo service".to_owned(),
            ));
        }
        if metadata.version != SERVICE_METADATA_VERSION {
            return Err(ServiceError::InvalidResponse(format!(
                "unsupported service metadata version {}",
                metadata.version
            )));
        }
        let jwks_url = Url::parse(&metadata.jwks)
            .map_err(|err| ServiceError::InvalidResponse(format!("invalid jwks URL: {err}")))?;
        if jwks_url.origin().ascii_serialization() != self.origin().as_str() {
            return Err(ServiceError::InvalidResponse(
                "jwks origin does not match service origin".to_owned(),
            ));
        }
        let relay = ServiceOrigin::parse(&metadata.relay)
            .map_err(|err| ServiceError::InvalidResponse(format!("invalid relay origin: {err}")))?;
        if relay.as_str() != metadata.relay {
            return Err(ServiceError::InvalidResponse(
                "relay origin must be canonical".to_owned(),
            ));
        }
        Ok(metadata)
    }

    /// Reads the Service's JWKS document and extracts valid Ed25519 signing keys (up to 32 entries).
    ///
    /// Enforces that `jwks_url` shares the Service's own origin (never delegating verification
    /// to another origin).
    pub async fn fetch_jwks(&self, jwks_url: &str) -> ServiceResult<Vec<ServiceSigningKey>> {
        let parsed = Url::parse(jwks_url)
            .map_err(|err| ServiceError::InvalidResponse(format!("invalid jwks URL: {err}")))?;
        if parsed.origin().ascii_serialization() != self.origin().as_str() {
            return Err(ServiceError::InvalidResponse(
                "jwks origin does not match service origin".to_owned(),
            ));
        }
        let response = self.http().get(parsed).send().await?;
        let status = response.status();
        if !status.is_success() {
            return Err(ServiceError::Status {
                status: status.as_u16(),
                code: None,
                message: Some("jwks fetch failed".to_owned()),
            });
        }
        let doc: RawJwksDocument = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        if doc.keys.len() > 32 {
            return Err(ServiceError::InvalidResponse(
                "jwks exceeds maximum key count".to_owned(),
            ));
        }
        let mut keys = Vec::new();
        for raw in doc.keys {
            if let Ok(key) = serde_json::from_value::<ServiceSigningKey>(raw)
                && !key.kid.is_empty()
                && key.kty == "OKP"
                && key.crv == "Ed25519"
                && key.x.len() == 43
                && key
                    .x
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            {
                keys.push(key);
            }
        }
        Ok(keys)
    }

    /// Reads `GET /api/auth/get-session` with the provided Bearer token (session or PAT).
    ///
    /// Returns `Ok(None)` when the endpoint replies `200 null` (signed out / expired),
    /// `Err(ServiceError::Unauthorized)` on HTTP 401, and `Err(ServiceError::RateLimited)` on HTTP 429.
    pub async fn get_session(&self, bearer: &str) -> ServiceResult<Option<AccountSession>> {
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/get-session"))?;
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        let status = response.status();
        if status.as_u16() == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status.as_u16() == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !status.is_success() {
            return Err(ServiceError::Status {
                status: status.as_u16(),
                code: None,
                message: None,
            });
        }
        let text = response.text().await?;
        if text.trim().is_empty() || text.trim() == "null" {
            return Ok(None);
        }
        let session: Option<AccountSession> = serde_json::from_str(&text)
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        Ok(session)
    }

    /// Exchanges a browser PKCE authorization code (`POST /api/auth/electron/token`).
    pub async fn exchange_browser_code(
        &self,
        identifier: &str,
        state: &str,
        code_verifier: &str,
    ) -> ServiceResult<BrowserTokenExchange> {
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/electron/token"))?;
        let response = self
            .http()
            .post(url)
            .json(&BrowserTokenRequest {
                token: identifier,
                state,
                code_verifier,
            })
            .send()
            .await?;
        let status = response.status();
        if status.as_u16() == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status.as_u16() == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !status.is_success() {
            return Err(ServiceError::Status {
                status: status.as_u16(),
                code: None,
                message: None,
            });
        }
        let exchanged: BrowserTokenExchange = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        if exchanged.token.expose_secret().is_empty() {
            return Err(ServiceError::InvalidResponse(
                "empty session token in exchange response".to_owned(),
            ));
        }
        Ok(exchanged)
    }

    /// Signs out a Bearer session (`POST /api/auth/sign-out`).
    pub async fn sign_out(&self, bearer: &str) -> ServiceResult<()> {
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/sign-out"))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&serde_json::json!({}))
            .send()
            .await?;
        let status = response.status();
        if status.as_u16() == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if !status.is_success() {
            return Err(ServiceError::Status {
                status: status.as_u16(),
                code: None,
                message: None,
            });
        }
        Ok(())
    }

    /// Mints a short-lived (15 min) Account JWT (`GET /api/auth/token`) for Relay/WS admission.
    pub async fn mint_account_token(&self, bearer: &str) -> ServiceResult<SecretString> {
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/token"))?;
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        let status = response.status();
        if status.as_u16() == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status.as_u16() == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !status.is_success() {
            return Err(ServiceError::Status {
                status: status.as_u16(),
                code: None,
                message: None,
            });
        }
        let body: AccountTokenResponse = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        if !(1..=4096).contains(&body.token.expose_secret().len()) {
            return Err(ServiceError::InvalidResponse(
                "invalid account token length".to_owned(),
            ));
        }
        Ok(body.token)
    }

    /// Requests a short RFC 8628 device code (`POST /api/auth/device/code`).
    pub async fn request_device_code(&self) -> ServiceResult<DeviceCode> {
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/device/code"))?;
        let response = self
            .http()
            .post(url)
            .json(&DeviceCodeRequest {
                client_id: DEVICE_CLIENT_ID,
            })
            .send()
            .await?;
        let status = response.status();
        if status.as_u16() == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !status.is_success() {
            return Err(ServiceError::Status {
                status: status.as_u16(),
                code: None,
                message: Some("device code unavailable".to_owned()),
            });
        }
        let code: DeviceCode = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        if code.device_code.expose_secret().is_empty()
            || code.user_code.is_empty()
            || code.expires_in == 0
            || code.interval == 0
            || Url::parse(&code.verification_uri).is_err()
            || Url::parse(&code.verification_uri_complete).is_err()
        {
            return Err(ServiceError::InvalidResponse(
                "invalid device code payload".to_owned(),
            ));
        }
        Ok(code)
    }

    /// Polls `POST /api/auth/device/token` once per RFC 8628 §3.5.
    pub async fn poll_device_token(&self, device_code: &str) -> ServiceResult<DeviceTokenPoll> {
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/device/token"))?;
        let response = self
            .http()
            .post(url)
            .json(&DeviceTokenRequest {
                grant_type: DEVICE_GRANT_TYPE,
                device_code,
                client_id: DEVICE_CLIENT_ID,
            })
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 429 {
            return Ok(DeviceTokenPoll::RateLimited {
                retry_after_ms: parse_retry_after_ms(response.headers()),
            });
        }
        if (200..300).contains(&status) {
            let body: DeviceTokenSuccessBody = response
                .json()
                .await
                .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
            if body.access_token.expose_secret().is_empty() || body.token_type != "Bearer" {
                return Err(ServiceError::InvalidResponse(
                    "unexpected device token response".to_owned(),
                ));
            }
            return Ok(DeviceTokenPoll::Token(body.access_token));
        }
        let err_body = response.json::<DeviceTokenErrorBody>().await.ok();
        match err_body.as_ref().map(|b| b.error.as_str()) {
            Some("authorization_pending") => Ok(DeviceTokenPoll::AuthorizationPending),
            Some("slow_down") => Ok(DeviceTokenPoll::SlowDown),
            Some("access_denied") => Ok(DeviceTokenPoll::AccessDenied),
            Some("expired_token") => Ok(DeviceTokenPoll::ExpiredToken),
            other => Err(ServiceError::Status {
                status,
                code: other.map(ToOwned::to_owned),
                message: Some("device login failed".to_owned()),
            }),
        }
    }

    /// Issues a 5-minute one-time "Add phone" login token (`POST /api/auth/add-device-login/issue`, SESSION_ONLY).
    pub async fn issue_add_device_login(&self, bearer: &str) -> ServiceResult<AddDeviceLogin> {
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}{ADD_DEVICE_LOGIN_PATH}/issue"))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&serde_json::json!({}))
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if status == 403 {
            let err_body = response.json::<AuthErrorBody>().await.ok();
            return Err(ServiceError::Forbidden {
                code: err_body.and_then(|b| b.code),
            });
        }
        if !(200..300).contains(&status) {
            let err_body = response.json::<AuthErrorBody>().await.ok();
            return Err(ServiceError::Status {
                status,
                code: err_body.as_ref().and_then(|b| b.code.clone()),
                message: err_body.and_then(|b| b.message),
            });
        }
        let issued: AddDeviceLogin = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        if !is_valid_add_device_login_token(issued.token.expose_secret()) {
            return Err(ServiceError::InvalidResponse(
                "invalid add-device login token format".to_owned(),
            ));
        }
        Ok(issued)
    }

    /// Cancels an unused "Add phone" login token (`POST /api/auth/add-device-login/cancel`, SESSION_ONLY).
    pub async fn cancel_add_device_login(&self, bearer: &str, token: &str) -> ServiceResult<()> {
        if !is_valid_add_device_login_token(token) {
            return Err(ServiceError::Status {
                status: 400,
                code: Some("INVALID_REQUEST".to_owned()),
                message: Some("invalid add-device login token".to_owned()),
            });
        }
        let url = self.endpoint(&format!(
            "{ACCOUNT_AUTH_PATH}{ADD_DEVICE_LOGIN_PATH}/cancel"
        ))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&AddDeviceLoginTokenRequest { token })
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if status == 403 {
            let err_body = response.json::<AuthErrorBody>().await.ok();
            return Err(ServiceError::Forbidden {
                code: err_body.and_then(|b| b.code),
            });
        }
        if !(200..300).contains(&status) {
            let err_body = response.json::<AuthErrorBody>().await.ok();
            return Err(ServiceError::Status {
                status,
                code: err_body.as_ref().and_then(|b| b.code.clone()),
                message: err_body.and_then(|b| b.message),
            });
        }
        Ok(())
    }

    /// Reviews and claims an RFC 8628 device authorization user code (`GET /api/auth/device?user_code=`, SESSION_ONLY).
    pub async fn review_device_code(
        &self,
        bearer: &str,
        user_code: &str,
    ) -> ServiceResult<Option<DeviceReview>> {
        let normalized: String = user_code
            .chars()
            .filter(|ch| !ch.is_whitespace() && *ch != '-')
            .map(|ch| ch.to_ascii_uppercase())
            .collect();
        if normalized.len() != 8 || !normalized.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err(ServiceError::Status {
                status: 400,
                code: Some("INVALID_REQUEST".to_owned()),
                message: Some("invalid device user code".to_owned()),
            });
        }
        let mut url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/device"))?;
        url.query_pairs_mut().append_pair("user_code", &normalized);
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        let status = response.status().as_u16();
        if status == 400 {
            return Ok(None);
        }
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if status == 403 {
            let err_body = response.json::<AuthErrorBody>().await.ok();
            return Err(ServiceError::Forbidden {
                code: err_body.and_then(|b| b.code),
            });
        }
        if !(200..300).contains(&status) {
            let err_body = response.json::<AuthErrorBody>().await.ok();
            return Err(ServiceError::Status {
                status,
                code: err_body.as_ref().and_then(|b| b.code.clone()),
                message: err_body.and_then(|b| b.message),
            });
        }
        let review: DeviceReview = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        Ok(Some(review))
    }

    /// Approves an RFC 8628 device authorization user code (`POST /api/auth/device/approve`, SESSION_ONLY).
    pub async fn approve_device_code(&self, bearer: &str, user_code: &str) -> ServiceResult<()> {
        self.decide_device_code(bearer, user_code, "approve").await
    }

    /// Denies an RFC 8628 device authorization user code (`POST /api/auth/device/deny`, SESSION_ONLY).
    pub async fn deny_device_code(&self, bearer: &str, user_code: &str) -> ServiceResult<()> {
        self.decide_device_code(bearer, user_code, "deny").await
    }

    async fn decide_device_code(
        &self,
        bearer: &str,
        user_code: &str,
        decision: &str,
    ) -> ServiceResult<()> {
        let normalized: String = user_code
            .chars()
            .filter(|ch| !ch.is_whitespace() && *ch != '-')
            .map(|ch| ch.to_ascii_uppercase())
            .collect();
        if normalized.len() != 8 || !normalized.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err(ServiceError::Status {
                status: 400,
                code: Some("INVALID_REQUEST".to_owned()),
                message: Some("invalid device user code".to_owned()),
            });
        }
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/device/{decision}"))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&DeviceDecisionRequest {
                user_code: &normalized,
            })
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if status == 403 {
            let err_body = response.json::<AuthErrorBody>().await.ok();
            return Err(ServiceError::Forbidden {
                code: err_body.and_then(|b| b.code),
            });
        }
        if !(200..300).contains(&status) {
            let err_body = response.json::<AuthErrorBody>().await.ok();
            return Err(ServiceError::Status {
                status,
                code: err_body.as_ref().and_then(|b| b.code.clone()),
                message: err_body.and_then(|b| b.message),
            });
        }
        Ok(())
    }

    /// Permanently deletes the signed-in account (`POST /api/auth/delete-user`, SESSION_ONLY).
    pub async fn delete_user(&self, bearer: &str) -> ServiceResult<DeleteUserOutcome> {
        let url = self.endpoint(&format!("{ACCOUNT_AUTH_PATH}/delete-user"))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&serde_json::json!({}))
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if (200..300).contains(&status) {
            return Ok(DeleteUserOutcome::Deleted);
        }
        let body = response.bytes().await?;
        if status == 403 {
            let err_body = serde_json::from_slice::<AuthErrorBody>(&body).ok();
            return Err(ServiceError::Forbidden {
                code: err_body.and_then(|b| b.code),
            });
        }
        if status == 409
            && let Ok(blocked) = serde_json::from_slice::<OwnedWorkspacesErrorBody>(&body)
            && blocked.code == OWNED_WORKSPACES_REQUIRE_ACTION_CODE
            && !blocked.workspaces.is_empty()
        {
            return Ok(DeleteUserOutcome::OwnedWorkspacesRequireAction(
                blocked.workspaces,
            ));
        }
        let err_body = serde_json::from_slice::<AuthErrorBody>(&body).ok();
        if status == 400
            && err_body.as_ref().and_then(|b| b.code.as_deref()) == Some(STALE_SESSION_CODE)
        {
            return Ok(DeleteUserOutcome::StaleSession);
        }
        if status == 503
            && err_body.as_ref().and_then(|b| b.code.as_deref()) == Some(APPLE_REVOKE_FAILED_CODE)
        {
            return Ok(DeleteUserOutcome::AppleRevokeFailed);
        }
        Err(ServiceError::Status {
            status,
            code: err_body.as_ref().and_then(|b| b.code.clone()),
            message: err_body.and_then(|b| b.message),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_eight_char_user_code_with_dash() {
        assert_eq!(format_user_code("ABCD1234"), "ABCD-1234");
        assert_eq!(format_user_code("SHORT"), "SHORT");
    }

    #[test]
    fn decodes_valid_pkce_code_and_rejects_malformed() {
        let encoded = URL_SAFE_NO_PAD.encode(
            r#"{"identifier":"AbCdEf0123456789xyz","state":"cli-4321-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"}"#,
        );
        let decoded = decode_pkce_authorization_code(&encoded).unwrap();
        assert_eq!(decoded.identifier.expose_secret(), "AbCdEf0123456789xyz");
        assert!(decoded.state.starts_with("cli-4321-"));

        assert!(decode_pkce_authorization_code("short").is_none());
        assert!(decode_pkce_authorization_code("not+base64/url==").is_none());
    }

    async fn serve_once(
        status: &str,
        body: &str,
    ) -> (ServiceOrigin, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let status = status.to_owned();
        let body = body.to_owned();
        let task = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).into_owned();
            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(resp.as_bytes()).await.unwrap();
            req
        });
        let origin = ServiceOrigin::parse(&format!("http://{addr}")).unwrap();
        (origin, task)
    }

    #[tokio::test]
    async fn add_device_login_issue_and_cancel_roundtrip() {
        let token = "a".repeat(43);
        let resp = serde_json::json!({
            "token": token,
            "expiresAt": 1_800_000_000_000_i64,
        })
        .to_string();
        let (origin, server) = serve_once("200 OK", &resp).await;
        let client = ServiceClient::new(origin).unwrap();
        let issued = client.issue_add_device_login("sess-1").await.unwrap();
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /api/auth/add-device-login/issue HTTP/1.1"));
        assert!(req.contains("authorization: Bearer sess-1"));
        assert_eq!(issued.token.expose_secret(), "a".repeat(43));
        assert_eq!(issued.expires_at, 1_800_000_000_000_i64);

        let (origin, server) = serve_once("200 OK", r#"{"cancelled":true}"#).await;
        let client = ServiceClient::new(origin).unwrap();
        client
            .cancel_add_device_login("sess-1", issued.token.expose_secret())
            .await
            .unwrap();
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /api/auth/add-device-login/cancel HTTP/1.1"));
        assert!(req.contains(&format!(r#""token":"{}""#, "a".repeat(43))));
    }

    #[tokio::test]
    async fn approve_and_deny_device_code_normalize_user_code() {
        let (origin, server) = serve_once("200 OK", r#"{"ok":true}"#).await;
        let client = ServiceClient::new(origin).unwrap();
        client
            .approve_device_code("sess-1", "ab12-cd34")
            .await
            .unwrap();
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /api/auth/device/approve HTTP/1.1"));
        assert!(req.contains(r#""userCode":"AB12CD34""#));

        let (origin, server) = serve_once("200 OK", r#"{"ok":true}"#).await;
        let client = ServiceClient::new(origin).unwrap();
        client
            .deny_device_code("sess-1", "ef56 gh78")
            .await
            .unwrap();
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /api/auth/device/deny HTTP/1.1"));
        assert!(req.contains(r#""userCode":"EF56GH78""#));
    }

    #[tokio::test]
    async fn delete_user_handles_deleted_stale_session_apple_revoke_and_blocking_workspaces() {
        let (origin, server) = serve_once("200 OK", r#"{"success":true}"#).await;
        let client = ServiceClient::new(origin).unwrap();
        assert_eq!(
            client.delete_user("sess-1").await.unwrap(),
            DeleteUserOutcome::Deleted
        );
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /api/auth/delete-user HTTP/1.1"));

        let (origin, _server) =
            serve_once("400 Bad Request", r#"{"code":"SESSION_EXPIRED"}"#).await;
        let client = ServiceClient::new(origin).unwrap();
        assert_eq!(
            client.delete_user("sess-1").await.unwrap(),
            DeleteUserOutcome::StaleSession
        );

        let (origin, _server) = serve_once(
            "503 Service Unavailable",
            r#"{"code":"APPLE_REVOKE_FAILED"}"#,
        )
        .await;
        let client = ServiceClient::new(origin).unwrap();
        assert_eq!(
            client.delete_user("sess-1").await.unwrap(),
            DeleteUserOutcome::AppleRevokeFailed
        );

        let blocking_body = serde_json::json!({
            "code": OWNED_WORKSPACES_REQUIRE_ACTION_CODE,
            "workspaces": [{
                "id": "ws-1",
                "name": "Core Team",
                "key": "CORE",
                "color": "#3a915d",
                "version": 3,
                "memberCount": 2,
                "pendingTransfer": null,
            }]
        })
        .to_string();
        let (origin, _server) = serve_once("409 Conflict", &blocking_body).await;
        let client = ServiceClient::new(origin).unwrap();
        match client.delete_user("sess-1").await.unwrap() {
            DeleteUserOutcome::OwnedWorkspacesRequireAction(ws) => {
                assert_eq!(ws.len(), 1);
                assert_eq!(ws[0].id, "ws-1");
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
    }
}
