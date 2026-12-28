//! Local AES-256-GCM envelope encryption vault for connector tokens and MCP credentials.
//!
//! Stored format:
//! - Master KEK stored at `<state_dir>/connectors-vault.key` (`0600`, 32 bytes base64url + `\n`).
//! - Per-record random 32-byte DEK wrapped with the KEK using AES-256-GCM.
//! - Secret payload encrypted with the DEK using AES-256-GCM and AAD
//!   `sigo:conn:v1:<environment_id>:<connection_id>:<connector_id>`.
use sigo_types::id::{ConnectionId, ConnectorId, EnvironmentId};

use std::fs;
use std::path::Path;

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sigo_store::{enforce_private_file_mode, ensure_private_dir};
use sigo_types::secret::{SecretKey32, SecretString};
use thiserror::Error;
use zeroize::Zeroizing;

pub(crate) const VAULT_KEY_FILE: &str = "connectors-vault.key";
const KEY_BYTES: usize = 32;
const IV_BYTES: usize = 12;
const TAG_BYTES: usize = 16;

/// Envelope-encrypted blob: across the columns of `conn_connections`, or as JSON in one column.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct EncryptedSecretEnvelope {
    pub key_version: i64,
    pub wrapped_dek: String,
    pub dek_iv: String,
    pub dek_tag: String,
    pub secret_ciphertext: String,
    pub secret_iv: String,
    pub secret_tag: String,
}

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("vault I/O failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("vault store permission error: {0}")]
    Store(#[from] sigo_store::StoreError),
    #[error("invalid connector vault master key")]
    InvalidMasterKey,
    #[error("cryptographic operation failed")]
    Crypto,
    #[error("invalid base64url encoding in encrypted credential")]
    InvalidEncoding,
    #[error("decrypted credential is not valid UTF-8")]
    InvalidUtf8,
}

/// Builds the canonical AAD binding a credential blob to its Environment, Connection, and Connector.
pub(crate) fn build_aad(
    environment_id: &EnvironmentId,
    connection_id: &ConnectionId,
    connector_id: &ConnectorId,
) -> String {
    format!("sigo:conn:v1:{environment_id}:{connection_id}:{connector_id}")
}

/// Local AES-256-GCM envelope encryption vault backed by `<state_dir>/connectors-vault.key`.
#[derive(Clone, Debug)]
pub(crate) struct ConnectorVault {
    master_key: SecretKey32,
}

impl ConnectorVault {
    pub(crate) fn from_bytes(bytes: &[u8]) -> Result<Self, VaultError> {
        let master_key = SecretKey32::try_from(bytes).map_err(|_| VaultError::InvalidMasterKey)?;
        Ok(Self { master_key })
    }

    /// Reads an existing vault master key without creating any files on disk.
    pub(crate) fn open_existing(state_dir: &Path) -> Result<Option<Self>, VaultError> {
        let key_path = state_dir.join(VAULT_KEY_FILE);
        let raw = match fs::read_to_string(&key_path) {
            Ok(s) => Zeroizing::new(s),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(VaultError::Io(err)),
        };
        let trimmed = raw.trim();
        let decoded = URL_SAFE_NO_PAD
            .decode(trimmed)
            .map(Zeroizing::new)
            .map_err(|_| VaultError::InvalidMasterKey)?;
        if decoded.len() != KEY_BYTES
            || *Zeroizing::new(URL_SAFE_NO_PAD.encode(&*decoded)) != trimmed
        {
            return Err(VaultError::InvalidMasterKey);
        }
        Self::from_bytes(&decoded).map(Some)
    }

    /// Loads or creates the 256-bit KEK at `<state_dir>/connectors-vault.key` (`0600`).
    pub(crate) fn load_or_create(state_dir: &Path) -> Result<Self, VaultError> {
        ensure_private_dir(state_dir)?;
        if let Some(existing) = Self::open_existing(state_dir)? {
            return Ok(existing);
        }
        let master_key = random_key(&SystemRandom::new())?;

        let key_path = state_dir.join(VAULT_KEY_FILE);
        let mut encoded = Zeroizing::new(URL_SAFE_NO_PAD.encode(master_key.expose_secret()));
        encoded.push('\n');
        fs::write(&key_path, encoded.as_bytes())?;
        enforce_private_file_mode(&key_path)?;
        Ok(Self { master_key })
    }

    /// Encrypts `plaintext` under a fresh per-record DEK wrapped by the local KEK.
    pub(crate) fn encrypt(
        &self,
        plaintext: &str,
        aad: &str,
    ) -> Result<EncryptedSecretEnvelope, VaultError> {
        let rng = SystemRandom::new();
        let dek = random_key(&rng)?;

        let mut secret_iv = [0u8; IV_BYTES];
        rng.fill(&mut secret_iv).map_err(|_| VaultError::Crypto)?;
        let (secret_ciphertext, secret_tag) = aes_gcm_seal(
            dek.expose_secret(),
            &secret_iv,
            aad.as_bytes(),
            plaintext.as_bytes(),
        )?;

        let mut dek_iv = [0u8; IV_BYTES];
        rng.fill(&mut dek_iv).map_err(|_| VaultError::Crypto)?;
        let (wrapped_dek, dek_tag) = aes_gcm_seal(
            self.master_key.expose_secret(),
            &dek_iv,
            aad.as_bytes(),
            dek.expose_secret(),
        )?;

        Ok(EncryptedSecretEnvelope {
            key_version: 1,
            wrapped_dek: URL_SAFE_NO_PAD.encode(wrapped_dek),
            dek_iv: URL_SAFE_NO_PAD.encode(dek_iv),
            dek_tag: URL_SAFE_NO_PAD.encode(dek_tag),
            secret_ciphertext: URL_SAFE_NO_PAD.encode(secret_ciphertext),
            secret_iv: URL_SAFE_NO_PAD.encode(secret_iv),
            secret_tag: URL_SAFE_NO_PAD.encode(secret_tag),
        })
    }

    /// Encrypts `value` as JSON into one text column.
    pub(crate) fn seal(&self, value: &impl Serialize, aad: &str) -> Result<String, VaultError> {
        let plaintext = serde_json::to_string(value)
            .map(Zeroizing::new)
            .map_err(|_| VaultError::InvalidEncoding)?;
        serde_json::to_string(&self.encrypt(&plaintext, aad)?)
            .map_err(|_| VaultError::InvalidEncoding)
    }

    /// Reads what [`Self::seal`] wrote.
    pub(crate) fn unseal<T: DeserializeOwned>(
        &self,
        sealed: &str,
        aad: &str,
    ) -> Result<T, VaultError> {
        let envelope = serde_json::from_str(sealed).map_err(|_| VaultError::InvalidEncoding)?;
        serde_json::from_str(self.decrypt(&envelope, aad)?.expose_secret())
            .map_err(|_| VaultError::InvalidEncoding)
    }

    /// Unwraps the per-record DEK and decrypts the secret payload, failing closed on any tamper.
    pub(crate) fn decrypt(
        &self,
        envelope: &EncryptedSecretEnvelope,
        aad: &str,
    ) -> Result<SecretString, VaultError> {
        if envelope.key_version != 1 {
            return Err(VaultError::Crypto);
        }
        let wrapped_dek = decode_b64(&envelope.wrapped_dek)?;
        let dek_iv = decode_iv(&envelope.dek_iv)?;
        let dek_tag = decode_tag(&envelope.dek_tag)?;
        let dek_bytes = aes_gcm_open(
            self.master_key.expose_secret(),
            &dek_iv,
            aad.as_bytes(),
            &wrapped_dek,
            &dek_tag,
        )?;
        let dek = SecretKey32::try_from(dek_bytes.as_slice()).map_err(|_| VaultError::Crypto)?;

        let secret_ciphertext = decode_b64(&envelope.secret_ciphertext)?;
        let secret_iv = decode_iv(&envelope.secret_iv)?;
        let secret_tag = decode_tag(&envelope.secret_tag)?;
        let plaintext = aes_gcm_open(
            dek.expose_secret(),
            &secret_iv,
            aad.as_bytes(),
            &secret_ciphertext,
            &secret_tag,
        )?;
        std::str::from_utf8(&plaintext)
            .map(|text| SecretString::new(text.to_owned()))
            .map_err(|_| VaultError::InvalidUtf8)
    }
}

fn random_key(rng: &SystemRandom) -> Result<SecretKey32, VaultError> {
    SecretKey32::try_init(|key| rng.fill(key).map_err(|_| VaultError::Crypto))
}

fn decode_b64(raw: &str) -> Result<Vec<u8>, VaultError> {
    URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|_| VaultError::InvalidEncoding)
}

