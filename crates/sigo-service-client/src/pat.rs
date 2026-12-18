//! Personal access token (ADR-0050) format validation and expiry warnings.
//!
//! Format: `sigo_pat_` + 30 base62 random chars + 6 base62 IEEE CRC32 checksum chars (45 chars).

use serde::{Deserialize, Serialize};
use sigo_types::secret::SecretString;

use crate::ServiceClient;
use crate::account::ACCOUNT_AUTH_PATH;
use crate::error::{ServiceError, ServiceResult};

pub const PERSONAL_ACCESS_TOKEN_PATH: &str = "/personal-access-token";
pub const PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS: &[u32] = &[7, 30, 90, 365];
pub const PERSONAL_ACCESS_TOKEN_LIMIT: usize = 50;
pub const PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE: &str = "PERSONAL_ACCESS_TOKEN_LIMIT_REACHED";

pub const PERSONAL_ACCESS_TOKEN_PREFIX: &str = "sigo_pat_";
const RANDOM_LENGTH: usize = 30;
const CHECKSUM_LENGTH: usize = 6;
const DISPLAY_RANDOM_LENGTH: usize = 4;
pub const PERSONAL_ACCESS_TOKEN_LENGTH: usize =
    PERSONAL_ACCESS_TOKEN_PREFIX.len() + RANDOM_LENGTH + CHECKSUM_LENGTH;

pub const PERSONAL_ACCESS_TOKEN_EXPIRY_WARNING_DAYS: i64 = 7;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

const BASE62: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPersonalAccessToken {
    pub display_prefix: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PersonalAccessTokenError {
    Malformed,
    Checksum,
}

fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xedb8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    crc ^ 0xffff_ffff
}

fn encode_checksum(random: &str) -> String {
    let mut value = crc32_ieee(random.as_bytes());
    let mut out = [0u8; CHECKSUM_LENGTH];
    for idx in (0..CHECKSUM_LENGTH).rev() {
        out[idx] = BASE62[(value % 62) as usize];
        value /= 62;
    }
    out.iter().copied().map(char::from).collect()
}

/// Validates shape and CRC32 checksum locally without contacting the Service.
pub fn parse_personal_access_token(
    raw: &str,
) -> Result<ParsedPersonalAccessToken, PersonalAccessTokenError> {
    if raw.len() != PERSONAL_ACCESS_TOKEN_LENGTH {
        return Err(PersonalAccessTokenError::Malformed);
    }
    let Some(body) = raw.strip_prefix(PERSONAL_ACCESS_TOKEN_PREFIX) else {
        return Err(PersonalAccessTokenError::Malformed);
    };
    if !body.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(PersonalAccessTokenError::Malformed);
    }
    let (random, expected_checksum) = body.split_at(RANDOM_LENGTH);
    if encode_checksum(random) != expected_checksum {
        return Err(PersonalAccessTokenError::Checksum);
    }
    Ok(ParsedPersonalAccessToken {
        display_prefix: format!(
            "{PERSONAL_ACCESS_TOKEN_PREFIX}{}",
            &random[..DISPLAY_RANDOM_LENGTH]
        ),
    })
}

pub fn is_personal_access_token_bearer(value: &str) -> bool {
    value.starts_with(PERSONAL_ACCESS_TOKEN_PREFIX)
}

/// Whole days remaining (rounded up, at least 1) when a token expires within 7 days.
pub fn personal_access_token_expiry_warning(
    expires_at_ms: Option<i64>,
    now_ms: i64,
) -> Option<i64> {
    let expires_at = expires_at_ms?;
    let remaining = expires_at - now_ms;
    if remaining > PERSONAL_ACCESS_TOKEN_EXPIRY_WARNING_DAYS * DAY_MS {
        return None;
    }
    let days = if remaining <= 0 {
        1
    } else {
        (remaining + DAY_MS - 1) / DAY_MS
    };
    Some(days.max(1))
}

