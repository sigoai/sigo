//! Envelope encryption for Model Access credentials (`model-master.key`, AES-256-GCM + AAD).
//!
//! Stored format:
//! - Master KEK stored at `<state_dir>/model-master.key` as base64url (no padding) with mode `0600`.
//! - Fresh random 256-bit DEK per secret, wrapped with AES-256-GCM + AAD `"dek:{aad}"`.
//! - Plaintext encrypted with DEK + AES-256-GCM + AAD `"data:{aad}"`.
//! - Never links `Security.framework` or `CoreFoundation`; uses workspace `aws-lc-rs`.
use sigo_types::id::{CredentialId, EnvironmentId};

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sigo_types::secret::{SecretKey32, SecretString};
use thiserror::Error;
use uuid::Uuid;
use zeroize::Zeroizing;

pub(crate) const IV_BYTES: usize = 12;
pub(crate) const TAG_BYTES: usize = 16;
pub(crate) const MASTER_KEY_FILENAME: &str = "model-master.key";

#[derive(Debug, Error)]
pub enum EnvelopeCryptoError {
    #[error("I/O error while reading or writing master key: {0}")]
    Io(#[from] std::io::Error),
    #[error("model-master.key has invalid byte length")]
    InvalidMasterKey,
    #[error("failed to generate cryptographic randomness")]
    RandomFailed,
    #[error("failed to encrypt credential envelope")]
    EncryptFailed,
    #[error("failed to decrypt credential envelope")]
    DecryptFailed,
    #[error("invalid credential envelope JSON: {0}")]
    InvalidEnvelope(#[source] serde_json::Error),
    #[error("invalid credential envelope JSON: unsupported envelope version or algorithm")]
    UnsupportedEnvelope,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EnvelopePayload {
    v: u32,
    alg: String,
    wrapped_dek: String,
    dek_iv: String,
    dek_tag: String,
    ciphertext: String,
    iv: String,
    tag: String,
}

/// Builds the canonical AAD bound to a credential row (matches TS `credentialAad`).
pub(crate) fn credential_aad(
    environment_id: &EnvironmentId,
    credential_id: &CredentialId,
) -> String {
    format!("sigo:model-credential:v1:{environment_id}:{credential_id}")
}

/// Loads or atomically creates `<state_dir>/model-master.key` with owner-only `0600` permissions.
pub(crate) fn load_or_create_master_key(
    state_dir: &Path,
) -> Result<SecretKey32, EnvelopeCryptoError> {
    sigo_store::ensure_private_dir(state_dir)
        .map_err(|err| EnvelopeCryptoError::Io(std::io::Error::other(err)))?;

    let key_path = state_dir.join(MASTER_KEY_FILENAME);
    if key_path.exists() {
        let raw = Zeroizing::new(fs::read_to_string(&key_path)?);
        let decoded = URL_SAFE_NO_PAD
            .decode(raw.trim().as_bytes())
            .map(Zeroizing::new)
            .map_err(|_| EnvelopeCryptoError::InvalidMasterKey)?;
        let key = SecretKey32::try_from(decoded.as_slice())
            .map_err(|_| EnvelopeCryptoError::InvalidMasterKey)?;
        #[cfg(unix)]
        let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
        return Ok(key);
    }

    let generated = random_key(&SystemRandom::new())?;

    let mut encoded = Zeroizing::new(URL_SAFE_NO_PAD.encode(generated.expose_secret()));
    encoded.push('\n');
    let temp_path = state_dir.join(format!("{MASTER_KEY_FILENAME}.{}.tmp", Uuid::new_v4()));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    {
        let mut file = opts.open(&temp_path)?;
        file.write_all(encoded.as_bytes())?;
        file.sync_all()?;
    }
    #[cfg(unix)]
    let _ = fs::set_permissions(&temp_path, fs::Permissions::from_mode(0o600));

    fs::rename(&temp_path, &key_path)?;
    #[cfg(unix)]
    let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
    Ok(generated)
}

fn random_key(rng: &SystemRandom) -> Result<SecretKey32, EnvelopeCryptoError> {
    SecretKey32::try_init(|key| rng.fill(key).map_err(|_| EnvelopeCryptoError::RandomFailed))
}

/// Envelope-encrypts `plaintext` with a fresh 256-bit DEK wrapped by `master_key`.
pub(crate) fn seal_envelope(
    plaintext: &str,
    master_key: &SecretKey32,
    aad: &str,
) -> Result<String, EnvelopeCryptoError> {
    let rng = SystemRandom::new();
    let dek = random_key(&rng)?;
    let mut dek_iv = [0u8; IV_BYTES];
    let mut data_iv = [0u8; IV_BYTES];
    rng.fill(&mut dek_iv)
        .map_err(|_| EnvelopeCryptoError::RandomFailed)?;
    rng.fill(&mut data_iv)
        .map_err(|_| EnvelopeCryptoError::RandomFailed)?;

    let kek = LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, master_key.expose_secret())
            .map_err(|_| EnvelopeCryptoError::EncryptFailed)?,
    );
    let dek_aad = format!("dek:{aad}");
    let mut wrapped_dek = dek.expose_secret().to_vec();
    let dek_tag = kek
        .seal_in_place_separate_tag(
            Nonce::assume_unique_for_key(dek_iv),
            Aad::from(dek_aad.as_bytes()),
            &mut wrapped_dek,
        )
        .map_err(|_| EnvelopeCryptoError::EncryptFailed)?;

    let data_key = LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, dek.expose_secret())
            .map_err(|_| EnvelopeCryptoError::EncryptFailed)?,
    );
    let data_aad = format!("data:{aad}");
    let mut ciphertext = plaintext.as_bytes().to_vec();
    let data_tag = data_key
        .seal_in_place_separate_tag(
            Nonce::assume_unique_for_key(data_iv),
            Aad::from(data_aad.as_bytes()),
            &mut ciphertext,
        )
        .map_err(|_| EnvelopeCryptoError::EncryptFailed)?;

    let envelope = EnvelopePayload {
        v: 1,
        alg: "aes-256-gcm".to_owned(),
        wrapped_dek: URL_SAFE_NO_PAD.encode(&wrapped_dek),
        dek_iv: URL_SAFE_NO_PAD.encode(dek_iv),
        dek_tag: URL_SAFE_NO_PAD.encode(dek_tag.as_ref()),
        ciphertext: URL_SAFE_NO_PAD.encode(&ciphertext),
        iv: URL_SAFE_NO_PAD.encode(data_iv),
        tag: URL_SAFE_NO_PAD.encode(data_tag.as_ref()),
    };
    serde_json::to_string(&envelope).map_err(EnvelopeCryptoError::InvalidEnvelope)
}

