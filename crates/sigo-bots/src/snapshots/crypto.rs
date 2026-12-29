//! Client-side AES-256-GCM encryption for Bot snapshots, R2 cold-archive pages, and
//! Local <-> Cloud migration bundles (ADR-0030, ADR-0072, SIGO-867).
//!
//! Wire format matches `contexts/cloud-environments/src/domain/snapshot-crypto.ts` byte-for-byte:
//! `base64url_no_pad( version_u8(1) || iv[12] || ciphertext || tag[16] )` using `aws-lc-rs`.
use crate::BOT_CONVERSATION_PROTOCOL_VERSION;
use sigo_types::BoxFuture;
use sigo_types::id::{ArchivePageId, BotId, EnvironmentId, MigrationId, SnapshotKeyId};

use std::fmt::Write as _;
use std::io;
use std::path::Path;
use tokio::fs;
use tokio::io::AsyncWriteExt;

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::hmac;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_store::StoreError;
use sigo_store::permissions::ensure_private_dir_async;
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

/// The Service stores the unpadded base64url string, including the version, IV and GCM tag.
/// MAX_READ_SNAPSHOT_BYTES in contexts/cloud-environments/src/contract/core.ts.
pub(super) const MAX_READ_SNAPSHOT_JSON_BYTES: usize =
    10 * 1024 * 1024 * 3 / 4 - (1 + IV_BYTES + TAG_BYTES);

/// A 256-bit AES-GCM key and its opaque identifier.
#[derive(Debug, Clone)]
pub struct SnapshotKeyMaterial {
    pub key_id: SnapshotKeyId,
    pub key_base64_url: SecretString,
}

/// The snapshot key of this Environment (`$SIGO_STATE_DIR/snapshot-key.json`, `0600`).
///
/// Every Trusted device holds the key, so it belongs to one revocation epoch of Access and is
/// replaced when that epoch changes.
#[derive(Debug, Clone)]
pub struct StoredSnapshotKey {
    pub material: SnapshotKeyMaterial,
    pub revocation_epoch: i64,
    /// Whether the Service holds every snapshot in the current format under this key.
    pub published: bool,
}

/// A missing epoch defaults to zero. A missing snapshot version requires republication.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotKeyFile {
    key_id: SnapshotKeyId,
    key_base64_url: SecretString,
    #[serde(default)]
    revocation_epoch: i64,
    #[serde(default)]
    published: bool,
    #[serde(default)]
    snapshot_version: u32,
}

/// Borrowed `snapshot-key.json` contents, built only when the key file is written.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotKeyFileRef<'a> {
    key_id: &'a SnapshotKeyId,
    key_base64_url: &'a str,
    revocation_epoch: i64,
    published: bool,
    snapshot_version: u32,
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
        key_id: format!("skey_{}", URL_SAFE_NO_PAD.encode(id_bytes))
            .parse()
            .map_err(|_| SnapshotCryptoError::Operation("Invalid generated snapshot key ID"))?,
        key_base64_url: SecretString::new(URL_SAFE_NO_PAD.encode(key.expose_secret())),
    })
}

/// Returns the snapshot key of `revocation_epoch`. Creates `<state_dir>/snapshot-key.json` when it is
/// missing and replaces a key of another epoch, which a revoked device may hold.
pub async fn load_or_create_snapshot_key(
    state_dir: &Path,
    revocation_epoch: i64,
) -> Result<StoredSnapshotKey, SnapshotCryptoError> {
    ensure_private_dir_async(state_dir)
        .await
        .map_err(|source| SnapshotCryptoError::Permissions {
            action: "ensure state dir",
            source,
        })?;
    if let Some(stored) = read_snapshot_key(state_dir).await?
        && stored.revocation_epoch == revocation_epoch
    {
        return Ok(stored);
    }
    let created = StoredSnapshotKey {
        material: generate_snapshot_key()?,
        revocation_epoch,
        published: false,
    };
    write_snapshot_key(state_dir, &created).await?;
    Ok(created)
}

