use std::sync::Arc;

use sigo_types::id::EnvironmentId;
use sigo_types::secret::{SecretBytes, SecretKey32};

use crate::crypto::CryptoProvider;
use crate::error::HandshakeError;
use crate::limits::{CHANNEL_VERSION, MAX_ENVIRONMENT_ID_LEN, MAX_NOISE_SEQUENCE, POINT_SIZE};

const NOISE_PROTOCOL_NAME: &[u8] = b"Noise_NK_P256_AESGCM_SHA256";
const PROLOGUE_PREFIX: &[u8] = b"Sigo secure channel";
const DEVICE_PROOF_PREFIX: &[u8] = b"Sigo secure channel device proof";
const REKEY_NONCE: [u8; 12] = [
    0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];

/// Validates a non-empty printable ASCII protocol identifier (`0x21..=0x7e`).
pub fn read_ascii(bytes: &[u8]) -> Result<String, HandshakeError> {
    if bytes.is_empty() || bytes.iter().any(|&b| !(0x21..=0x7e).contains(&b)) {
        return Err(HandshakeError::InvalidIdentifier);
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| HandshakeError::InvalidIdentifier)
}

/// Encodes a printable ASCII identifier with a 1-byte length prefix (`ascii8`).
pub fn encode_ascii8(text: &str, max_len: usize) -> Result<Vec<u8>, HandshakeError> {
    let bytes = text.as_bytes();
    if bytes.is_empty() || bytes.len() > max_len || bytes.len() > u8::MAX as usize {
        return Err(HandshakeError::InvalidIdentifier);
    }
    if bytes.iter().any(|&b| !(0x21..=0x7e).contains(&b)) {
        return Err(HandshakeError::InvalidIdentifier);
    }
    let mut out = Vec::with_capacity(crate::numeric::capacity(&[1, bytes.len()]));
    out.push(u8::try_from(bytes.len()).map_err(|_| HandshakeError::InvalidIdentifier)?);
    out.extend_from_slice(bytes);
    Ok(out)
}

fn sequence_nonce(sequence: u64) -> [u8; 12] {
    let mut iv = [0u8; 12];
    iv[4..12].copy_from_slice(&sequence.to_be_bytes());
    iv
}

/// Stateful AES-256-GCM Noise cipher with monotonic sequence counter and Noise `Rekey()`.
pub struct CipherState<P: CryptoProvider> {
    provider: Arc<P>,
    key: SecretKey32,
    sequence: u64,
}

impl<P: CryptoProvider> CipherState<P> {
    pub fn new(provider: Arc<P>, key: SecretKey32) -> Self {
        Self {
            provider,
            key,
            sequence: 0,
        }
    }

    pub fn sequence(&self) -> u64 {
        self.sequence
    }

    pub fn seal(&mut self, plaintext: &[u8], aad: &[u8]) -> Result<Vec<u8>, HandshakeError> {
        if self.sequence >= MAX_NOISE_SEQUENCE {
            return Err(HandshakeError::CounterExhausted);
        }
        let nonce = sequence_nonce(self.sequence);
        let encrypted =
            self.provider
                .aes_256_gcm_seal(self.key.expose_secret(), &nonce, aad, plaintext)?;
        self.sequence = self
            .sequence
            .checked_add(1)
            .ok_or(HandshakeError::CounterExhausted)?;
        Ok(encrypted)
    }

    pub fn open(&mut self, ciphertext: &[u8], aad: &[u8]) -> Result<Vec<u8>, HandshakeError> {
        if self.sequence >= MAX_NOISE_SEQUENCE {
            return Err(HandshakeError::CounterExhausted);
        }
        let nonce = sequence_nonce(self.sequence);
        let decrypted =
            self.provider
                .aes_256_gcm_open(self.key.expose_secret(), &nonce, aad, ciphertext)?;
        self.sequence = self
            .sequence
            .checked_add(1)
            .ok_or(HandshakeError::CounterExhausted)?;
        Ok(decrypted)
    }

    /// Applies Noise `Rekey()` without resetting the message sequence counter.
    pub fn rekey(&mut self) -> Result<(), HandshakeError> {
        let zeros = [0u8; 32];
        let material = SecretBytes::new(self.provider.aes_256_gcm_seal(
            self.key.expose_secret(),
            &REKEY_NONCE,
            &[],
            &zeros,
        )?);
        self.key = material
            .expose_secret()
            .get(..32)
            .and_then(|key| SecretKey32::try_from(key).ok())
            .ok_or_else(|| HandshakeError::Crypto("rekey material too short".into()))?;
        Ok(())
    }
}