/// Decrypts an envelope-encrypted secret. Fails closed on tampering, wrong key, or wrong AAD.
pub(crate) fn open_envelope(
    envelope_json: &str,
    master_key: &SecretKey32,
    aad: &str,
) -> Result<SecretString, EnvelopeCryptoError> {
    let parsed: EnvelopePayload =
        serde_json::from_str(envelope_json).map_err(EnvelopeCryptoError::InvalidEnvelope)?;
    if parsed.v != 1 || parsed.alg != "aes-256-gcm" {
        return Err(EnvelopeCryptoError::UnsupportedEnvelope);
    }

    let dek_iv_bytes = URL_SAFE_NO_PAD
        .decode(parsed.dek_iv.as_bytes())
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    let dek_iv: [u8; IV_BYTES] = dek_iv_bytes
        .try_into()
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    let mut wrapped_dek_and_tag = URL_SAFE_NO_PAD
        .decode(parsed.wrapped_dek.as_bytes())
        .map(Zeroizing::new)
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    let dek_tag = URL_SAFE_NO_PAD
        .decode(parsed.dek_tag.as_bytes())
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    if dek_tag.len() != TAG_BYTES {
        return Err(EnvelopeCryptoError::DecryptFailed);
    }
    wrapped_dek_and_tag.extend_from_slice(&dek_tag);

    let kek = LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, master_key.expose_secret())
            .map_err(|_| EnvelopeCryptoError::DecryptFailed)?,
    );
    let dek_aad = format!("dek:{aad}");
    let dek_slice = kek
        .open_in_place(
            Nonce::assume_unique_for_key(dek_iv),
            Aad::from(dek_aad.as_bytes()),
            wrapped_dek_and_tag.as_mut_slice(),
        )
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    let dek = SecretKey32::try_from(&*dek_slice).map_err(|_| EnvelopeCryptoError::DecryptFailed)?;

    let data_iv_bytes = URL_SAFE_NO_PAD
        .decode(parsed.iv.as_bytes())
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    let data_iv: [u8; IV_BYTES] = data_iv_bytes
        .try_into()
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    let mut ciphertext_and_tag = URL_SAFE_NO_PAD
        .decode(parsed.ciphertext.as_bytes())
        .map(Zeroizing::new)
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    let data_tag = URL_SAFE_NO_PAD
        .decode(parsed.tag.as_bytes())
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;
    if data_tag.len() != TAG_BYTES {
        return Err(EnvelopeCryptoError::DecryptFailed);
    }
    ciphertext_and_tag.extend_from_slice(&data_tag);

    let data_key = LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, dek.expose_secret())
            .map_err(|_| EnvelopeCryptoError::DecryptFailed)?,
    );
    let data_aad = format!("data:{aad}");
    let plaintext = data_key
        .open_in_place(
            Nonce::assume_unique_for_key(data_iv),
            Aad::from(data_aad.as_bytes()),
            ciphertext_and_tag.as_mut_slice(),
        )
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)?;

    std::str::from_utf8(plaintext)
        .map(|text| SecretString::new(text.to_owned()))
        .map_err(|_| EnvelopeCryptoError::DecryptFailed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn master_key_and_envelope_roundtrip_fail_closed_on_wrong_aad_or_tamper() {
        let dir = std::env::temp_dir().join(format!("sigo-model-crypto-{}", Uuid::new_v4()));
        let key1 = load_or_create_master_key(&dir).unwrap();
        let key2 = load_or_create_master_key(&dir).unwrap();
        assert_eq!(key1.expose_secret(), key2.expose_secret());

        #[cfg(unix)]
        {
            let mode = fs::metadata(dir.join(MASTER_KEY_FILENAME))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let aad = credential_aad(&"env-1".parse().unwrap(), &"cred_abc".parse().unwrap());
        assert_eq!(aad, "sigo:model-credential:v1:env-1:cred_abc");
        let secret = "sk-ant-test-secret-value-9988";
        let sealed = seal_envelope(secret, &key1, &aad).unwrap();
        assert!(!sealed.contains(secret));

        let opened = open_envelope(&sealed, &key1, &aad).unwrap();
        assert_eq!(opened.expose_secret(), secret);

        // Wrong AAD must fail closed.
        assert!(open_envelope(&sealed, &key1, "wrong-aad").is_err());

        // Empty string (keyless custom endpoint) roundtrips cleanly.
        let empty_sealed = seal_envelope("", &key1, &aad).unwrap();
        assert_eq!(
            open_envelope(&empty_sealed, &key1, &aad)
                .unwrap()
                .expose_secret(),
            ""
        );

        // Tampered ciphertext must fail closed.
        let mut tampered: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        *tampered.get_mut("ciphertext").unwrap() = serde_json::Value::String("AAAA".to_owned());
        assert!(open_envelope(&tampered.to_string(), &key1, &aad).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
