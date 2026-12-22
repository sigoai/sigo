//! Client-side AES-256-GCM encryption for Bot snapshots, R2 cold-archive pages, and
//! Local <-> Cloud migration bundles (ADR-0030, ADR-0072, SIGO-867).
//!
//! Wire format matches `contexts/cloud-environments/src/domain/snapshot-crypto.ts` byte-for-byte:
//! `base64url_no_pad( version_u8(1) || iv[12] || ciphertext || tag[16] )` using `aws-lc-rs`.

use std::fmt::Write as _;
use std::path::Path;
use std::{fs, io};

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_store::{StoreError, enforce_private_file_mode, ensure_private_dir};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::secret::{SecretBytes, SecretKey32, SecretString};
use thiserror::Error;
use zeroize::Zeroizing;

/// Failure while loading the snapshot key or processing an end-to-end encrypted payload.
#[derive(Debug, Error)]
pub enum SnapshotCryptoError {
    #[error("{action}: {source}")]
    Permissions {
        action: &'static str,
        source: StoreError,
    },

    #[error("{action} snapshot key: {source}")]
    KeyFile {
        action: &'static str,
        source: io::Error,
    },

    #[error("{action}: {source}")]
    Json {
        action: &'static str,
        source: serde_json::Error,
    },

    #[error("Unsupported E2E payload version: {0}.")]
    UnsupportedVersion(u8),

    /// Key or ciphertext is malformed or fails authentication.
    #[error("{0}")]
    Invalid(&'static str),

    /// The cryptography library could not generate or encrypt.
    #[error("{0}")]
    Operation(&'static str),
}

impl IntoDomainError for SnapshotCryptoError {
    fn into_domain_error(self) -> DomainError {
        // RPC clients receive these failures without a domain code.
        DomainError::new(ErrorKind::Internal, "", self.to_string())
    }
}

pub(crate) const SNAPSHOT_KEY_FILE: &str = "snapshot-key.json";
const PAYLOAD_VERSION: u8 = 1;
const IV_BYTES: usize = 12;
const KEY_BYTES: usize = 32;
const TAG_BYTES: usize = 16;

/// Persisted 256-bit AES-GCM snapshot key (`$SIGO_STATE_DIR/snapshot-key.json`, `0600`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotKeyMaterial {
    pub key_id: String,
    pub key_base64_url: SecretString,
}

/// Borrowed `snapshot-key.json` contents, built only when the key file is written.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotKeyFile<'a> {
    key_id: &'a str,
    key_base64_url: &'a str,
}

/// Returns `true` when `raw` is a valid 43-character base64url encoding of 32 bytes.
pub(crate) fn is_valid_snapshot_key(raw: &str) -> bool {
    if raw.len() != 43
        || !raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return false;
    }
    URL_SAFE_NO_PAD
        .decode(raw)
        .is_ok_and(|bytes| Zeroizing::new(bytes).len() == KEY_BYTES)
}

/// Generates a fresh random 256-bit AES-GCM key and opaque `skey_*` identifier.
pub fn generate_snapshot_key() -> Result<SnapshotKeyMaterial, SnapshotCryptoError> {
    let rng = SystemRandom::new();
    let key = SecretKey32::try_init(|buf| {
        rng.fill(buf)
            .map_err(|_| SnapshotCryptoError::Operation("CSPRNG failure generating snapshot key"))
    })?;
    let mut id_bytes = [0u8; 8];
    rng.fill(&mut id_bytes)
        .map_err(|_| SnapshotCryptoError::Operation("CSPRNG failure generating snapshot key ID"))?;
    Ok(SnapshotKeyMaterial {
        key_id: format!("skey_{}", URL_SAFE_NO_PAD.encode(id_bytes)),
        key_base64_url: SecretString::new(URL_SAFE_NO_PAD.encode(key.expose_secret())),
    })
}

