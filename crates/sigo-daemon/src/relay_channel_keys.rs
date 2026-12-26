//! Restore the active Relay channel keys from the Environment store on demand.

use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sigo_channel::crypto::{AwsLcCryptoProvider, CryptoProvider};
use sigo_channel::error::HandshakeError;
use sigo_channel::handshake::StaticEnvironmentKey;
use sigo_channel::limits::POINT_SIZE;
use sigo_service_client::signing::{ChannelKeyCertificate, EnvironmentSigner};
use sigo_types::id::EnvironmentId;
use sigo_types::secret::SecretKey32;

use sigo_environment_store::{EnvironmentStore, EnvironmentStoreError};

/// Loaded static P-256 channel key pair and its Environment-signed certificate.
#[derive(Debug, Clone)]
pub(crate) struct EnvironmentChannelKey {
    pub(crate) static_key: StaticEnvironmentKey,
    pub(crate) certificate: ChannelKeyCertificate,
}

/// Active current (and optional previous) certified channel keys for Noise NK responder termination.
#[derive(Debug, Clone)]
pub(crate) struct ChannelKeySet {
    pub(crate) current: EnvironmentChannelKey,
    pub(crate) previous: Option<EnvironmentChannelKey>,
}

/// Why this Computer's channel keys could not be loaded or rotated.
#[derive(Debug, thiserror::Error)]
pub(crate) enum ChannelKeyError {
    #[error(transparent)]
    Store(#[from] EnvironmentStoreError),

    /// The stored private key is not a P-256 PKCS#8 document.
    #[error("{0}")]
    Pkcs8(&'static str),

    #[error("invalid channel key base64url: {0}")]
    PublicKeyEncoding(#[source] base64::DecodeError),

    #[error("channel public key must be 65 bytes")]
    PublicKeyLength,

    #[error("failed to derive channel public key: {0}")]
    DerivePublicKey(#[source] HandshakeError),

    #[error("channel private scalar does not match certificate public key")]
    KeyMismatch,
}

/// Extracts the 32-byte big-endian P-256 private scalar from RFC 5958 PKCS#8 DER
/// (compatible with both `aws-lc-rs` and Node WebCrypto PKCS#8 exports).
fn extract_p256_scalar_from_pkcs8(pkcs8_der: &[u8]) -> Result<SecretKey32, ChannelKeyError> {
    let (tag, outer, rest) = read_der_tlv(pkcs8_der)?;
    if tag != 0x30 || !rest.is_empty() {
        return Err(ChannelKeyError::Pkcs8(
            "PKCS#8 outer structure must be a DER SEQUENCE",
        ));
    }
    // version INTEGER (0)
    let (v_tag, _v_val, after_ver) = read_der_tlv(outer)?;
    if v_tag != 0x02 {
        return Err(ChannelKeyError::Pkcs8("PKCS#8 missing version INTEGER"));
    }
    // privateKeyAlgorithm SEQUENCE
    let (alg_tag, _alg_val, after_alg) = read_der_tlv(after_ver)?;
    if alg_tag != 0x30 {
        return Err(ChannelKeyError::Pkcs8(
            "PKCS#8 missing AlgorithmIdentifier SEQUENCE",
        ));
    }
    // privateKey OCTET STRING (wrapping RFC 5915 ECPrivateKey SEQUENCE)
    let (pk_tag, pk_val, _trailing) = read_der_tlv(after_alg)?;
    if pk_tag != 0x04 {
        return Err(ChannelKeyError::Pkcs8(
            "PKCS#8 missing privateKey OCTET STRING",
        ));
    }
    let (ec_tag, ec_inner, _) = read_der_tlv(pk_val)?;
    if ec_tag != 0x30 {
        return Err(ChannelKeyError::Pkcs8(
            "ECPrivateKey must be a DER SEQUENCE",
        ));
    }
    // ECPrivateKey.version INTEGER (1)
    let (ec_ver_tag, _ec_ver, after_ec_ver) = read_der_tlv(ec_inner)?;
    if ec_ver_tag != 0x02 {
        return Err(ChannelKeyError::Pkcs8(
            "ECPrivateKey missing version INTEGER",
        ));
    }
    // ECPrivateKey.privateKey OCTET STRING (up to 32 bytes, left-padded if leading zero stripped)
    let (scalar_tag, scalar_bytes, _) = read_der_tlv(after_ec_ver)?;
    if scalar_tag != 0x04 || scalar_bytes.is_empty() || scalar_bytes.len() > 32 {
        return Err(ChannelKeyError::Pkcs8(
            "ECPrivateKey scalar must be a 1..=32-byte OCTET STRING",
        ));
    }
    SecretKey32::try_init(|scalar| {
        // Left-pad: the checks above bound `scalar_bytes` to 1..=32 bytes.
        let start = scalar.len().saturating_sub(scalar_bytes.len());
        for (slot, &byte) in scalar.iter_mut().skip(start).zip(scalar_bytes) {
            *slot = byte;
        }
        Ok(())
    })
}

fn read_der_tlv(input: &[u8]) -> Result<(u8, &[u8], &[u8]), ChannelKeyError> {
    let (&tag, rest) = input
        .split_first()
        .ok_or(ChannelKeyError::Pkcs8("truncated DER tag"))?;
    let (&first_len, rest) = rest
        .split_first()
        .ok_or(ChannelKeyError::Pkcs8("truncated DER length"))?;
    let (len, rest) = if first_len < 0x80 {
        (usize::from(first_len), rest)
    } else {
        let num_bytes = usize::from(first_len & 0x7f);
        let unsupported = ChannelKeyError::Pkcs8("unsupported DER length encoding");
        if num_bytes == 0 || num_bytes > 4 {
            return Err(unsupported);
        }
        let (len_bytes, rest) = rest.split_at_checked(num_bytes).ok_or(unsupported)?;
        let mut len = 0usize;
        for &b in len_bytes {
            len = (len << 8) | usize::from(b);
        }
        (len, rest)
    };
    let (value, rest) = rest
        .split_at_checked(len)
        .ok_or(ChannelKeyError::Pkcs8("truncated DER value"))?;
    Ok((tag, value, rest))
}

fn restore_channel_key(
    environment_id: &EnvironmentId,
    secret_pkcs8: &[u8],
    certificate: ChannelKeyCertificate,
) -> Result<EnvironmentChannelKey, ChannelKeyError> {
    let decoded = URL_SAFE_NO_PAD
        .decode(&certificate.public_key)
        .map_err(ChannelKeyError::PublicKeyEncoding)?;
    let public_key: [u8; POINT_SIZE] = decoded
        .try_into()
        .map_err(|_| ChannelKeyError::PublicKeyLength)?;
    let private_scalar = extract_p256_scalar_from_pkcs8(secret_pkcs8)?;
    let derived_pub = AwsLcCryptoProvider
        .public_point_from_scalar(private_scalar.expose_secret())
        .map_err(ChannelKeyError::DerivePublicKey)?;
    if derived_pub != public_key {
        return Err(ChannelKeyError::KeyMismatch);
    }
    Ok(EnvironmentChannelKey {
        static_key: StaticEnvironmentKey {
            environment_id: environment_id.clone(),
            public_key,
            private_scalar,
        },
        certificate,
    })
}

/// Loads (and rotates if missing or expiring within 24 hours) the `[current, previous]`
/// static channel keys from `environment.sqlite`.
pub(crate) async fn load_or_rotate_channel_keys(
    state_dir: &Path,
    environment_id: &EnvironmentId,
    identity: &EnvironmentSigner,
) -> Result<ChannelKeySet, ChannelKeyError> {
    let pair = EnvironmentStore::new(state_dir)
        .load_or_rotate_channel_keys(environment_id, identity)
        .await?;
    let current = restore_channel_key(
        environment_id,
        pair.current.secret.expose_secret(),
        pair.current.certificate,
    )?;
    let previous = pair.previous.and_then(|row| {
        restore_channel_key(environment_id, row.secret.expose_secret(), row.certificate).ok()
    });
    Ok(ChannelKeySet { current, previous })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_p256_scalar_from_pkcs8_and_derives_matching_point() {
        let signer = EnvironmentSigner::generate().unwrap();
        let scalar = extract_p256_scalar_from_pkcs8(signer.pkcs8_der().expose_secret()).unwrap();
        let derived = AwsLcCryptoProvider
            .public_point_from_scalar(scalar.expose_secret())
            .unwrap();
        assert_eq!(derived.as_slice(), signer.public_key_bytes());
    }
}