/// Generates a syntactically valid personal access token with a valid CRC32 checksum.
pub fn generate_personal_access_token() -> ServiceResult<SecretString> {
    use aws_lc_rs::rand::{SecureRandom, SystemRandom};

    let rng = SystemRandom::new();
    let mut random = String::with_capacity(RANDOM_LENGTH);
    let mut buf = [0u8; 32];
    while random.len() < RANDOM_LENGTH {
        rng.fill(&mut buf)
            .map_err(|_| ServiceError::Crypto("system random source failed".to_owned()))?;
        for byte in buf {
            if byte >= 248 {
                continue;
            }
            random.push(BASE62[(byte % 62) as usize] as char);
            if random.len() == RANDOM_LENGTH {
                break;
            }
        }
    }
    Ok(SecretString::new(format!(
        "{PERSONAL_ACCESS_TOKEN_PREFIX}{random}{}",
        encode_checksum(&random)
    )))
}

/// Request payload for `POST /api/auth/personal-access-token/create` (SESSION_ONLY).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePersonalAccessTokenRequest {
    pub name: String,
    pub expires_in_days: Option<u32>,
}

/// Response from `POST /api/auth/personal-access-token/create`.
///
/// The full `token` secret is returned only at creation time and redacted in `Debug`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedPersonalAccessToken {
    pub id: String,
    pub name: String,
    pub display_prefix: String,
    pub expires_at: Option<i64>,
    pub created_at: i64,
    pub token: SecretString,
}