/// Loads or atomically creates `<state_dir>/snapshot-key.json` with owner-only `0600` permissions.
pub fn load_or_create_snapshot_key(
    state_dir: &Path,
) -> Result<SnapshotKeyMaterial, SnapshotCryptoError> {
    ensure_private_dir(state_dir).map_err(|source| SnapshotCryptoError::Permissions {
        action: "ensure state dir",
        source,
    })?;
    let file_path = state_dir.join(SNAPSHOT_KEY_FILE);
    if file_path.exists() {
        let raw = fs::read_to_string(&file_path)
            .map(Zeroizing::new)
            .map_err(|source| SnapshotCryptoError::KeyFile {
                action: "read",
                source,
            })?;
        let parsed: SnapshotKeyMaterial =
            serde_json::from_str(&raw).map_err(|source| SnapshotCryptoError::Json {
                action: "parse snapshot key",
                source,
            })?;
        if parsed.key_id.is_empty()
            || parsed.key_id.len() > 128
            || !is_valid_snapshot_key(parsed.key_base64_url.expose_secret())
        {
            return Err(SnapshotCryptoError::Invalid(
                "Corrupted snapshot-key.json material.",
            ));
        }
        return Ok(parsed);
    }

    let generated = generate_snapshot_key()?;
    let mut encoded = serde_json::to_string_pretty(&SnapshotKeyFile {
        key_id: &generated.key_id,
        key_base64_url: generated.key_base64_url.expose_secret(),
    })
    .map(Zeroizing::new)
    .map_err(|source| SnapshotCryptoError::Json {
        action: "serialize snapshot key",
        source,
    })?;
    encoded.push('\n');
    let tmp_path = state_dir.join(format!(
        "{SNAPSHOT_KEY_FILE}.tmp.{}.{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    fs::write(&tmp_path, encoded.as_bytes()).map_err(|source| SnapshotCryptoError::KeyFile {
        action: "write temp",
        source,
    })?;
    enforce_private_file_mode(&tmp_path).map_err(|source| SnapshotCryptoError::Permissions {
        action: "chmod temp snapshot key",
        source,
    })?;
    fs::rename(&tmp_path, &file_path).map_err(|source| SnapshotCryptoError::KeyFile {
        action: "rename",
        source,
    })?;
    Ok(generated)
}

pub(crate) fn bot_presence_snapshot_aad(environment_id: &str, snapshot_seq: i64) -> String {
    format!("Sigo bot-presence v1\0{environment_id}\0{snapshot_seq}")
}

pub(crate) fn bot_read_snapshot_aad(
    environment_id: &str,
    bot_id: &str,
    snapshot_seq: i64,
) -> String {
    format!("Sigo bot-read-snapshot v1\0{environment_id}\0{bot_id}\0{snapshot_seq}")
}

pub(crate) fn bot_archive_page_aad(environment_id: &str, bot_id: &str, page_id: &str) -> String {
    format!("Sigo bot-archive-page v1\0{environment_id}\0{bot_id}\0{page_id}")
}

pub(crate) fn bot_migration_bundle_aad(
    migration_id: &str,
    source_environment_id: &str,
    target_environment_id: &str,
    bot_id: &str,
) -> String {
    format!(
        "Sigo bot-migration-bundle v1\0{migration_id}\0{source_environment_id}\0{target_environment_id}\0{bot_id}"
    )
}

pub(crate) fn bot_migration_snapshot_aad(
    environment_id: &str,
    bot_id: &str,
    snapshot_seq: i64,
) -> String {
    format!("Sigo bot-migration-snapshot v1\0{environment_id}\0{bot_id}\0{snapshot_seq}")
}

/// Lowercase 64-character hex SHA-256 digest of UTF-8 text (matches TS `sha256Hex`).
pub(crate) fn sha256_hex_str(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Encrypts a JSON-serializable payload with AES-256-GCM bound to `aad`.
pub(crate) fn encrypt_e2e_json<T: Serialize>(
    key_base64_url: &str,
    aad: &str,
    payload: &T,
) -> Result<String, SnapshotCryptoError> {
    if !is_valid_snapshot_key(key_base64_url) {
        return Err(SnapshotCryptoError::Invalid(
            "Invalid 256-bit E2E key format.",
        ));
    }
    let key_bytes = URL_SAFE_NO_PAD
        .decode(key_base64_url)
        .map(SecretBytes::new)
        .map_err(|_| SnapshotCryptoError::Invalid("Invalid base64url key."))?;
    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes.expose_secret())
        .map_err(|_| SnapshotCryptoError::Invalid("Invalid AES-256-GCM key length."))?;
    let key = LessSafeKey::new(unbound);

    let rng = SystemRandom::new();
    let mut iv = [0u8; IV_BYTES];
    rng.fill(&mut iv)
        .map_err(|_| SnapshotCryptoError::Operation("CSPRNG failure generating AES-GCM IV."))?;

    let mut in_out = serde_json::to_vec(payload).map_err(|source| SnapshotCryptoError::Json {
        action: "encode JSON payload",
        source,
    })?;
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(iv),
        Aad::from(aad.as_bytes()),
        &mut in_out,
    )
    .map_err(|_| SnapshotCryptoError::Operation("AES-256-GCM encryption failed."))?;

    let mut packed = Vec::with_capacity(1 + IV_BYTES + in_out.len());
    packed.push(PAYLOAD_VERSION);
    packed.extend_from_slice(&iv);
    packed.extend_from_slice(&in_out);
    Ok(URL_SAFE_NO_PAD.encode(packed))
}

