//! Personal access token (ADR-0050) format validation and expiry warnings.
//!
//! Format: `sigo_pat_` + 30 base62 random chars + 6 base62 IEEE CRC32 checksum chars (45 chars).

use sigo_types::secret::SecretString;

use crate::error::{ServiceError, ServiceResult};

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
}
