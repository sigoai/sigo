//! ECDSA P-256 signing primitives for Environment links, channel key certificates,
//! `Sigo-Environment` HTTP headers, and Relay v2 challenge-proof handshakes.

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use aws_lc_rs::signature::{
    ECDSA_P256_SHA256_FIXED_SIGNING, ED25519, EcdsaKeyPair, KeyPair, UnparsedPublicKey,
};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_types::id::EnvironmentId;
use sigo_types::secret::SecretBytes;

use crate::error::{ServiceError, ServiceResult};

pub(crate) const ENVIRONMENT_REQUEST_SCHEME: &str = "Sigo-Environment";
pub const CHANNEL_KEY_PROTOCOL_VERSION: u32 = 2;
pub const CHANNEL_KEY_CERTIFICATE_LIFETIME_MS: i64 = 30 * 86_400_000;

/// P-256 curve order `n` (big-endian).
const P256_ORDER: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9, 0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
];

/// P-256 half-order `n >> 1` (big-endian).
const P256_HALF_ORDER: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xde, 0x73, 0x7d, 0x56, 0xd3, 0x8b, 0xcf, 0x42, 0x79, 0xdc, 0xe5, 0x61, 0x7e, 0x31, 0x92, 0xa8,
];

/// Normalizes a 64-byte IEEE P1363 P-256 signature to low-S form (`1 <= s <= n/2`).
pub fn normalize_p256_low_s(sig: &mut [u8; 64]) {
    let Some(s) = sig.last_chunk_mut::<32>() else {
        return;
    };
    if *s > P256_HALF_ORDER {
        let mut borrow = 0u8;
        for (s_byte, &order_byte) in s.iter_mut().zip(P256_ORDER.iter()).rev() {
            let (diff, under_rhs) = order_byte.overflowing_sub(*s_byte);
            let (diff, under_borrow) = diff.overflowing_sub(borrow);
            *s_byte = diff;
            borrow = u8::from(under_rhs || under_borrow);
        }
    }
}

/// P-256 ECDSA key pair representing an Environment identity.
pub struct EnvironmentSigner {
    key_pair: EcdsaKeyPair,
    pkcs8_der: SecretBytes,
    public_key_b64u: String,
    rng: SystemRandom,
}

impl std::fmt::Debug for EnvironmentSigner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EnvironmentSigner")
            .field("public_key_b64u", &self.public_key_b64u)
            .finish_non_exhaustive()
    }
}