#[derive(Deserialize)]
struct PatErrorBody {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

impl ServiceClient {
    /// Creates a personal access token (`POST /api/auth/personal-access-token/create`, SESSION_ONLY).
    pub async fn create_personal_access_token(
        &self,
        bearer: &str,
        request: &CreatePersonalAccessTokenRequest,
    ) -> ServiceResult<CreatedPersonalAccessToken> {
        let name = request.name.trim();
        if name.is_empty() || name.len() > 64 {
            return Err(ServiceError::Status {
                status: 400,
                code: Some("INVALID_REQUEST".to_owned()),
                message: Some("personal access token name must be 1..=64 characters".to_owned()),
            });
        }
        if let Some(days) = request.expires_in_days
            && !PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS.contains(&days)
        {
            return Err(ServiceError::Status {
                status: 400,
                code: Some("INVALID_REQUEST".to_owned()),
                message: Some(format!("unsupported expiration duration: {days} days")),
            });
        }

        let url = self.endpoint(&format!(
            "{ACCOUNT_AUTH_PATH}{PERSONAL_ACCESS_TOKEN_PATH}/create"
        ))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&CreatePersonalAccessTokenRequest {
                name: name.to_owned(),
                expires_in_days: request.expires_in_days,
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
            let err_body = response.json::<PatErrorBody>().await.ok();
            return Err(ServiceError::Forbidden {
                code: err_body.and_then(|b| b.code),
            });
        }
        if !(200..300).contains(&status) {
            let err_body = response.json::<PatErrorBody>().await.ok();
            return Err(ServiceError::Status {
                status,
                code: err_body.as_ref().and_then(|b| b.code.clone()),
                message: err_body.and_then(|b| b.message),
            });
        }
        let created: CreatedPersonalAccessToken = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        if created.id.is_empty()
            || parse_personal_access_token(created.token.expose_secret()).is_err()
        {
            return Err(ServiceError::InvalidResponse(
                "invalid created personal access token payload".to_owned(),
            ));
        }
        Ok(created)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_generated_and_known_checksum_tokens() {
        let random = "000000000000000000000000000000";
        let token = format!(
            "{PERSONAL_ACCESS_TOKEN_PREFIX}{random}{}",
            encode_checksum(random)
        );
        assert_eq!(token.len(), 45);
        let parsed = parse_personal_access_token(&token).unwrap();
        assert_eq!(parsed.display_prefix, "sigo_pat_0000");

        let generated = generate_personal_access_token().unwrap();
        assert!(parse_personal_access_token(generated.expose_secret()).is_ok());

        // Flip one character in the random part -> checksum error.
        let mut bytes = generated.expose_secret().as_bytes().to_vec();
        bytes[12] = if bytes[12] == b'a' { b'b' } else { b'a' };
        let mistyped = String::from_utf8(bytes).unwrap();
        assert_eq!(
            parse_personal_access_token(&mistyped),
            Err(PersonalAccessTokenError::Checksum)
        );
    }

    #[test]
    fn rejects_malformed_tokens() {
        for bad in [
            "",
            "sigo_pat_123",
            "other_prefix_012345678901234567890123456789012345",
            "sigo_pat_01234567890123456789012345678901234!",
        ] {
            assert_eq!(
                parse_personal_access_token(bad),
                Err(PersonalAccessTokenError::Malformed)
            );
        }
    }

    #[test]
    fn computes_expiry_warning_window() {
        let now = 1_700_000_000_000_i64;
        assert_eq!(personal_access_token_expiry_warning(None, now), None);
        assert_eq!(
            personal_access_token_expiry_warning(Some(now + 8 * DAY_MS), now),
            None
        );
        assert_eq!(
            personal_access_token_expiry_warning(Some(now + 7 * DAY_MS), now),
            Some(7)
        );
        assert_eq!(
            personal_access_token_expiry_warning(Some(now + 1000), now),
            Some(1)
        );
        assert_eq!(
            personal_access_token_expiry_warning(Some(now - 1000), now),
            Some(1)
        );
    }

    async fn serve_once(
        status: &str,
        body: &str,
    ) -> (crate::ServiceOrigin, tokio::task::JoinHandle<String>) {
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
        let origin = crate::ServiceOrigin::parse(&format!("http://{addr}")).unwrap();
        (origin, task)
    }

    #[tokio::test]
    async fn create_personal_access_token_posts_payload_and_validates_response() {
        let valid_pat = generate_personal_access_token().unwrap();
        let parsed = parse_personal_access_token(valid_pat.expose_secret()).unwrap();
        let resp_body = serde_json::json!({
            "id": "pat-1",
            "name": "CI deploy",
            "displayPrefix": parsed.display_prefix,
            "expiresAt": 1_800_000_000_000_i64,
            "createdAt": 1_700_000_000_000_i64,
            "token": valid_pat.expose_secret(),
        })
        .to_string();

        let (origin, server) = serve_once("200 OK", &resp_body).await;
        let client = ServiceClient::new(origin).unwrap();
        let created = client
            .create_personal_access_token(
                "session-bearer-1",
                &CreatePersonalAccessTokenRequest {
                    name: "  CI deploy  ".to_owned(),
                    expires_in_days: Some(90),
                },
            )
            .await
            .unwrap();
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /api/auth/personal-access-token/create HTTP/1.1"));
        assert!(req.contains("authorization: Bearer session-bearer-1"));
        assert!(req.contains(r#""name":"CI deploy""#));
        assert!(req.contains(r#""expiresInDays":90"#));
        assert_eq!(created.id, "pat-1");
        assert_eq!(created.token.expose_secret(), valid_pat.expose_secret());
    }

    #[tokio::test]
    async fn create_personal_access_token_maps_limit_and_forbidden_errors() {
        let (origin, _server) = serve_once(
            "409 Conflict",
            r#"{"code":"PERSONAL_ACCESS_TOKEN_LIMIT_REACHED","message":"limit reached"}"#,
        )
        .await;
        let client = ServiceClient::new(origin).unwrap();
        let err = client
            .create_personal_access_token(
                "session-bearer-1",
                &CreatePersonalAccessTokenRequest {
                    name: "overflow".to_owned(),
                    expires_in_days: None,
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            ServiceError::Status {
                status: 409,
                code: Some(ref c),
                ..
            } if c == PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE
        ));

        let (origin, _server) = serve_once(
            "403 Forbidden",
            r#"{"code":"ACCOUNT_JWT_FORBIDDEN","message":"Account JWTs cannot call this endpoint."}"#,
        )
        .await;
        let client = ServiceClient::new(origin).unwrap();
        let err = client
            .create_personal_access_token(
                "jwt-token",
                &CreatePersonalAccessTokenRequest {
                    name: "denied".to_owned(),
                    expires_in_days: Some(30),
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            ServiceError::Forbidden { code: Some(ref c) } if c == "ACCOUNT_JWT_FORBIDDEN"
        ));
    }
}