fn decode_iv(raw: &str) -> Result<[u8; IV_BYTES], VaultError> {
    let bytes = decode_b64(raw)?;
    bytes.try_into().map_err(|_| VaultError::InvalidEncoding)
}

fn decode_tag(raw: &str) -> Result<[u8; TAG_BYTES], VaultError> {
    let bytes = decode_b64(raw)?;
    bytes.try_into().map_err(|_| VaultError::InvalidEncoding)
}

fn aes_gcm_seal(
    key_bytes: &[u8],
    iv: &[u8; IV_BYTES],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(Vec<u8>, [u8; TAG_BYTES]), VaultError> {
    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes).map_err(|_| VaultError::Crypto)?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(*iv);
    let mut in_out = plaintext.to_vec();
    let tag = key
        .seal_in_place_separate_tag(nonce, Aad::from(aad), &mut in_out)
        .map_err(|_| VaultError::Crypto)?;
    let tag_arr: [u8; TAG_BYTES] = tag.as_ref().try_into().map_err(|_| VaultError::Crypto)?;
    Ok((in_out, tag_arr))
}

fn aes_gcm_open(
    key_bytes: &[u8],
    iv: &[u8; IV_BYTES],
    aad: &[u8],
    ciphertext: &[u8],
    tag: &[u8; TAG_BYTES],
) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes).map_err(|_| VaultError::Crypto)?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(*iv);
    let mut combined = Zeroizing::new(Vec::with_capacity(ciphertext.len() + TAG_BYTES));
    combined.extend_from_slice(ciphertext);
    combined.extend_from_slice(tag);
    let plaintext_len = key
        .open_in_place(nonce, Aad::from(aad), combined.as_mut_slice())
        .map_err(|_| VaultError::Crypto)?
        .len();
    combined.truncate(plaintext_len);
    Ok(combined)
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::*;

    #[test]
    fn vault_roundtrip_and_tamper_detection() {
        let dir = std::env::temp_dir().join(format!("sigo-conn-vault-{}", Uuid::new_v4()));
        let vault = ConnectorVault::load_or_create(&dir).unwrap();
        let rendered = format!("{vault:?}");
        assert!(rendered.contains("[REDACTED]"), "{rendered}");
        assert!(!rendered.contains("167"), "{rendered}");
        let aad = build_aad(
            &"env-1".parse().unwrap(),
            &"conn_abc".parse().unwrap(),
            &"github".parse().unwrap(),
        );
        assert_eq!(aad, "sigo:conn:v1:env-1:conn_abc:github");
        let secret = r#"{"accessToken":"gho_secret_token_123","tokenType":"Bearer"}"#;

        let envelope = vault.encrypt(secret, &aad).unwrap();
        assert_eq!(envelope.key_version, 1);
        assert!(!envelope.secret_ciphertext.contains("gho_secret"));

        let decrypted = vault.decrypt(&envelope, &aad).unwrap();
        assert_eq!(decrypted.expose_secret(), secret);

        // Wrong AAD must fail closed.
        let wrong_aad = build_aad(
            &"env-1".parse().unwrap(),
            &"conn_other".parse().unwrap(),
            &"github".parse().unwrap(),
        );
        assert!(vault.decrypt(&envelope, &wrong_aad).is_err());

        // Tampered ciphertext must fail closed.
        let mut tampered = envelope.clone();
        tampered.secret_ciphertext = URL_SAFE_NO_PAD.encode(b"corrupted-ciphertext");
        assert!(vault.decrypt(&tampered, &aad).is_err());

        // Reloading from disk decrypts identically.
        let reloaded = ConnectorVault::open_existing(&dir).unwrap().unwrap();
        assert_eq!(
            reloaded.decrypt(&envelope, &aad).unwrap().expose_secret(),
            secret
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