impl EnvironmentSigner {
    pub fn generate() -> ServiceResult<Self> {
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng)
            .map_err(|err| ServiceError::crypto_failure("failed to generate P-256 keypair", err))?;
        Self::from_pkcs8(doc.as_ref())
    }

    pub fn from_pkcs8(pkcs8_der: &[u8]) -> ServiceResult<Self> {
        let key_pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8_der)
            .map_err(|err| ServiceError::crypto_failure("invalid P-256 PKCS#8 private key", err))?;
        let public_bytes = key_pair.public_key().as_ref();
        if public_bytes.len() != 65 || public_bytes.first() != Some(&0x04) {
            return Err(ServiceError::Crypto(
                "unexpected P-256 public key format".to_owned(),
            ));
        }
        let public_key_b64u = URL_SAFE_NO_PAD.encode(public_bytes);
        Ok(Self {
            key_pair,
            pkcs8_der: SecretBytes::new(pkcs8_der.to_vec()),
            public_key_b64u,
            rng: SystemRandom::new(),
        })
    }

    pub fn pkcs8_der(&self) -> &SecretBytes {
        &self.pkcs8_der
    }

    /// 65-byte uncompressed SEC1 public key point (`0x04 || X || Y`).
    pub fn public_key_bytes(&self) -> &[u8] {
        self.key_pair.public_key().as_ref()
    }

    /// 87-char unpadded base64url encoding of the uncompressed SEC1 P-256 public key.
    pub fn public_key_b64u(&self) -> &str {
        &self.public_key_b64u
    }

    /// Signs `message` with ECDSA P-256 SHA-256 and returns a 64-byte low-S IEEE P1363 signature.
    pub fn sign_raw(&self, message: &[u8]) -> ServiceResult<[u8; 64]> {
        let sig = self
            .key_pair
            .sign(&self.rng, message)
            .map_err(|err| ServiceError::crypto_failure("ECDSA signing failed", err))?;
        let mut raw: [u8; 64] = sig.as_ref().try_into().map_err(|err| {
            ServiceError::crypto_failure("unexpected ECDSA signature length", err)
        })?;
        normalize_p256_low_s(&mut raw);
        Ok(raw)
    }

    /// Signs `message` and returns an 86-char unpadded base64url IEEE P1363 low-S signature.
    pub fn sign_b64u(&self, message: &[u8]) -> ServiceResult<String> {
        Ok(URL_SAFE_NO_PAD.encode(self.sign_raw(message)?))
    }

    /// Returns a JWK representation of this P-256 public key (usable as a device key in tests/grants).
    pub fn public_jwk(&self) -> DeviceKeyJwk {
        let raw = self.public_key_bytes();
        DeviceKeyJwk {
            kty: "EC".to_owned(),
            crv: "P-256".to_owned(),
            // `from_pkcs8` accepts only 65-byte uncompressed SEC1 points (`0x04 || x || y`).
            x: URL_SAFE_NO_PAD.encode(raw.get(1..33).unwrap_or_default()),
            y: URL_SAFE_NO_PAD.encode(raw.get(33..65).unwrap_or_default()),
        }
    }
}

/// P-256 EC public key JWK sent to `POST /v1/account/environments/:id/grant`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceKeyJwk {
    pub kty: String,
    pub crv: String,
    pub x: String,
    pub y: String,
}

impl DeviceKeyJwk {
    /// RFC 7638 JWK thumbprint (`cnf.jkt` in BootstrapGrant JWTs).
    pub fn thumbprint_b64u(&self) -> String {
        let canonical = format!(
            "{{\"crv\":\"{}\",\"kty\":\"{}\",\"x\":\"{}\",\"y\":\"{}\"}}",
            self.crv, self.kty, self.x, self.y
        );
        let digest = Sha256::digest(canonical.as_bytes());
        URL_SAFE_NO_PAD.encode(digest)
    }
}

/// Signed static ECDH channel key certificate (`ChannelKeyCertificate`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelKeyCertificate {
    pub environment_id: EnvironmentId,
    pub protocol_version: u32,
    pub public_key: String,
    pub not_after: i64,
    pub signature: String,
}

impl ChannelKeyCertificate {
    pub fn sign(
        identity: &EnvironmentSigner,
        environment_id: &EnvironmentId,
        channel_public_key_b64u: &str,
        not_after: i64,
    ) -> ServiceResult<Self> {
        let message = channel_key_certificate_message(
            environment_id,
            CHANNEL_KEY_PROTOCOL_VERSION,
            channel_public_key_b64u,
            not_after,
        );
        let signature = identity.sign_b64u(message.as_bytes())?;
        Ok(Self {
            environment_id: environment_id.to_owned(),
            protocol_version: CHANNEL_KEY_PROTOCOL_VERSION,
            public_key: channel_public_key_b64u.to_owned(),
            not_after,
            signature,
        })
    }
}

pub fn channel_key_certificate_message(
    environment_id: &EnvironmentId,
    protocol_version: u32,
    public_key: &str,
    not_after: i64,
) -> String {
    format!(
        "Sigo channel key certificate\0{environment_id}\0{protocol_version}\0{public_key}\0{not_after}"
    )
}

pub(crate) fn environment_request_message(
    method: &str,
    path: &str,
    timestamp_ms: i64,
    body_digest_b64u: &str,
) -> String {
    format!("Sigo environment request v1\0{method}\0{path}\0{timestamp_ms}\0{body_digest_b64u}")
}

