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
pub const DEVICE_CLIENT_ID: &str = "sigo-cli";
pub const DEVICE_GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";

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
}
