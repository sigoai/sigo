use std::io::{Read, Write};

use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;

use crate::error::MuxError;
use crate::limits::COMPRESSION_THRESHOLD;

/// Compresses `source` using raw RFC 1951 DEFLATE (no zlib/gzip header).
/// Returns `Some(compressed)` only when `source.len() >= 1024` and the compressed output
/// is strictly smaller than `source`; otherwise returns `None` (caller sends uncompressed).
pub fn try_compress_message(source: &[u8]) -> Option<Vec<u8>> {
    if source.len() < COMPRESSION_THRESHOLD {
        return None;
    }
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(source).ok()?;
    let compressed = encoder.finish().ok()?;
    if compressed.len() < source.len() {
        Some(compressed)
    } else {
        None
    }
}

/// Decompresses a raw RFC 1951 DEFLATE stream, capping output at `expected_len + 1` bytes
/// to prevent decompression bombs and requiring exact match to `expected_len`.
pub fn decompress_message(wire: &[u8], expected_len: usize) -> Result<Vec<u8>, MuxError> {
    let decoder = DeflateDecoder::new(wire);
    let mut limited = decoder.take((expected_len as u64).saturating_add(1));
    let mut out = Vec::with_capacity(expected_len);
    limited
        .read_to_end(&mut out)
        .map_err(|_| MuxError::InvalidDecompressedSize)?;
    if out.len() != expected_len {
        return Err(MuxError::InvalidDecompressedSize);
    }
    Ok(out)
}
