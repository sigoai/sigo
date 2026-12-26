//! BootstrapGrant JWT verification, SAS verification code & commitment math,
//! Service JWKS discovery cache, and wire-input validation (ADR-0002, ADR-0066, ADR-0072).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sigo_channel::limits::POINT_SIZE;
use sigo_service_client::account::ServiceSigningKey;
use sigo_service_client::signing::{DeviceKeyJwk, verify_ed25519_b64u};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::id::{AccountId, EnvironmentId};
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;

pub(crate) const BOOTSTRAP_GRANT_TYPE: &str = "sigo-grant+jwt";
pub(crate) const BOOTSTRAP_GRANT_LIFETIME_SECS: i64 = 60;
pub(crate) const CLOCK_SKEW_SECS: i64 = 30;
pub const APPROVAL_LIFETIME_MS: i64 = 10 * 60 * 1000;
pub const ADD_DEVICE_TICKET_LIFETIME_MS: i64 = 5 * 60 * 1000;
pub(crate) const MAX_GRANT_LEN: usize = 4096;

const CODE_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const DISCOVERY_REFRESH_INTERVAL: Duration = Duration::from_secs(30);
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(10);

/// Validated device label attached to a grant or code redemption.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedDeviceLabel {
    pub name: String,
    pub kind: String,
}

/// Expected claim values for verifying a BootstrapGrant JWT.
#[derive(Debug, Clone)]
pub(crate) struct GrantExpectation<'a> {
    pub issuer: &'a str,
    pub account_id: &'a AccountId,
    pub environment_id: &'a EnvironmentId,
    pub now_secs: i64,
}

/// Verified BootstrapGrant claims ready for atomic `used_grants` redemption.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AcceptedGrant {
    pub jti: String,
    pub expires_at: UnixMs,
    pub generation: Option<String>,
}

/// Converts a 65-byte uncompressed P-256 SEC1 point (`0x04 || X || Y`) into a JWK.
pub(crate) fn device_jwk_from_point(point: &[u8; POINT_SIZE]) -> DeviceKeyJwk {
    DeviceKeyJwk {
        kty: "EC".to_owned(),
        crv: "P-256".to_owned(),
        x: URL_SAFE_NO_PAD.encode(&point[1..33]),
        y: URL_SAFE_NO_PAD.encode(&point[33..65]),
    }
}