/// Symmetric Noise_NK_P256_AESGCM_SHA256 handshake state.
pub struct HandshakeState<P: CryptoProvider> {
    provider: Arc<P>,
    cipher: Option<CipherState<P>>,
    chaining_key: SecretKey32,
    hash: [u8; 32],
}

impl<P: CryptoProvider> HandshakeState<P> {
    pub fn create(
        provider: Arc<P>,
        environment_id: &EnvironmentId,
        responder_static: &[u8; POINT_SIZE],
    ) -> Result<Self, HandshakeError> {
        // Noise section 5.2: a protocol name no longer than HASHLEN is zero-padded to HASHLEN.
        const _: () = assert!(NOISE_PROTOCOL_NAME.len() <= 32);
        let mut initial = [0u8; 32];
        for (dst, src) in initial.iter_mut().zip(NOISE_PROTOCOL_NAME) {
            *dst = *src;
        }
        let mut state = Self {
            provider,
            cipher: None,
            chaining_key: SecretKey32::new(initial),
            hash: initial,
        };
        let env_ascii = encode_ascii8(environment_id.as_str(), MAX_ENVIRONMENT_ID_LEN)?;
        let version = CHANNEL_VERSION.to_be_bytes();
        let mut prologue = Vec::with_capacity(crate::numeric::capacity(&[
            PROLOGUE_PREFIX.len(),
            3,
            env_ascii.len(),
        ]));
        prologue.extend_from_slice(PROLOGUE_PREFIX);
        prologue.push(0x00);
        prologue.extend_from_slice(&version);
        prologue.extend_from_slice(&env_ascii);
        state.mix_hash(&prologue);
        state.mix_hash(responder_static);
        Ok(state)
    }

    pub fn mix_hash(&mut self, bytes: &[u8]) {
        self.hash = self.provider.sha256(&[&self.hash, bytes]);
    }

    pub fn mix_key(&mut self, shared_secret: &[u8]) -> Result<(), HandshakeError> {
        let (ck, key) = self
            .provider
            .hkdf_sha256_64(self.chaining_key.expose_secret(), shared_secret)?;
        self.chaining_key = ck;
        self.cipher = Some(CipherState::new(Arc::clone(&self.provider), key));
        Ok(())
    }

    /// Builds the device proof message signed in Flight 1 (`h` must be captured before EncryptAndHash).
    pub fn signature_input(&self, device_key: &[u8], intent: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(crate::numeric::capacity(&[
            DEVICE_PROOF_PREFIX.len(),
            1,
            32,
            device_key.len(),
            intent.len(),
        ]));
        out.extend_from_slice(DEVICE_PROOF_PREFIX);
        out.push(0x00);
        out.extend_from_slice(&self.hash);
        out.extend_from_slice(device_key);
        out.extend_from_slice(intent);
        out
    }

    pub fn encrypt_and_hash(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, HandshakeError> {
        let cipher = self
            .cipher
            .as_mut()
            .ok_or_else(|| HandshakeError::Crypto("handshake cipher not initialized".into()))?;
        let encrypted = cipher.seal(plaintext, &self.hash)?;
        self.mix_hash(&encrypted);
        Ok(encrypted)
    }

    pub fn decrypt_and_hash(&mut self, ciphertext: &[u8]) -> Result<Vec<u8>, HandshakeError> {
        let cipher = self
            .cipher
            .as_mut()
            .ok_or_else(|| HandshakeError::Crypto("handshake cipher not initialized".into()))?;
        let decrypted = cipher.open(ciphertext, &self.hash)?;
        self.mix_hash(ciphertext);
        Ok(decrypted)
    }

    /// Splits the handshake into `(initiator_to_responder, responder_to_initiator)` transport ciphers.
    pub fn split(self) -> Result<(CipherState<P>, CipherState<P>), HandshakeError> {
        let (forward_key, reverse_key) = self
            .provider
            .hkdf_sha256_64(self.chaining_key.expose_secret(), &[])?;
        Ok((
            CipherState::new(Arc::clone(&self.provider), forward_key),
            CipherState::new(self.provider, reverse_key),
        ))
    }
}
