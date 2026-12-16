use std::collections::HashMap;
use thiserror::Error;

/// Error returned when validating, normalizing, or converting an ECDSA P-256 device signature.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum DeviceSignatureError {
    #[error("Invalid device signature: invalid_encoding.")]
    InvalidEncoding,
    #[error("Invalid device signature: invalid_length.")]
    InvalidLength,
    #[error("Invalid device signature: out_of_range.")]
    OutOfRange,
}

impl DeviceSignatureError {
    /// Language-neutral golden vector error code.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidEncoding => "invalid_encoding",
            Self::InvalidLength => "invalid_length",
            Self::OutOfRange => "out_of_range",
        }
    }
}

/// Error returned during Noise NK handshake or transport record processing.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum HandshakeError {
    #[error("Noise AEAD decryption failed.")]
    DecryptFailed,
    #[error("Invalid Noise flight length.")]
    InvalidFlightLength,
    #[error("Invalid P-256 point.")]
    InvalidPoint,
    #[error("Invalid device proof.")]
    InvalidDeviceProof,
    #[error("Device admission rejected.")]
    DeviceRejected,
    #[error("Invalid certified key preface.")]
    InvalidCertifiedKeyPreface,
    #[error("The channel requires a refreshed Environment key certificate.")]
    ChannelKeyRefresh(Vec<u8>),
    #[error("Early intent is too large.")]
    EarlyIntentTooLarge,
    #[error("Invalid early intent length.")]
    InvalidEarlyIntent,
    #[error("Invalid Noise rekey record.")]
    InvalidRekey,
    #[error("Noise peer exceeded its rekey limit.")]
    RekeyLimitExceeded,
    #[error("Invalid rekey threshold.")]
    InvalidRekeyThreshold,
    #[error("Invalid protocol identifier.")]
    InvalidIdentifier,
    #[error("Noise reply payload is too large.")]
    ReplyTooLarge,
    #[error("Invalid replacement certificate length.")]
    InvalidCertificateLength,
    #[error("Invalid device signature length.")]
    InvalidDeviceSignatureLength,
    #[error("Noise message counter exhausted.")]
    CounterExhausted,
    #[error("Secure channel handshake timed out.")]
    Timeout,
    #[error("Carrier closed: {0}")]
    CarrierClosed(String),
    #[error("Cryptographic operation failed: {0}")]
    Crypto(String),
}

impl HandshakeError {
    /// Language-neutral golden vector error code when applicable.
    pub fn code(&self) -> &'static str {
        match self {
            Self::DecryptFailed => "decrypt_failed",
            Self::InvalidFlightLength => "invalid_flight_length",
            Self::InvalidPoint => "invalid_point",
            Self::InvalidDeviceProof => "invalid_device_proof",
            Self::DeviceRejected => "device_rejected",
            Self::InvalidCertifiedKeyPreface => "invalid_certified_key_preface",
            Self::ChannelKeyRefresh(_) => "channel_key_refresh",
            Self::EarlyIntentTooLarge => "early_intent_too_large",
            Self::InvalidEarlyIntent => "invalid_early_intent",
            Self::InvalidRekey => "invalid_rekey",
            Self::RekeyLimitExceeded => "rekey_limit_exceeded",
            Self::InvalidRekeyThreshold => "invalid_rekey_threshold",
            Self::InvalidIdentifier => "invalid_identifier",
            Self::ReplyTooLarge => "reply_too_large",
            Self::InvalidCertificateLength => "invalid_certificate_length",
            Self::InvalidDeviceSignatureLength => "invalid_device_signature_length",
            Self::CounterExhausted => "counter_exhausted",
            Self::Timeout => "timeout",
            Self::CarrierClosed(_) => "carrier_closed",
            Self::Crypto(_) => "crypto_error",
        }
    }
}

