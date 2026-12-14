//! Account discovery, session lookup, browser PKCE exchange, sign-out, and account JWT minting.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::ServiceClient;
use crate::error::{ServiceError, ServiceResult};
use crate::origin::ServiceOrigin;

pub const SERVICE_METADATA_PATH: &str = "/.well-known/sigo";
pub const SERVICE_METADATA_VERSION: u32 = 2;
pub const ACCOUNT_AUTH_PATH: &str = "/api/auth";
pub const CLI_SIGN_IN_PATH: &str = "/v1/cli/sign-in";
pub const CLI_CALLBACK_PATH: &str = "/auth/callback";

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

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct BrowserTokenExchange {
    pub token: String,
    pub user: AccountUser,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct PkceAuthorizationCode {
    pub identifier: String,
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
    if !(16..=128).contains(&parsed.identifier.len())
        || !parsed.identifier.bytes().all(|b| b.is_ascii_alphanumeric())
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
    token: String,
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
        if exchanged.token.is_empty() {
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
    pub async fn mint_account_token(&self, bearer: &str) -> ServiceResult<String> {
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
        if body.token.is_empty() || body.token.len() > 4096 {
            return Err(ServiceError::InvalidResponse(
                "invalid account token length".to_owned(),
            ));
        }
        Ok(body.token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_valid_pkce_code_and_rejects_malformed() {
        let encoded = URL_SAFE_NO_PAD.encode(
            r#"{"identifier":"AbCdEf0123456789xyz","state":"cli-4321-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"}"#,
        );
        let decoded = decode_pkce_authorization_code(&encoded).unwrap();
        assert_eq!(decoded.identifier, "AbCdEf0123456789xyz");
        assert!(decoded.state.starts_with("cli-4321-"));

        assert!(decode_pkce_authorization_code("short").is_none());
        assert!(decode_pkce_authorization_code("not+base64/url==").is_none());
    }
}
