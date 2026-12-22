use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::agreement::{self, ECDH_P256, PrivateKey, UnparsedPublicKey as AgreementPublicKey};
use aws_lc_rs::digest::{Context, SHA256};
use aws_lc_rs::hkdf::{HKDF_SHA256, KeyType, Salt};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{
    ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair,
    UnparsedPublicKey as SignaturePublicKey,
};
use sigo_types::secret::SecretKey32;
use zeroize::Zeroizing;

use crate::device_signature::{is_low_s_device_signature, normalize_device_signature};
use crate::error::HandshakeError;
use crate::limits::{DEVICE_SIGNATURE_SIZE, POINT_SIZE};

/// Validated uncompressed SEC1 P-256 public key point (`0x04 || X(32) || Y(32)`).
pub fn validate_p256_point(bytes: &[u8]) -> Result<[u8; POINT_SIZE], HandshakeError> {
    match <[u8; POINT_SIZE]>::try_from(bytes) {
        Ok(point) if point.first() == Some(&0x04) => Ok(point),
        _ => Err(HandshakeError::InvalidPoint),
    }
}

/// Splits a validated leading P-256 point off `bytes`, returning the point and the remainder.
pub fn split_p256_point(bytes: &[u8]) -> Result<([u8; POINT_SIZE], &[u8]), HandshakeError> {
    let (point, rest) = bytes
        .split_first_chunk::<POINT_SIZE>()
        .ok_or(HandshakeError::InvalidPoint)?;
    Ok((validate_p256_point(point)?, rest))
}

/// Cryptographic backend abstraction isolating Noise NK and device proof primitives
/// from the concrete implementation (`aws-lc-rs` in production, deterministic fixtures in tests).
pub trait CryptoProvider: Send + Sync {
    type EphemeralKey: Send;

    /// Generates an ephemeral P-256 ECDH key pair, returning `(secret, uncompressed_sec1_point)`.
    fn generate_ephemeral_p256(
        &self,
    ) -> Result<(Self::EphemeralKey, [u8; POINT_SIZE]), HandshakeError>;

    /// Computes the 32-byte raw P-256 ECDH shared secret from an ephemeral secret and peer point.
    fn ecdh_p256_ephemeral(
        &self,
        secret: &Self::EphemeralKey,
        peer_public: &[u8; POINT_SIZE],
    ) -> Result<SecretKey32, HandshakeError>;

    /// Computes the 32-byte raw P-256 ECDH shared secret from a static 32-byte scalar and peer point.
    fn ecdh_p256_static(
        &self,
        static_scalar: &[u8; 32],
        peer_public: &[u8; POINT_SIZE],
    ) -> Result<SecretKey32, HandshakeError>;

    /// Derives the 65-byte uncompressed SEC1 public point for a 32-byte P-256 private scalar.
    fn public_point_from_scalar(
        &self,
        scalar: &[u8; 32],
    ) -> Result<[u8; POINT_SIZE], HandshakeError>;

    /// Computes SHA-256 over the concatenation of `parts`.
    fn sha256(&self, parts: &[&[u8]]) -> [u8; 32];

    /// Computes Noise HKDF-SHA-256 with empty `info`, returning `(chaining_key, cipher_key)`.
    fn hkdf_sha256_64(
        &self,
        salt: &[u8; 32],
        ikm: &[u8],
    ) -> Result<(SecretKey32, SecretKey32), HandshakeError>;