/// Validates a base64url token (`16..=128` chars, matching `@sigo/access/contract` `token`).
pub fn is_valid_token(value: &str) -> bool {
    (16..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Validates a device kind (`"phone"`, `"tablet"`, `"computer"`, `"browser"`).
pub(crate) fn is_valid_device_kind(value: &str) -> bool {
    matches!(value, "phone" | "tablet" | "computer" | "browser")
}

fn is_disallowed_label_char(ch: char) -> bool {
    ch.is_control()
        || matches!(
            ch,
            '\u{00AD}'
                | '\u{061C}'
                | '\u{180E}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{FEFF}'
                | '\u{FFF9}'..='\u{FFFB}'
        )
}

/// Validates a device label (`name` trimmed `1..=64` UTF-16 code units, no control/format chars, valid `kind`).
pub fn validate_device_label(name: &str, kind: &str) -> Option<ValidatedDeviceLabel> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.encode_utf16().count() > 64
        || trimmed.chars().any(is_disallowed_label_char)
        || !is_valid_device_kind(kind)
    {
        return None;
    }
    Some(ValidatedDeviceLabel {
        name: trimmed.to_owned(),
        kind: kind.to_owned(),
    })
}

/// Checks whether `(device_key, nonce)` opens the SHA-256 base64url commitment sent in Flight 1.
pub(crate) fn opens_commitment(commitment: &str, device_key: &DeviceKeyJwk, nonce: &str) -> bool {
    let message = format!(
        "Sigo verification commitment v1\n{}\n{}\n{}",
        device_key.x, device_key.y, nonce
    );
    let digest = Sha256::digest(message.as_bytes());
    let expected = URL_SAFE_NO_PAD.encode(digest);
    constant_time_eq(expected.as_bytes(), commitment.as_bytes())
}

/// Computes the 8-character `XXXX-XXXX` SAS verification code matching `verification.ts`.
pub fn verification_code(
    environment_key_b64u: &str,
    device_key: &DeviceKeyJwk,
    challenge: &str,
    nonce: &str,
) -> String {
    let message = format!(
        "Sigo verification code v1\n{environment_key_b64u}\n{}\n{}\n{challenge}\n{nonce}",
        device_key.x, device_key.y
    );
    let digest = Sha256::digest(message.as_bytes());
    let mut prefix = [0u8; 5];
    for (slot, &byte) in prefix.iter_mut().zip(digest.iter()) {
        *slot = byte;
    }
    format_verification_code(prefix)
}

/// The verification code of an Add phone request. The scanned Add-device code takes the place of
/// the challenge, so the phone derives the same code from its own key.
pub(crate) fn add_device_verification_code(
    environment_key_b64u: &str,
    device_key: &DeviceKeyJwk,
    add_device_code: &str,
) -> String {
    verification_code(
        environment_key_b64u,
        device_key,
        add_device_code,
        "add-device",
    )
}

fn format_verification_code(prefix: [u8; 5]) -> String {
    let mut bits: u64 = 0;
    for byte in prefix {
        bits = (bits << 8) | u64::from(byte);
    }
    let mut code = String::with_capacity(9);
    for idx in 0..8 {
        if idx == 4 {
            code.push('-');
        }
        let shift = 35 - (idx * 5);
        // The 5-bit mask keeps the index inside the 32-symbol alphabet, so the fallback never shows.
        let symbol = CODE_ALPHABET
            .get(((bits >> shift) & 0x1f) as usize)
            .copied()
            .unwrap_or(b'?');
        code.push(char::from(symbol));
    }
    code
}

#[derive(Deserialize)]
struct GrantHeader {
    alg: String,
    typ: String,
    kid: String,
}

#[derive(Deserialize)]
struct GrantCnf {
    jkt: String,
}

#[derive(Deserialize)]
struct GrantClaims {
    iss: String,
    sub: String,
    aud: String,
    jti: String,
    iat: i64,
    exp: i64,
    cnf: GrantCnf,
    #[serde(default)]
    link_generation: Option<String>,
}

/// Extracts `kid` from a BootstrapGrant JWT header, returning `None` if malformed or wrong `alg`/`typ`.
pub(crate) fn parse_grant_kid(grant: &str) -> Option<String> {
    if grant.is_empty() || grant.len() > MAX_GRANT_LEN {
        return None;
    }
    let header_b64 = grant.split('.').next()?;
    let header_bytes = URL_SAFE_NO_PAD.decode(header_b64).ok()?;
    let header: GrantHeader = serde_json::from_slice(&header_bytes).ok()?;
    if header.alg != "EdDSA"
        || header.typ != BOOTSTRAP_GRANT_TYPE
        || header.kid.is_empty()
        || header.kid.len() > 256
    {
        return None;
    }
    Some(header.kid)
}

/// Verifies a BootstrapGrant JWT's Ed25519 signature and all claims (fail closed).
pub(crate) fn verify_bootstrap_grant(
    grant: &str,
    key: &ServiceSigningKey,
    device: &DeviceKeyJwk,
    expected: &GrantExpectation<'_>,
) -> Option<AcceptedGrant> {
    if grant.is_empty() || grant.len() > MAX_GRANT_LEN {
        return None;
    }
    let mut parts = grant.split('.');
    let header_b64 = parts.next()?;
    let payload_b64 = parts.next()?;
    let sig_b64 = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    let header_bytes = URL_SAFE_NO_PAD.decode(header_b64).ok()?;
    let header: GrantHeader = serde_json::from_slice(&header_bytes).ok()?;
    if header.alg != "EdDSA" || header.typ != BOOTSTRAP_GRANT_TYPE || header.kid != key.kid {
        return None;
    }

    let signing_input = format!("{header_b64}.{payload_b64}");
    if !verify_ed25519_b64u(&key.x, signing_input.as_bytes(), sig_b64) {
        return None;
    }

    let payload_bytes = URL_SAFE_NO_PAD.decode(payload_b64).ok()?;
    let claims: GrantClaims = serde_json::from_slice(&payload_bytes).ok()?;
    if claims.iss != expected.issuer
        || claims.sub != expected.account_id.as_str()
        || claims.aud != expected.environment_id.as_str()
        || claims.jti.is_empty()
        || claims.jti.len() > 128
        || claims.cnf.jkt != device.thumbprint_b64u()
        || claims.exp <= expected.now_secs - CLOCK_SKEW_SECS
        || claims.iat > expected.now_secs + CLOCK_SKEW_SECS
        || claims.exp - claims.iat > BOOTSTRAP_GRANT_LIFETIME_SECS
    {
        return None;
    }

    Some(AcceptedGrant {
        jti: claims.jti,
        expires_at: UnixMs(
            claims
                .exp
                .saturating_add(CLOCK_SKEW_SECS)
                .saturating_mul(1000),
        ),
        generation: claims.link_generation.filter(|g| !g.is_empty()),
    })
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

struct CachedJwksUrl {
    jwks_url: String,
    fetched_at: Instant,
}

struct CachedKeys {
    keys: Vec<ServiceSigningKey>,
    fetched_at: Instant,
}

#[derive(Default)]
struct JwksCacheInner {
    discovered: HashMap<String, CachedJwksUrl>,
    keys: HashMap<String, CachedKeys>,
}

/// Per-Service discovery and JWKS Ed25519 signing key cache (matching TS `ServiceDiscovery`).
#[derive(Clone, Default)]
pub(crate) struct ServiceJwksCache {
    inner: Arc<Mutex<JwksCacheInner>>,
}

/// Error returned when Account Service discovery or JWKS retrieval fails.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct JwksFetchError;

impl ServiceJwksCache {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) async fn signing_key(
        &self,
        service_origin: &str,
        kid: &str,
    ) -> Result<Option<ServiceSigningKey>, JwksFetchError> {
        {
            let guard = self.inner.lock_unpoisoned();
            if let Some(entry) = guard.keys.get(service_origin) {
                if let Some(hit) = entry.keys.iter().find(|k| k.kid == kid) {
                    return Ok(Some(hit.clone()));
                }
                if entry.fetched_at.elapsed() < DISCOVERY_REFRESH_INTERVAL {
                    return Ok(None);
                }
            }
        }

        let origin = ServiceOrigin::parse(service_origin).map_err(|_| JwksFetchError)?;
        let client =
            ServiceClient::with_timeout(origin, DISCOVERY_TIMEOUT).map_err(|_| JwksFetchError)?;
        let jwks_url = self.resolve_jwks_url(&client, service_origin).await?;
        let fetched = client
            .fetch_jwks(&jwks_url)
            .await
            .map_err(|_| JwksFetchError)?;
        let found = fetched.iter().find(|k| k.kid == kid).cloned();
        {
            let mut guard = self.inner.lock_unpoisoned();
            guard.keys.insert(
                service_origin.to_owned(),
                CachedKeys {
                    keys: fetched,
                    fetched_at: Instant::now(),
                },
            );
        }
        Ok(found)
    }

    async fn resolve_jwks_url(
        &self,
        client: &ServiceClient,
        service_origin: &str,
    ) -> Result<String, JwksFetchError> {
        {
            let guard = self.inner.lock_unpoisoned();
            if let Some(cached) = guard.discovered.get(service_origin)
                && cached.fetched_at.elapsed() < DISCOVERY_REFRESH_INTERVAL
            {
                return Ok(cached.jwks_url.clone());
            }
        }
        let metadata = client.discover().await.map_err(|_| JwksFetchError)?;
        let jwks_url = metadata.jwks;
        {
            let mut guard = self.inner.lock_unpoisoned();
            guard.discovered.insert(
                service_origin.to_owned(),
                CachedJwksUrl {
                    jwks_url: jwks_url.clone(),
                    fetched_at: Instant::now(),
                },
            );
        }
        Ok(jwks_url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verification_code_maps_five_bit_groups_in_order() {
        assert_eq!(
            format_verification_code([0x00, 0x44, 0x32, 0x14, 0xc7]),
            "2345-6789"
        );
        assert_eq!(format_verification_code([0xff; 5]), "ZZZZ-ZZZZ");
    }

    #[test]
    fn commitment_and_verification_code_match_spec() {
        let jwk = DeviceKeyJwk {
            kty: "EC".to_owned(),
            crv: "P-256".to_owned(),
            x: "MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4".to_owned(),
            y: "4Etl6SRW2YiLUrN5vfvVHuhp7x8PxltmWWlbbM4IFyM".to_owned(),
        };
        let nonce = "abcdefghijklmnopqrstuvwxyz012345";
        let commit_msg = format!(
            "Sigo verification commitment v1\n{}\n{}\n{nonce}",
            jwk.x, jwk.y
        );
        let commitment = URL_SAFE_NO_PAD.encode(Sha256::digest(commit_msg.as_bytes()));
        assert!(opens_commitment(&commitment, &jwk, nonce));
        assert!(!opens_commitment(
            &commitment,
            &jwk,
            "different-nonce-0123456789"
        ));

        let code = verification_code("env-pub-key", &jwk, "challenge-123456", nonce);
        assert_eq!(code.len(), 9);
        assert_eq!(&code[4..5], "-");
        assert!(
            code.bytes()
                .enumerate()
                .all(|(i, b)| i == 4 || CODE_ALPHABET.contains(&b))
        );
    }

    #[test]
    fn add_device_verification_code_matches_the_phone() {
        // `access-rpc.test.ts` has the same example: the phone derives this code itself.
        let jwk = DeviceKeyJwk {
            x: "x".repeat(43),
            y: "y".repeat(43),
            ..device_jwk_from_point(&[4; POINT_SIZE])
        };
        assert_eq!(
            add_device_verification_code("pin-value", &jwk, &"A".repeat(43)),
            "JG2A-VW8R"
        );
    }

    #[test]
    fn validation_helpers_enforce_strict_contract_shapes() {
        assert!(is_valid_token("0123456789abcdef"));
        assert!(!is_valid_token("short"));
        assert!(validate_device_label("  iPhone 16  ", "phone").is_some());
        assert!(validate_device_label("   ", "phone").is_none());
        assert!(validate_device_label("Phone", "invalid").is_none());
        let cjk_30 = "\u{624B}".repeat(30);
        assert!(cjk_30.len() > 64);
        assert_eq!(
            validate_device_label(&cjk_30, "phone"),
            Some(ValidatedDeviceLabel {
                name: cjk_30,
                kind: "phone".to_owned(),
            })
        );
        assert!(validate_device_label(&"a".repeat(65), "phone").is_none());
        assert!(validate_device_label("evil\x1b[31mphone", "phone").is_none());
        assert!(validate_device_label("two\nlines", "phone").is_none());
        assert!(validate_device_label("hidden\u{200b}char", "phone").is_none());
    }
}