async fn read_snapshot_key(
    state_dir: &Path,
) -> Result<Option<StoredSnapshotKey>, SnapshotCryptoError> {
    let raw = match fs::read_to_string(state_dir.join(SNAPSHOT_KEY_FILE)).await {
        Ok(raw) => Zeroizing::new(raw),
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(source) => {
            return Err(SnapshotCryptoError::KeyFile {
                action: "read",
                source,
            });
        }
    };
    let parsed: SnapshotKeyFile =
        serde_json::from_str(&raw).map_err(|source| SnapshotCryptoError::Json {
            action: "parse snapshot key",
            source,
        })?;
    if !is_valid_snapshot_key(parsed.key_base64_url.expose_secret()) {
        return Err(SnapshotCryptoError::Invalid(
            "Corrupted snapshot-key.json material.",
        ));
    }
    Ok(Some(StoredSnapshotKey {
        material: SnapshotKeyMaterial {
            key_id: parsed.key_id,
            key_base64_url: parsed.key_base64_url,
        },
        revocation_epoch: parsed.revocation_epoch,
        published: parsed.published && parsed.snapshot_version == BOT_CONVERSATION_PROTOCOL_VERSION,
    }))
}

/// Atomically replaces `<state_dir>/snapshot-key.json` with owner-only `0600` permissions.
pub(crate) fn write_snapshot_key<'a>(
    state_dir: &'a Path,
    key: &'a StoredSnapshotKey,
) -> BoxFuture<'a, Result<(), SnapshotCryptoError>> {
    Box::pin(async move {
        let mut encoded = serde_json::to_string_pretty(&SnapshotKeyFileRef {
            key_id: &key.material.key_id,
            key_base64_url: key.material.key_base64_url.expose_secret(),
            revocation_epoch: key.revocation_epoch,
            published: key.published,
            snapshot_version: BOT_CONVERSATION_PROTOCOL_VERSION,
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
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let write = async {
            let mut file = options.open(&tmp_path).await?;
            file.write_all(encoded.as_bytes()).await?;
            file.flush().await
        };
        if let Err(source) = write.await {
            let _ = fs::remove_file(&tmp_path).await;
            return Err(SnapshotCryptoError::KeyFile {
                action: "write temp",
                source,
            });
        }
        fs::rename(&tmp_path, state_dir.join(SNAPSHOT_KEY_FILE))
            .await
            .map_err(|source| SnapshotCryptoError::KeyFile {
                action: "rename",
                source,
            })
    })
}

/// What a device presents to the Service to read snapshots of `environment_id`. Only a holder of the
/// current key can derive it, and Trusted devices alone receive that key over the Secure channel, so
/// it proves device trust without telling the Service the key. Matches TS `snapshotReadToken`.
pub(crate) fn snapshot_read_token(
    key_base64_url: &str,
    environment_id: &EnvironmentId,
) -> Result<SecretString, SnapshotCryptoError> {
    let key_bytes = URL_SAFE_NO_PAD
        .decode(key_base64_url)
        .map(SecretBytes::new)
        .map_err(|_| SnapshotCryptoError::Invalid("Invalid base64url key."))?;
    let key = hmac::Key::new(hmac::HMAC_SHA256, key_bytes.expose_secret());
    let tag = hmac::sign(
        &key,
        format!("Sigo snapshot read v1\0{environment_id}").as_bytes(),
    );
    Ok(SecretString::new(URL_SAFE_NO_PAD.encode(tag.as_ref())))
}

pub(crate) fn bot_presence_snapshot_aad(
    environment_id: &EnvironmentId,
    snapshot_seq: i64,
) -> String {
    format!("Sigo bot-presence v1\0{environment_id}\0{snapshot_seq}")
}

pub(crate) fn bot_read_snapshot_aad(
    environment_id: &EnvironmentId,
    bot_id: &BotId,
    snapshot_seq: i64,
) -> String {
    format!("Sigo bot-read-snapshot v1\0{environment_id}\0{bot_id}\0{snapshot_seq}")
}

pub(crate) fn bot_archive_page_aad(
    environment_id: &EnvironmentId,
    bot_id: &BotId,
    page_id: &ArchivePageId,
) -> String {
    format!("Sigo bot-archive-page v1\0{environment_id}\0{bot_id}\0{page_id}")
}

pub(crate) fn bot_migration_bundle_aad(
    migration_id: &MigrationId,
    source_environment_id: &EnvironmentId,
    target_environment_id: &EnvironmentId,
    bot_id: &BotId,
) -> String {
    format!(
        "Sigo bot-migration-bundle v1\0{migration_id}\0{source_environment_id}\0{target_environment_id}\0{bot_id}"
    )
}

pub(crate) fn bot_migration_snapshot_aad(
    environment_id: &EnvironmentId,
    bot_id: &BotId,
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
    use sigo_store::ensure_private_dir;
    use std::fs;

    const READ_TOKEN_VECTOR: &str = "OSt16I6jOEuv9NheisnD_uCLpqOP9tMcniNM2L8zDlo";

    #[tokio::test]
    async fn load_or_create_snapshot_key_persists_with_0600_and_reloads() {
        let dir = std::env::temp_dir().join(format!("sigo-snap-key-{}", uuid::Uuid::new_v4()));
        let first = load_or_create_snapshot_key(&dir, 0).await.unwrap();
        assert!(first.material.key_id.as_str().starts_with("skey_"));
        assert!(is_valid_snapshot_key(
            first.material.key_base64_url.expose_secret()
        ));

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

        let second = load_or_create_snapshot_key(&dir, 0).await.unwrap();
        assert_eq!(first.material.key_id, second.material.key_id);
        assert_eq!(
            first.material.key_base64_url.expose_secret(),
            second.material.key_base64_url.expose_secret()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_revocation_replaces_the_key_including_one_of_an_earlier_version() {
        let dir = std::env::temp_dir().join(format!("sigo-snap-key-{}", uuid::Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        let earlier = generate_snapshot_key().unwrap();
        fs::write(
            dir.join(SNAPSHOT_KEY_FILE),
            serde_json::json!({
                "keyId": earlier.key_id,
                "keyBase64Url": earlier.key_base64_url.expose_secret(),
            })
            .to_string(),
        )
        .unwrap();

        let kept = load_or_create_snapshot_key(&dir, 0).await.unwrap();
        assert_eq!(kept.material.key_id, earlier.key_id);
        assert!(!kept.published);

        let rotated = load_or_create_snapshot_key(&dir, 1).await.unwrap();
        assert_ne!(rotated.material.key_id, earlier.key_id);
        assert_ne!(
            rotated.material.key_base64_url.expose_secret(),
            earlier.key_base64_url.expose_secret()
        );
        let reloaded = load_or_create_snapshot_key(&dir, 1).await.unwrap();
        assert_eq!(reloaded.material.key_id, rotated.material.key_id);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_read_token_matches_the_typescript_clients() {
        // The same vector is in contexts/cloud-environments/src/contract.test.ts.
        let token = snapshot_read_token(&"A".repeat(43), &"env-1".parse().unwrap()).unwrap();
        assert_eq!(token.expose_secret(), READ_TOKEN_VECTOR);
        assert_ne!(
            snapshot_read_token(&"A".repeat(43), &"env-2".parse().unwrap())
                .unwrap()
                .expose_secret(),
            READ_TOKEN_VECTOR
        );
    }

    #[test]
    fn encrypt_and_decrypt_e2e_json_binds_aad_and_hides_plaintext() {
        let key = generate_snapshot_key().unwrap();
        let secret = "TOP_SECRET_SOUL_9921";
        let payload = serde_json::json!({ "version": 1, "secret": secret });
        let aad = bot_read_snapshot_aad(&"env-1".parse().unwrap(), &"bot_abc".parse().unwrap(), 42);

        let ct = encrypt_e2e_json(key.key_base64_url.expose_secret(), &aad, &payload).unwrap();
        assert!(!ct.contains(secret));
        let raw_bytes = URL_SAFE_NO_PAD.decode(&ct).unwrap();
        assert_eq!(raw_bytes[0], 1u8);

        let dec = decrypt_e2e_json(key.key_base64_url.expose_secret(), &aad, &ct).unwrap();
        assert_eq!(dec, payload);

        // Wrong AAD fails closed.
        let wrong_aad =
            bot_read_snapshot_aad(&"env-1".parse().unwrap(), &"bot_abc".parse().unwrap(), 43);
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