    /// Encrypts `plaintext` with AES-256-GCM using `key`, 12-byte `nonce`, and `aad`.
    fn aes_256_gcm_seal(
        &self,
        key: &[u8; 32],
        nonce: &[u8; 12],
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<Vec<u8>, HandshakeError>;

    /// Decrypts `ciphertext` (including trailing 16-byte tag) with AES-256-GCM.
    fn aes_256_gcm_open(
        &self,
        key: &[u8; 32],
        nonce: &[u8; 12],
        aad: &[u8],
        ciphertext: &[u8],
    ) -> Result<Vec<u8>, HandshakeError>;

    /// Verifies an ECDSA P-256 SHA-256 device signature.
    ///
    /// Strictly accepts ONLY 64-byte IEEE P1363 low-S signatures (`1 <= r < n && 1 <= s <= n/2`).
    fn verify_ecdsa_p256_low_s(
        &self,
        public_point: &[u8; POINT_SIZE],
        message: &[u8],
        signature: &[u8],
    ) -> Result<(), HandshakeError>;

    /// Signs `message` with ECDSA P-256 SHA-256 using a 32-byte scalar and returns canonical low-S P1363.
    fn sign_ecdsa_p256_low_s(
        &self,
        private_scalar: &[u8; 32],
        message: &[u8],
    ) -> Result<[u8; DEVICE_SIGNATURE_SIZE], HandshakeError>;
}

/// Device signing key interface used by the Noise NK initiator.
pub trait DeviceSigner: Send + Sync {
    /// Returns the uncompressed 65-byte SEC1 P-256 ECDSA public key.
    fn public_key(&self) -> [u8; POINT_SIZE];

    /// Signs `message` with ECDSA-P256-SHA256 and returns a 64-byte IEEE P1363 signature.
    /// The handshake layer always normalizes to low-S before transmission.
    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, HandshakeError>;
}

/// Production `CryptoProvider` backed by `aws-lc-rs`.
#[derive(Debug, Default, Clone, Copy)]
pub struct AwsLcCryptoProvider;

struct HkdfOutput64;

impl KeyType for HkdfOutput64 {
    fn len(&self) -> usize {
        64
    }
}

/// Wraps a raw 32-byte P-256 scalar into RFC 5915 SEC1 ECPrivateKey DER for `aws-lc-rs`.
fn p256_scalar_to_sec1_der(scalar: &[u8; 32]) -> Zeroizing<[u8; 51]> {
    // SEQUENCE (0x31 = 49 bytes):
    //   INTEGER 1: 02 01 01
    //   OCTET STRING (32 bytes): 04 20 <scalar>
    //   [0] OID prime256v1 (1.2.840.10045.3.1.7): a0 0a 06 08 2a 86 48 ce 3d 03 01 07
    const PREFIX: [u8; 7] = [0x30, 0x31, 0x02, 0x01, 0x01, 0x04, 0x20];
    const SUFFIX: [u8; 12] = [
        0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07,
    ];
    const _: () = assert!(PREFIX.len() + 32 + SUFFIX.len() == 51);
    let mut der = Zeroizing::new([0u8; 51]);
    let source = PREFIX.iter().chain(scalar).chain(&SUFFIX);
    for (dst, src) in der.iter_mut().zip(source) {
        *dst = *src;
    }
    der
}

impl CryptoProvider for AwsLcCryptoProvider {
    type EphemeralKey = PrivateKey;

    fn generate_ephemeral_p256(
        &self,
    ) -> Result<(Self::EphemeralKey, [u8; POINT_SIZE]), HandshakeError> {
        let private = PrivateKey::generate(&ECDH_P256)
            .map_err(|_| HandshakeError::Crypto("failed to generate P-256 ephemeral key".into()))?;
        let public = private
            .compute_public_key()
            .map_err(|_| HandshakeError::Crypto("failed to compute ephemeral public key".into()))?;
        let point = validate_p256_point(public.as_ref())?;
        Ok((private, point))
    }

    fn ecdh_p256_ephemeral(
        &self,
        secret: &Self::EphemeralKey,
        peer_public: &[u8; POINT_SIZE],
    ) -> Result<SecretKey32, HandshakeError> {
        validate_p256_point(peer_public)?;
        let peer = AgreementPublicKey::new(&ECDH_P256, peer_public);
        agreement::agree(secret, peer, HandshakeError::InvalidPoint, |shared| {
            SecretKey32::try_from(shared)
                .map_err(|_| HandshakeError::Crypto("unexpected ECDH shared secret length".into()))
        })
    }

