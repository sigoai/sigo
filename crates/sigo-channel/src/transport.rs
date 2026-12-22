use std::time::Duration;
use tokio::time::Instant;

use crate::carrier::{CarrierReceiver, CarrierSender};
use crate::crypto::CryptoProvider;
use crate::error::{HandshakeError, MuxError};
use crate::limits::{MAX_RECORDS_PER_KEY, REKEY_INTERVAL, TAG_SIZE};
use crate::noise::CipherState;

/// First initiator transport record authenticating receipt of Flight 2.
pub const AUTH_ACK: u8 = 0x00;

/// Transport record marking a direction key rotation.
pub const REKEY: u8 = 0x01;

/// Rekey scheduling configuration for a Noise transport direction.
#[derive(Debug, Clone, Copy)]
pub struct RekeyConfig {
    pub rekey_after_frames: usize,
    pub rekey_interval: Duration,
}

impl Default for RekeyConfig {
    fn default() -> Self {
        Self {
            rekey_after_frames: MAX_RECORDS_PER_KEY,
            rekey_interval: REKEY_INTERVAL,
        }
    }
}

impl RekeyConfig {
    pub fn with_frames(rekey_after_frames: usize) -> Result<Self, HandshakeError> {
        let cfg = Self {
            rekey_after_frames,
            rekey_interval: REKEY_INTERVAL,
        };
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn validate(&self) -> Result<(), HandshakeError> {
        if self.rekey_after_frames < 1 || self.rekey_after_frames > MAX_RECORDS_PER_KEY {
            return Err(HandshakeError::InvalidRekeyThreshold);
        }
        Ok(())
    }
}

/// Outbound half of an encrypted Noise transport.
pub struct NoiseSender<P: CryptoProvider> {
    cipher: CipherState<P>,
    sent: usize,
    last_rotation: Instant,
    config: RekeyConfig,
    frame_size: usize,
}

impl<P: CryptoProvider> NoiseSender<P> {
    pub fn new(cipher: CipherState<P>, carrier_limit: usize, config: RekeyConfig) -> Self {
        Self {
            cipher,
            sent: 0,
            last_rotation: Instant::now(),
            config,
            frame_size: carrier_limit.saturating_sub(TAG_SIZE),
        }
    }

    pub fn frame_size(&self) -> usize {
        self.frame_size
    }

    /// Rotates the outbound key if record count or key age threshold has been reached.
    pub async fn rotate_if_due(&mut self, tx: &mut dyn CarrierSender) -> Result<bool, MuxError> {
        let count_due = self.sent >= self.config.rekey_after_frames;
        let age_due = self.sent > 0 && self.last_rotation.elapsed() >= self.config.rekey_interval;
        if !count_due && !age_due {
            return Ok(false);
        }
        let encrypted = self.cipher.seal(&[REKEY], &[])?;
        tx.send(encrypted).await?;
        self.cipher.rekey()?;
        self.sent = 0;
        self.last_rotation = Instant::now();
        Ok(true)
    }

    /// Encrypts and transmits one application record.
    pub async fn send(
        &mut self,
        tx: &mut dyn CarrierSender,
        plaintext: &[u8],
    ) -> Result<(), MuxError> {
        let encrypted = self.cipher.seal(plaintext, &[])?;
        tx.send(encrypted).await?;
        self.sent = self.sent.saturating_add(1);
        Ok(())
    }
}

/// Inbound half of an encrypted Noise transport.
pub struct NoiseReceiver<P: CryptoProvider> {
    cipher: CipherState<P>,
    received: usize,
}

impl<P: CryptoProvider> NoiseReceiver<P> {
    pub fn new(cipher: CipherState<P>) -> Self {
        Self {
            cipher,
            received: 0,
        }
    }

    /// Reads and decrypts the next application record, transparently applying authenticated REKEY records.
    pub async fn next(&mut self, rx: &mut dyn CarrierReceiver) -> Result<Vec<u8>, MuxError> {
        loop {
            let ciphertext = rx.recv().await?;
            let plaintext = self.cipher.open(&ciphertext, &[])?;
            if plaintext.first() == Some(&REKEY) {
                if plaintext.len() != 1 || self.received == 0 {
                    return Err(HandshakeError::InvalidRekey.into());
                }
                self.cipher.rekey()?;
                self.received = 0;
            } else {
                if self.received >= MAX_RECORDS_PER_KEY {
                    return Err(HandshakeError::RekeyLimitExceeded.into());
                }
                self.received = self.received.saturating_add(1);
                return Ok(plaintext);
            }
        }
    }
}

/// Unified transport sender supporting both Noise-encrypted and Local plaintext sessions.
pub enum TransportSender<P: CryptoProvider> {
    Noise(NoiseSender<P>),
    Plaintext { frame_size: usize },
}

impl<P: CryptoProvider> TransportSender<P> {
    pub fn frame_size(&self) -> usize {
        match self {
            Self::Noise(s) => s.frame_size(),
            Self::Plaintext { frame_size } => *frame_size,
        }
    }

    pub async fn rotate_if_due(&mut self, tx: &mut dyn CarrierSender) -> Result<bool, MuxError> {
        match self {
            Self::Noise(s) => s.rotate_if_due(tx).await,
            Self::Plaintext { .. } => Ok(false),
        }
    }

    pub async fn send(
        &mut self,
        tx: &mut dyn CarrierSender,
        plaintext: Vec<u8>,
    ) -> Result<(), MuxError> {
        match self {
            Self::Noise(s) => s.send(tx, &plaintext).await,
            Self::Plaintext { .. } => tx.send(plaintext).await,
        }
    }
}

/// Unified transport receiver supporting both Noise-encrypted and Local plaintext sessions.
pub enum TransportReceiver<P: CryptoProvider> {
    Noise(NoiseReceiver<P>),
    Plaintext,
}

impl<P: CryptoProvider> TransportReceiver<P> {
    pub async fn next(&mut self, rx: &mut dyn CarrierReceiver) -> Result<Vec<u8>, MuxError> {
        match self {
            Self::Noise(r) => r.next(rx).await,
            Self::Plaintext => rx.recv().await,
        }
    }
}
