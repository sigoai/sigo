use std::fmt::Write as _;

use sha2::{Digest, Sha256};
use sigo_channel::limits::POINT_SIZE;
use sigo_types::id::DeviceId;

/// ASN.1 DER SubjectPublicKeyInfo header for an uncompressed 65-byte P-256 public point.
const P256_SPKI_HEADER: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// Computes the canonical 64-char hex device fingerprint matching TS `identifyChannelDevice`
/// (`SHA-256(SPKI_DER(point))`).
pub fn identify_channel_device(
    point: &[u8; POINT_SIZE],
) -> Result<DeviceId, sigo_types::id::IdError> {
    let mut spki = [0u8; 26 + POINT_SIZE];
    spki[..26].copy_from_slice(&P256_SPKI_HEADER);
    spki[26..].copy_from_slice(point);
    let digest = Sha256::digest(spki);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex.parse()
}