    fn ecdh_p256_static(
        &self,
        static_scalar: &[u8; 32],
        peer_public: &[u8; POINT_SIZE],
    ) -> Result<SecretKey32, HandshakeError> {
        validate_p256_point(peer_public)?;
        let private = PrivateKey::from_private_key(&ECDH_P256, static_scalar)
            .map_err(|_| HandshakeError::Crypto("invalid static P-256 private scalar".into()))?;
        let peer = AgreementPublicKey::new(&ECDH_P256, peer_public);
        agreement::agree(&private, peer, HandshakeError::InvalidPoint, |shared| {
            SecretKey32::try_from(shared)
                .map_err(|_| HandshakeError::Crypto("unexpected ECDH shared secret length".into()))
        })
    }

    fn public_point_from_scalar(
        &self,
        scalar: &[u8; 32],
    ) -> Result<[u8; POINT_SIZE], HandshakeError> {
        let private = PrivateKey::from_private_key(&ECDH_P256, scalar)
            .map_err(|_| HandshakeError::Crypto("invalid P-256 private scalar".into()))?;
        let public = private
            .compute_public_key()
            .map_err(|_| HandshakeError::Crypto("failed to compute P-256 public point".into()))?;
        validate_p256_point(public.as_ref())
    }

    fn sha256(&self, parts: &[&[u8]]) -> [u8; 32] {
        let mut ctx = Context::new(&SHA256);
        for part in parts {
            ctx.update(part);
        }
        let digest = ctx.finish();
        let mut out = [0u8; 32];
        out.copy_from_slice(digest.as_ref());
        out
    }

    fn hkdf_sha256_64(
        &self,
        salt: &[u8; 32],
        ikm: &[u8],
    ) -> Result<(SecretKey32, SecretKey32), HandshakeError> {
        let salt = Salt::new(HKDF_SHA256, salt);
        let prk = salt.extract(ikm);
        let okm = prk
            .expand(&[], HkdfOutput64)
            .map_err(|_| HandshakeError::Crypto("HKDF expand failed".into()))?;
        let mut raw = Zeroizing::new([0u8; 64]);
        okm.fill(raw.as_mut_slice())
            .map_err(|_| HandshakeError::Crypto("HKDF fill failed".into()))?;
        let wrong_length = || HandshakeError::Crypto("HKDF output has the wrong length".into());
        let (first, second) = raw.split_first_chunk::<32>().ok_or_else(wrong_length)?;
        let half = |bytes: &[u8]| SecretKey32::try_from(bytes).map_err(|_| wrong_length());
        Ok((half(first.as_slice())?, half(second)?))
    }

    fn aes_256_gcm_seal(
        &self,
        key: &[u8; 32],
        nonce: &[u8; 12],
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<Vec<u8>, HandshakeError> {
        let unbound = UnboundKey::new(&AES_256_GCM, key)
            .map_err(|_| HandshakeError::Crypto("invalid AES-256-GCM key".into()))?;
        let less_safe = LessSafeKey::new(unbound);
        let mut in_out = Vec::with_capacity(crate::numeric::capacity(&[plaintext.len(), 16]));
        in_out.extend_from_slice(plaintext);
        less_safe
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(*nonce),
                Aad::from(aad),
                &mut in_out,
            )
            .map_err(|_| HandshakeError::Crypto("AES-256-GCM seal failed".into()))?;
        Ok(in_out)
    }

    fn aes_256_gcm_open(
        &self,
        key: &[u8; 32],
        nonce: &[u8; 12],
        aad: &[u8],
        ciphertext: &[u8],
    ) -> Result<Vec<u8>, HandshakeError> {
        let unbound = UnboundKey::new(&AES_256_GCM, key)
            .map_err(|_| HandshakeError::Crypto("invalid AES-256-GCM key".into()))?;
        let less_safe = LessSafeKey::new(unbound);
        let mut in_out = ciphertext.to_vec();
        let plaintext = less_safe
            .open_in_place(
                Nonce::assume_unique_for_key(*nonce),
                Aad::from(aad),
                &mut in_out,
            )
            .map_err(|_| HandshakeError::DecryptFailed)?;
        Ok(plaintext.to_vec())
    }