/// Error returned by the multiplexer session or stream operations.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum MuxError {
    #[error("Invalid mux frame.")]
    InvalidFrame,
    #[error("Invalid stream ID.")]
    InvalidStreamId,
    #[error("Invalid or excessive peer stream IDs.")]
    InvalidPeerStreamId,
    #[error("Invalid stream OPEN frame.")]
    InvalidOpen,
    #[error("Frame references an unopened stream.")]
    UnopenedStream,
    #[error("Invalid stream credit.")]
    InvalidCredit,
    #[error("Stream credit exceeds the window or is out of order.")]
    CreditOutOfOrder,
    #[error("Invalid stream DATA.")]
    InvalidData,
    #[error("Invalid stream message lengths.")]
    InvalidMessageLengths,
    #[error("Stream message length mismatch.")]
    MessageLengthMismatch,
    #[error("Invalid stream CLOSE.")]
    InvalidClose,
    #[error("Invalid stream RESET.")]
    InvalidReset,
    #[error("Invalid decompressed message size.")]
    InvalidDecompressedSize,
    #[error("Session stream limit exceeded.")]
    StreamLimitExceeded,
    #[error("Session message buffer limit exceeded.")]
    BufferLimitExceeded,
    #[error("Excessive stream control frames.")]
    ControlQueueOverflow,
    #[error("Stream cannot accept this message.")]
    StreamCannotSend,
    #[error("Stream reset.")]
    StreamReset,
    #[error("Secure channel authentication timed out.")]
    AuthenticationTimeout,
    #[error("Expected secure channel authentication acknowledgement.")]
    ExpectedAuthAck,
    #[error("Secure channel heartbeat timed out.")]
    HeartbeatTimeout,
    #[error("Invalid carrier frame length.")]
    InvalidCarrierFrame,
    #[error("Session closed: {0}")]
    SessionClosed(String),
    #[error(transparent)]
    Transport(#[from] HandshakeError),
}

impl MuxError {
    /// Language-neutral golden vector error code.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidFrame => "invalid_frame",
            Self::InvalidStreamId => "invalid_stream_id",
            Self::InvalidPeerStreamId => "invalid_peer_stream_id",
            Self::InvalidOpen => "invalid_open",
            Self::UnopenedStream => "unopened_stream",
            Self::InvalidCredit => "invalid_credit",
            Self::CreditOutOfOrder => "credit_out_of_order",
            Self::InvalidData => "invalid_data",
            Self::InvalidMessageLengths => "invalid_message_lengths",
            Self::MessageLengthMismatch => "message_length_mismatch",
            Self::InvalidClose => "invalid_close",
            Self::InvalidReset => "invalid_reset",
            Self::InvalidDecompressedSize => "invalid_decompressed_size",
            Self::StreamLimitExceeded => "stream_limit_exceeded",
            Self::BufferLimitExceeded => "buffer_limit_exceeded",
            Self::ControlQueueOverflow => "control_queue_overflow",
            Self::StreamCannotSend => "stream_cannot_send",
            Self::StreamReset => "stream_reset",
            Self::AuthenticationTimeout => "authentication_timeout",
            Self::ExpectedAuthAck => "expected_auth_ack",
            Self::HeartbeatTimeout => "heartbeat_timeout",
            Self::InvalidCarrierFrame => "invalid_carrier_frame",
            Self::SessionClosed(_) => "session_closed",
            Self::Transport(err) => err.code(),
        }
    }
}

/// Error returned by ADR-0072 RPC calls over mux streams.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum RpcError {
    #[error("RPC failed with status {status:?} ({domain_code}): {message}")]
    Status {
        status: i32,
        domain_code: String,
        message: String,
        details: HashMap<String, String>,
    },
    #[error("RPC call cancelled.")]
    Cancelled,
    #[error("RPC deadline exceeded.")]
    DeadlineExceeded,
    #[error("RPC protocol error: {0}")]
    Protocol(String),
    #[error(transparent)]
    Mux(#[from] MuxError),
}
