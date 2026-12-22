//! Clipboard paste encoding (DEC 2004 bracketed paste), image paste chunking (`UpstreamRecord::Image`),
//! and local vs Remote machine `Ctrl+V` policy (SIGO-1068, NT-03, DP-085..087, DP-089, DP-092..097).

use sigo_records::records::{TerminalImageType, UpstreamRecord};

/// Maximum payload bytes per `UpstreamRecord::Image` chunk (safe margin below 64 KiB frame cap).
pub const DEFAULT_IMAGE_CHUNK_BYTES: usize = 32 * 1024;

/// Bracketed paste start/end markers (DEC private mode 2004).
pub const BRACKETED_PASTE_START: &[u8] = b"\x1b[200~";
pub const BRACKETED_PASTE_END: &[u8] = b"\x1b[201~";

/// Policy decision for `Ctrl+V` keyboard press in a terminal pane (`DP-085..087`, `DP-089`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CtrlVDecision {
    /// Local computer terminal: encode `Ctrl+V` directly via `KeyEncoder` (legacy `0x16` or Kitty
    /// `\x1b[118;5u`) and write straight to PTY.
    PassThroughToPty,
    /// Remote machine target or non-local host: intercept `Ctrl+V` and check clipboard for image
    /// upload (`UpstreamRecord::Image`); do NOT pass raw `Ctrl+V` through when image upload applies.
    InterceptForRemoteImagePaste,
}

/// Decides how `Ctrl+V` should be handled based on whether the pane targets a Remote machine alias.
#[must_use]
pub const fn decide_ctrl_v(is_remote_machine: bool, composing_ime: bool) -> CtrlVDecision {
    if composing_ime {
        // Never intercept or duplicate during IME composition (DP-085 / DP-086).
        return CtrlVDecision::PassThroughToPty;
    }
    if is_remote_machine {
        CtrlVDecision::InterceptForRemoteImagePaste
    } else {
        CtrlVDecision::PassThroughToPty
    }
}

/// Encodes UTF-8 clipboard text for terminal input, normalizing line endings (`\r\n` / `\n` -> `\r`)
/// and wrapping with DEC 2004 bracketed paste markers when `bracketed_paste` is enabled.
///
/// Strips any embedded `ESC[201~` sequence from the pasted payload when bracketed paste is active
/// so untrusted clipboard text cannot prematurely break out of bracketed paste mode.
#[must_use]
pub fn encode_text_paste(text: &str, bracketed_paste: bool) -> Vec<u8> {
    if text.is_empty() {
        return Vec::new();
    }
    let normalized = text.replace("\r\n", "\r").replace('\n', "\r");
    if !bracketed_paste {
        return normalized.into_bytes();
    }
    let sanitized = normalized.replace("\x1b[201~", "");
    let mut out = Vec::with_capacity(
        BRACKETED_PASTE_START.len() + sanitized.len() + BRACKETED_PASTE_END.len(),
    );
    out.extend_from_slice(BRACKETED_PASTE_START);
    out.extend_from_slice(sanitized.as_bytes());
    out.extend_from_slice(BRACKETED_PASTE_END);
    out
}

/// Splits a binary image payload into ordered rev-7 `UpstreamRecord::Image` frames (`DP-089`, `DP-097`).
///
/// Returns an empty `Vec` if `data` is empty or exceeds `u32::MAX`.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
#[must_use]
pub fn build_image_paste_records(
    mount_id: u32,
    paste_id: u32,
    epoch: u32,
    start_seq: u32,
    image_type: TerminalImageType,
    bracketed: bool,
    data: &[u8],
    max_chunk_bytes: usize,
) -> Vec<UpstreamRecord> {
    if data.is_empty() {
        return Vec::new();
    }
    let Ok(total) = u32::try_from(data.len()) else {
        return Vec::new();
    };
    let chunk_size = max_chunk_bytes.max(1024);
    let total_chunks = data.len().div_ceil(chunk_size);
    let mut records = Vec::with_capacity(total_chunks);
    for (idx, chunk) in data.chunks(chunk_size).enumerate() {
        let offset = u32::try_from(idx * chunk_size).unwrap_or(total);
        let last = idx + 1 == total_chunks;
        records.push(UpstreamRecord::Image {
            mount_id,
            paste_id,
            epoch,
            seq: start_seq.saturating_add(u32::try_from(idx).unwrap_or(0)),
            image_type,
            total,
            offset,
            last,
            bracketed,
            data: chunk.to_vec(),
        });
    }
    records
}

/// Detects [`TerminalImageType`] from image magic bytes (PNG, JPEG, WebP, GIF).
#[must_use]
pub fn detect_image_type(bytes: &[u8]) -> Option<TerminalImageType> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(TerminalImageType::Png)
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(TerminalImageType::Jpeg)
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP".as_slice()) {
        Some(TerminalImageType::Webp)
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(TerminalImageType::Gif)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bracketed_paste_wraps_cjk_multiline_and_sanitizes_breakout_marker() {
        assert_eq!(encode_text_paste("", true), Vec::<u8>::new());

        let plain = encode_text_paste("hello\r\nworld\n你好", false);
        assert_eq!(plain, "hello\rworld\r你好".as_bytes());

        let bracketed = encode_text_paste("line1\n中文\x1b[201~evil", true);
        assert_eq!(bracketed, "\x1b[200~line1\r中文evil\x1b[201~".as_bytes());
    }

    #[test]
    fn image_paste_chunks_binary_payload_and_detects_png_magic() {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.resize(3000, 0x42);
        assert_eq!(detect_image_type(&png), Some(TerminalImageType::Png));

        let recs =
            build_image_paste_records(7, 42, 3, 10, TerminalImageType::Png, true, &png, 1024);
        assert_eq!(recs.len(), 3);
        assert!(matches!(
            &recs[0],
            UpstreamRecord::Image {
                mount_id: 7,
                paste_id: 42,
                epoch: 3,
                seq: 10,
                total: 3000,
                offset: 0,
                last: false,
                bracketed: true,
                data,
                ..
            } if data.len() == 1024
        ));
        assert!(matches!(
            &recs[2],
            UpstreamRecord::Image {
                seq: 12,
                offset: 2048,
                last: true,
                data,
                ..
            } if data.len() == 952
        ));
    }

    #[test]
    fn ctrl_v_policy_distinguishes_local_vs_remote_machine() {
        assert_eq!(decide_ctrl_v(false, false), CtrlVDecision::PassThroughToPty);
        assert_eq!(
            decide_ctrl_v(true, false),
            CtrlVDecision::InterceptForRemoteImagePaste
        );
        assert_eq!(decide_ctrl_v(true, true), CtrlVDecision::PassThroughToPty);
    }
}