    fn verify_ecdsa_p256_low_s(
        &self,
        public_point: &[u8; POINT_SIZE],
        message: &[u8],
        signature: &[u8],
    ) -> Result<(), HandshakeError> {
        validate_p256_point(public_point)?;
        // aws-lc-rs accepts both high-S and low-S ECDSA signatures; enforce strict low-S before verifying.
        if !is_low_s_device_signature(signature) {
            return Err(HandshakeError::InvalidDeviceProof);
        }
        let verifier = SignaturePublicKey::new(&ECDSA_P256_SHA256_FIXED, public_point);
        verifier
            .verify(message, signature)
            .map_err(|_| HandshakeError::InvalidDeviceProof)
    }

    fn sign_ecdsa_p256_low_s(
        &self,
        private_scalar: &[u8; 32],
        message: &[u8],
    ) -> Result<[u8; DEVICE_SIGNATURE_SIZE], HandshakeError> {
        let der = p256_scalar_to_sec1_der(private_scalar);
        let key_pair =
            EcdsaKeyPair::from_private_key_der(&ECDSA_P256_SHA256_FIXED_SIGNING, der.as_slice())
                .map_err(|_| HandshakeError::Crypto("invalid P-256 ECDSA private scalar".into()))?;
        let rng = SystemRandom::new();
        let sig = key_pair
            .sign(&rng, message)
            .map_err(|_| HandshakeError::Crypto("ECDSA P-256 sign failed".into()))?;
        normalize_device_signature(sig.as_ref())
            .map_err(|_| HandshakeError::Crypto("ECDSA P-256 produced invalid signature".into()))
    }
}

/// Production `DeviceSigner` backed by `aws-lc-rs` ECDSA P-256.
pub struct AwsLcDeviceSigner {
    key_pair: EcdsaKeyPair,
    public_key: [u8; POINT_SIZE],
}

impl AwsLcDeviceSigner {
    /// Generates a fresh random P-256 device signing key pair.
    pub fn generate() -> Result<Self, HandshakeError> {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng)
            .map_err(|_| HandshakeError::Crypto("failed to generate P-256 device key".into()))?;
        let key_pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref())
            .map_err(|_| {
            HandshakeError::Crypto("failed to parse generated P-256 device key".into())
        })?;
        let public_key = validate_p256_point(key_pair.public_key().as_ref())?;
        Ok(Self {
            key_pair,
            public_key,
        })
    }

    /// Loads a P-256 device signing key from a raw 32-byte big-endian private scalar.
    pub fn from_scalar(scalar: &[u8; 32]) -> Result<Self, HandshakeError> {
        let der = p256_scalar_to_sec1_der(scalar);
        let key_pair =
            EcdsaKeyPair::from_private_key_der(&ECDSA_P256_SHA256_FIXED_SIGNING, der.as_slice())
                .map_err(|_| HandshakeError::Crypto("invalid P-256 ECDSA scalar".into()))?;
        let public_key = validate_p256_point(key_pair.public_key().as_ref())?;
        Ok(Self {
            key_pair,
            public_key,
        })
    }
}

impl DeviceSigner for AwsLcDeviceSigner {
    fn public_key(&self) -> [u8; POINT_SIZE] {
        self.public_key
    }

    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, HandshakeError> {
        let rng = SystemRandom::new();
        let sig = self
            .key_pair
            .sign(&rng, message)
            .map_err(|_| HandshakeError::Crypto("ECDSA P-256 sign failed".into()))?;
        let normalized = normalize_device_signature(sig.as_ref())
            .map_err(|_| HandshakeError::Crypto("ECDSA P-256 produced invalid signature".into()))?;
        Ok(normalized.to_vec())
    }
}
