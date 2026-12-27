//! Stable digest used for local socket names and cache keys.

use sha2::{Digest, Sha256};

/// Returns the lowercase SHA-256 digest of the input bytes.
#[must_use]
pub fn sha256_hex(bytes: &[u8]) -> String {
    sigo_types::hex_lower(&Sha256::digest(bytes))
}
