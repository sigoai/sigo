//! Short-lived (15-minute) Account JWT validation, caching, and proactive refresh helpers.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use sigo_types::id::{AccountId, ServiceSigningKeyId};
use sigo_types::secret::SecretString;

use crate::error::AccountError;

/// Refresh lead window before JWT expiry (2 minutes before the 15-minute expiration).
pub const ACCOUNT_JWT_REFRESH_LEAD_MS: i64 = 120_000;

/// Maximum accepted Account JWT lifetime from `now` (20 minutes, allowing minor clock skew on 15m tokens).
pub const MAX_ACCOUNT_JWT_LIFETIME_MS: i64 = 20 * 60 * 1000;

/// Validated short-lived Account JWT held in memory only for Web surfaces and Relay admission.
#[derive(Debug, Clone)]
pub struct AccountJwt {
    pub token: SecretString,
    pub account_id: AccountId,
    pub service_origin: String,
    pub issued_at_ms: Option<i64>,
    pub expires_at_ms: i64,
}

impl AccountJwt {
    /// Returns true if the token has expired or entered the proactive refresh window.
    pub fn needs_refresh(&self, now_ms: i64) -> bool {
        now_ms.saturating_add(ACCOUNT_JWT_REFRESH_LEAD_MS) >= self.expires_at_ms
    }

    /// Returns true if the token is already expired at `now_ms`.
    pub fn is_expired(&self, now_ms: i64) -> bool {
        now_ms >= self.expires_at_ms
    }
}

#[derive(Deserialize)]
struct JwtHeader {
    #[serde(default)]
    kid: Option<ServiceSigningKeyId>,
    #[serde(default)]
    typ: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum JwtAudience {
    Single(String),
    List(Vec<String>),
}

impl JwtAudience {
    fn matches(&self, expected: &str) -> bool {
        match self {
            Self::Single(aud) => aud == expected,
            Self::List(list) => list.iter().any(|aud| aud == expected),
        }
    }
}

#[derive(Deserialize)]
struct JwtPayload {
    sub: AccountId,
    iss: String,
    aud: JwtAudience,
    exp: i64,
    #[serde(default)]
    iat: Option<i64>,
}

/// Parses and validates an Account JWT minted by the Service against expected `iss`, `aud`, `sub`, and `exp`.
pub fn parse_and_validate_account_jwt(
    token: SecretString,
    expected_service_origin: &str,
    expected_account_id: &AccountId,
    now_ms: i64,
) -> Result<AccountJwt, AccountError> {
    let raw = token.expose_secret();
    let mut parts = raw.split('.');
    let (Some(header_b64), Some(payload_b64), Some(sig_b64), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(AccountError::InvalidJwt(
            "expected three compact JWS segments".into(),
        ));
    };
    if header_b64.is_empty() || payload_b64.is_empty() || sig_b64.is_empty() {
        return Err(AccountError::InvalidJwt("empty JWS segment".into()));
    }

    let header_bytes = URL_SAFE_NO_PAD
        .decode(header_b64)
        .map_err(|_| AccountError::InvalidJwt("invalid base64url JWS header".into()))?;
    let header: JwtHeader = serde_json::from_slice(&header_bytes)
        .map_err(|_| AccountError::InvalidJwt("invalid JSON in JWS header".into()))?;
    if header.kid.is_none() {
        return Err(AccountError::InvalidJwt("missing JWS kid header".into()));
    }
    if let Some(typ) = header.typ.as_deref()
        && !typ.eq_ignore_ascii_case("jwt")
    {
        return Err(AccountError::InvalidJwt(format!(
            "unexpected JWS typ header: {typ}"
        )));
    }

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_b64)
        .map_err(|_| AccountError::InvalidJwt("invalid base64url JWT payload".into()))?;
    let payload: JwtPayload = serde_json::from_slice(&payload_bytes)
        .map_err(|_| AccountError::InvalidJwt("invalid JSON in JWT payload".into()))?;

    if payload.iss != expected_service_origin {
        return Err(AccountError::InvalidJwt(format!(
            "JWT issuer mismatch: expected {expected_service_origin}, got {}",
            payload.iss
        )));
    }
    if !payload.aud.matches(expected_service_origin) {
        return Err(AccountError::InvalidJwt(format!(
            "JWT audience mismatch: expected {expected_service_origin}"
        )));
    }
    if &payload.sub != expected_account_id {
        return Err(AccountError::InvalidJwt(
            "JWT subject does not match signed-in account".into(),
        ));
    }

    let expires_at_ms = payload
        .exp
        .checked_mul(1000)
        .ok_or_else(|| AccountError::InvalidJwt("JWT exp overflow".into()))?;
    if expires_at_ms <= now_ms {
        return Err(AccountError::InvalidJwt("JWT is already expired".into()));
    }
    if expires_at_ms.saturating_sub(now_ms) > MAX_ACCOUNT_JWT_LIFETIME_MS {
        return Err(AccountError::InvalidJwt(
            "JWT lifetime exceeds 15-minute policy ceiling".into(),
        ));
    }

    let issued_at_ms = payload.iat.and_then(|iat| iat.checked_mul(1000));

    Ok(AccountJwt {
        token,
        account_id: payload.sub,
        service_origin: payload.iss,
        issued_at_ms,
        expires_at_ms,
    })
}