pub(crate) fn format_environment_auth_header(
    signer: &EnvironmentSigner,
    method: &str,
    path: &str,
    body: &[u8],
    timestamp_ms: i64,
) -> ServiceResult<String> {
    format_environment_auth_digest(
        signer,
        method,
        path,
        Sha256::digest(body).into(),
        timestamp_ms,
    )
}

pub(crate) fn format_environment_auth_digest(
    signer: &EnvironmentSigner,
    method: &str,
    path: &str,
    digest: [u8; 32],
    timestamp_ms: i64,
) -> ServiceResult<String> {
    let digest = URL_SAFE_NO_PAD.encode(digest);
    let msg = environment_request_message(method, path, timestamp_ms, &digest);
    let sig = signer.sign_b64u(msg.as_bytes())?;
    Ok(format!("{ENVIRONMENT_REQUEST_SCHEME} {timestamp_ms}.{sig}"))
}

pub(crate) fn host_daemon_challenge_message(
    environment_id: &EnvironmentId,
    nonce: &str,
    standby: bool,
) -> String {
    let audience = if standby { "host-standby" } else { "host" };
    format!("Sigo relay v2 {audience}\0{environment_id}\0{nonce}")
}

/// Generates 32 cryptographically random bytes encoded as unpadded base64url (43 chars).
pub fn random_token_b64u() -> Result<String, ServiceError> {
    let rng = SystemRandom::new();
    let mut buf = [0u8; 32];
    rng.fill(&mut buf)
        .map_err(|err| ServiceError::crypto_failure("CSPRNG failure", err))?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

/// Verifies an Ed25519 signature (`signature_b64u`) over `message` using a raw 32-byte
/// Ed25519 public key (`public_key_b64u`, unpadded base64url).
pub fn verify_ed25519_b64u(public_key_b64u: &str, message: &[u8], signature_b64u: &str) -> bool {
    let Ok(pub_bytes) = URL_SAFE_NO_PAD.decode(public_key_b64u) else {
        return false;
    };
    if pub_bytes.len() != 32 {
        return false;
    }
    let Ok(sig_bytes) = URL_SAFE_NO_PAD.decode(signature_b64u) else {
        return false;
    };
    if sig_bytes.len() != 64 {
        return false;
    }
    UnparsedPublicKey::new(&ED25519, &pub_bytes)
        .verify(message, &sig_bytes)
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_signs_and_formats_environment_messages() {
        let signer = EnvironmentSigner::generate().unwrap();
        assert_eq!(signer.public_key_b64u().len(), 87);
        assert!(signer.public_key_b64u().starts_with('B'));

        let restored = EnvironmentSigner::from_pkcs8(signer.pkcs8_der().expose_secret()).unwrap();
        assert_eq!(restored.public_key_b64u(), signer.public_key_b64u());

        let sig = signer.sign_raw(b"hello").unwrap();
        assert!(&sig[32..64] <= P256_HALF_ORDER.as_slice());

        let header =
            format_environment_auth_header(&signer, "POST", "/v1/push/env-1", b"{}", 1_700_000_000)
                .unwrap();
        assert!(header.starts_with("Sigo-Environment 1700000000."));
        let sig_part = header.split('.').nth(1).unwrap();
        assert_eq!(sig_part.len(), 86);

        let jwk = signer.public_jwk();
        assert_eq!(jwk.kty, "EC");
        assert_eq!(jwk.crv, "P-256");
        assert_eq!(jwk.x.len(), 43);
        assert_eq!(jwk.y.len(), 43);
        assert_eq!(jwk.thumbprint_b64u().len(), 43);
    }

    #[test]
    fn normalizes_high_s_to_low_s() {
        let mut sig = [0u8; 64];
        // Set s = P256_ORDER - 1 (high-S); normalized s must be 1.
        sig[32..64].copy_from_slice(&P256_ORDER);
        sig[63] -= 1;
        normalize_p256_low_s(&mut sig);
        let mut expected = [0u8; 32];
        expected[31] = 1;
        assert_eq!(&sig[32..64], &expected);
    }
}
