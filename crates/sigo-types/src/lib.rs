//! Pure domain primitives shared by every Sigo crate (Layer 0a, ADR-0079 section 3).
//!
//! Only primitives that cross at least two workspace crates belong here. This crate performs no
//! I/O and depends on no async runtime, SQLite, or Protobuf crate.

use std::pin::Pin;

pub mod attachment;
pub mod catalog;
#[cfg(feature = "serde")]
pub mod delivery;
pub mod error;
#[cfg(feature = "host-health")]
pub mod host_health;
pub mod id;
pub mod image;
#[cfg(feature = "serde")]
pub mod page_address;
#[cfg(feature = "serde")]
pub mod palette;
pub mod patch;
pub mod peer;
pub mod report_command;
pub mod reveal;
pub mod secret;
pub mod space_name;
pub mod sync;
#[cfg(feature = "test-support")]
#[expect(clippy::print_stderr, reason = "tests report an ignored setting")]
pub mod test_support;
pub mod time;
#[cfg(feature = "serde")]
pub mod tool_args;
#[cfg(feature = "update-lines")]
pub mod update_lines;
pub mod version;
#[cfg(feature = "words")]
pub mod words;

/// Safe wrapper for logging terminal payload metadata without ever exposing terminal bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RedactedTerminalPayload(pub usize);

impl std::fmt::Display for RedactedTerminalPayload {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "<redacted {} bytes>", self.0)
    }
}

/// Encodes each byte as two lowercase hexadecimal digits, including leading zeros.
#[must_use]
pub fn hex_lower(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Sendable future returned by object-safe async ports (ADR-0107 section 7).
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Runs a signed update for one Host, optionally using its verified listening port.
pub type RemoteUpdateCallback = std::sync::Arc<
    dyn Fn(Option<u16>) -> BoxFuture<'static, Result<(), Box<dyn std::error::Error + Send + Sync>>>
        + Send
        + Sync,
>;

/// Failure to acquire the cross-process lock for the Host daemon registration.
#[derive(Debug, thiserror::Error)]
pub enum RegistrationLockError {
    #[error("Could not open daemon registration lock: {0}")]
    Open(#[source] Box<dyn std::error::Error + Send + Sync>),
    #[error("Could not lock the Host daemon registration. Wait for the other operation to finish.")]
    Acquire(#[source] Box<dyn std::error::Error + Send + Sync>),
}