/// Decrypts and parses a JSON payload encrypted by `encrypt_e2e_json` (or TS `encryptE2eJson`).
/// Fails closed on wrong key, modified ciphertext, unsupported version, or mismatched AAD.
pub(crate) fn decrypt_e2e_json(
    key_base64_url: &str,
    aad: &str,
    ciphertext: &str,
) -> Result<serde_json::Value, SnapshotCryptoError> {
    if !is_valid_snapshot_key(key_base64_url) {
        return Err(SnapshotCryptoError::Invalid(
            "Invalid 256-bit E2E key format.",
        ));
    }
    let key_bytes = URL_SAFE_NO_PAD
        .decode(key_base64_url)
        .map(SecretBytes::new)
        .map_err(|_| SnapshotCryptoError::Invalid("Invalid base64url key."))?;
    let packed = URL_SAFE_NO_PAD
        .decode(ciphertext)
        .map_err(|_| SnapshotCryptoError::Invalid("Invalid base64url ciphertext."))?;
    let truncated = || SnapshotCryptoError::Invalid("Encrypted E2E payload is truncated.");
    if packed.len() < 1 + IV_BYTES + TAG_BYTES {
        return Err(truncated());
    }
    let (&version, rest) = packed.split_first().ok_or_else(truncated)?;
    if version != PAYLOAD_VERSION {
        return Err(SnapshotCryptoError::UnsupportedVersion(version));
    }
    let (iv, body) = rest.split_first_chunk::<IV_BYTES>().ok_or_else(truncated)?;
    let iv: [u8; IV_BYTES] = *iv;
    let mut body = body.to_vec();

    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes.expose_secret())
        .map_err(|_| SnapshotCryptoError::Invalid("Invalid AES-256-GCM key length."))?;
    let key = LessSafeKey::new(unbound);
    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(iv),
            Aad::from(aad.as_bytes()),
            &mut body,
        )
        .map_err(|_| SnapshotCryptoError::Invalid("AES-256-GCM decryption failed."))?;
    serde_json::from_slice(plaintext).map_err(|source| SnapshotCryptoError::Json {
        action: "parse decrypted JSON",
        source,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_or_create_snapshot_key_persists_with_0600_and_reloads() {
        let dir = std::env::temp_dir().join(format!("sigo-snap-key-{}", uuid::Uuid::new_v4()));
        let first = load_or_create_snapshot_key(&dir).unwrap();
        assert!(first.key_id.starts_with("skey_"));
        assert!(is_valid_snapshot_key(first.key_base64_url.expose_secret()));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join(SNAPSHOT_KEY_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let second = load_or_create_snapshot_key(&dir).unwrap();
        assert_eq!(first.key_id, second.key_id);
        assert_eq!(
            first.key_base64_url.expose_secret(),
            second.key_base64_url.expose_secret()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn encrypt_and_decrypt_e2e_json_binds_aad_and_hides_plaintext() {
        let key = generate_snapshot_key().unwrap();
        let secret = "TOP_SECRET_SOUL_9921";
        let payload = serde_json::json!({ "version": 1, "secret": secret });
        let aad = bot_read_snapshot_aad("env-1", "bot_abc", 42);

        let ct = encrypt_e2e_json(key.key_base64_url.expose_secret(), &aad, &payload).unwrap();
        assert!(!ct.contains(secret));
        let raw_bytes = URL_SAFE_NO_PAD.decode(&ct).unwrap();
        assert_eq!(raw_bytes[0], 1u8);

        let dec = decrypt_e2e_json(key.key_base64_url.expose_secret(), &aad, &ct).unwrap();
        assert_eq!(dec, payload);

        // Wrong AAD fails closed.
        let wrong_aad = bot_read_snapshot_aad("env-1", "bot_abc", 43);
        assert!(decrypt_e2e_json(key.key_base64_url.expose_secret(), &wrong_aad, &ct).is_err());

        // Wrong key fails closed.
        let other = generate_snapshot_key().unwrap();
        assert!(decrypt_e2e_json(other.key_base64_url.expose_secret(), &aad, &ct).is_err());

        // Tampered byte fails closed.
        let mut tampered = raw_bytes;
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        let tampered_ct = URL_SAFE_NO_PAD.encode(tampered);
        assert!(decrypt_e2e_json(key.key_base64_url.expose_secret(), &aad, &tampered_ct).is_err());
    }
}
