use std::time::Duration;

/// Secure channel wire protocol version (PROTOCOL.md).
pub const CHANNEL_VERSION: u16 = 2;

/// Uncompressed SEC1 P-256 point length (0x04 || X(32) || Y(32)).
pub const POINT_SIZE: usize = 65;

/// AES-256-GCM authentication tag length.
pub const TAG_SIZE: usize = 16;

/// IEEE P1363 ECDSA P-256 signature length (r || s).
pub const DEVICE_SIGNATURE_SIZE: usize = 64;

/// Absolute carrier frame size limit in bytes.
pub const MAX_SECURE_CHANNEL_FRAME: usize = 64 * 1024;

/// Maximum plaintext payload length in Noise Flight 1 and Flight 2.
pub const MAX_HANDSHAKE_PAYLOAD: usize = 2048;

/// Maximum early intent payload length in Flight 1.
pub const MAX_EARLY_PAYLOAD: usize = 1024;

/// Maximum environment ID length in ASCII bytes.
pub const MAX_ENVIRONMENT_ID_LEN: usize = 255;

/// Maximum early operation name length in ASCII bytes.
pub const MAX_EARLY_OPERATION_LEN: usize = 63;

/// Maximum certified key replacement certificate length.
pub const MAX_CERTIFICATE_BYTES: usize = 1024;

/// Certified key preface tag byte (Host daemon carrier profile).
pub const CERTIFIED_KEY_PREFACE: u8 = 0x02;

/// Handshake and authentication acknowledgement timeout.
pub const AUTHENTICATION_TIMEOUT: Duration = Duration::from_secs(10);

/// Heartbeat probe interval for live Secure channel sessions.
pub const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);

/// Dead-peer timeout when no heartbeat reply or inbound activity arrives.
pub const HEARTBEAT_DEAD_TIMEOUT: Duration = Duration::from_secs(30);

/// Maximum application transport records per key before rotation is required.
pub const MAX_RECORDS_PER_KEY: usize = 4096;

/// Maximum key age before outbound rotation when at least one record was sent.
pub const REKEY_INTERVAL: Duration = Duration::from_secs(60 * 60);

/// Maximum Noise transport sequence counter (exclusive, matching JS Number.MAX_SAFE_INTEGER + 1).
pub const MAX_NOISE_SEQUENCE: u64 = 1u64 << 53;

/// Maximum mux OPEN metadata length.
pub const MAX_STREAM_METADATA: usize = 1024;

/// Maximum single mux message length (64 MiB).
pub const MAX_STREAM_MESSAGE: usize = 64 * 1024 * 1024;

/// Maximum total bytes reserved across all active incoming/outgoing messages (128 MiB).
pub const MAX_BUFFERED_BYTES: usize = 128 * 1024 * 1024;

/// Maximum concurrent open streams per session.
pub const MAX_STREAMS: usize = 128;

/// Mux header size: [type: u8][stream_id: u32 BE].
pub const MUX_HEADER_SIZE: usize = 5;

/// Scheduling quantum per DATA frame (16 KiB).
pub const SCHEDULING_QUANTUM: usize = 16 * 1024;

/// Initial per-stream flow control credit window (256 KiB).
pub const CREDIT_WINDOW: usize = 256 * 1024;

/// Threshold at which receiver sends partial credit mid-message (128 KiB).
pub const CREDIT_THRESHOLD: usize = CREDIT_WINDOW / 2;

/// Minimum plaintext message size eligible for raw DEFLATE compression.
pub const COMPRESSION_THRESHOLD: usize = 1024;
