//! Magic-byte, NUL/binary, and SVG file classification (ADR-0038, SIGO-421).
//!
//! Never trusts file extensions alone: inspects leading magic bytes, NUL/control byte density,
//! and SVG root markup to classify files as `text`, `image`, or `binary`.

use sigo_protocol::files::v1::FilesFileKind;

/// Text files larger than 512 KiB return the first 2,000 lines plus total line count.
pub(crate) const FILES_TEXT_MAX_BYTES: u64 = 512 * 1024;
/// Line cap for oversized text files (> 512 KiB).
pub(crate) const FILES_TEXT_MAX_LINES: u64 = 2_000;
/// Maximum previewable image size (8 MiB, ADR-0038).
pub(crate) const FILES_IMAGE_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// Streaming payload chunk size (64 KiB, ADR-0038).
pub(crate) const FILES_CHUNK_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FileClassification {
    pub kind: FilesFileKind,
    pub mime: &'static str,
}

fn detect_magic_mime(sample: &[u8]) -> Option<&'static str> {
    if sample.len() >= 8 && sample[..8] == [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a] {
        return Some("image/png");
    }
    if sample.len() >= 3 && sample[..3] == [0xff, 0xd8, 0xff] {
        return Some("image/jpeg");
    }
    if sample.len() >= 6 && (&sample[..6] == b"GIF87a" || &sample[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if sample.len() >= 12 && &sample[..4] == b"RIFF" && &sample[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if sample.len() >= 5 && &sample[..5] == b"%PDF-" {
        return Some("application/pdf");
    }
    if sample.len() >= 4
        && (&sample[..4] == b"PK\x03\x04"
            || &sample[..4] == b"PK\x05\x06"
            || &sample[..4] == b"PK\x07\x08")
    {
        return Some("application/zip");
    }
    if sample.len() >= 2 && sample[..2] == [0x1f, 0x8b] {
        return Some("application/gzip");
    }
    if sample.len() >= 4 && sample[..4] == [0x7f, b'E', b'L', b'F'] {
        return Some("application/x-elf");
    }
    if sample.len() >= 4
        && (sample[..4] == [0xfe, 0xed, 0xfa, 0xce]
            || sample[..4] == [0xce, 0xfa, 0xed, 0xfe]
            || sample[..4] == [0xfe, 0xed, 0xfa, 0xcf]
            || sample[..4] == [0xcf, 0xfa, 0xed, 0xfe]
            || sample[..4] == [0xca, 0xfe, 0xba, 0xbe])
    {
        return Some("application/x-mach-binary");
    }
    if sample.len() >= 4 && sample[..4] == [0x00, b'a', b's', b'm'] {
        return Some("application/wasm");
    }
    if sample.len() >= 16 && &sample[..16] == b"SQLite format 3\0" {
        return Some("application/vnd.sqlite3");
    }
    if sample.len() >= 4
        && (sample[..4] == [0x49, 0x49, 0x2a, 0x00] || sample[..4] == [0x4d, 0x4d, 0x00, 0x2a])
    {
        return Some("image/tiff");
    }
    if sample.len() >= 4 && sample[..4] == [0x00, 0x00, 0x01, 0x00] {
        return Some("image/x-icon");
    }
    // Check for XML declaration (may still be SVG or plain XML text).
    let trimmed = sample.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(sample);
    if trimmed.len() >= 5 && trimmed[..5].eq_ignore_ascii_case(b"<?xml") {
        return Some("application/xml");
    }
    None
}

fn is_previewable_image_mime(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml"
    )
}

/// Heuristic matching `isbinaryfile`: detects NUL bytes and excessive non-text/control bytes
/// while permitting valid UTF-8 (including CJK/emoji) and UTF-16 BOM text.
fn is_binary_sample(sample: &[u8]) -> bool {
    if sample.is_empty() {
        return false;
    }
    let check_len = sample.len().min(512);
    let slice = &sample[..check_len];

    // UTF-16 BOM check (allow UTF-16 text files without falsely treating alternating NULs as binary).
    if slice.len() >= 2 && (slice[..2] == [0xff, 0xfe] || slice[..2] == [0xfe, 0xff]) {
        return false;
    }

    // Any NUL byte in the sniff window marks binary immediately.
    if sample.contains(&0) {
        return true;
    }

    // Count suspicious ASCII control characters (excluding \t, \n, \r, \x0c, \x1b).
    let mut suspicious = 0usize;
    let mut i = 0usize;
    while i < slice.len() {
        let b = slice[i];
        if b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r' | 0x0c | 0x1b) {
            suspicious += 1;
            i += 1;
            continue;
        }
        if b == 0x7f {
            suspicious += 1;
            i += 1;
            continue;
        }
        // Validate multi-byte UTF-8 sequences so CJK/Unicode text is never misclassified.
        if b >= 0x80 {
            let expected = if (b & 0xe0) == 0xc0 {
                2
            } else if (b & 0xf0) == 0xe0 {
                3
            } else if (b & 0xf8) == 0xf0 {
                4
            } else {
                suspicious += 1;
                i += 1;
                continue;
            };
            if i + expected <= slice.len() {
                if std::str::from_utf8(&slice[i..i + expected]).is_ok() {
                    i += expected;
                    continue;
                }
                suspicious += 1;
                i += 1;
                continue;
            }
            // Truncated UTF-8 sequence at end of 512-byte window: stop counting cleanly.
            break;
        }
        i += 1;
    }

    suspicious * 100 > slice.len() * 30
}

fn looks_like_svg(sample: &[u8]) -> bool {
    let text = String::from_utf8_lossy(sample);
    let mut cursor = text.strip_prefix('\u{feff}').unwrap_or(&text).trim_start();
    loop {
        if cursor.starts_with("<?") {
            if let Some(end) = cursor.find("?>") {
                cursor = cursor[end + 2..].trim_start();
                continue;
            }
        } else if cursor.starts_with("<!--") {
            if let Some(end) = cursor.find("-->") {
                cursor = cursor[end + 3..].trim_start();
                continue;
            }
        } else if cursor
            .as_bytes()
            .get(..9)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"<!doctype"))
        {
            let after = cursor.as_bytes().get(9).copied().unwrap_or(0);
            if !after.is_ascii_alphanumeric()
                && after != b'_'
                && let Some(end) = cursor.find('>')
            {
                cursor = cursor[end + 1..].trim_start();
                continue;
            }
        }
        break;
    }
    if !cursor
        .as_bytes()
        .get(..4)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"<svg"))
    {
        return false;
    }
    let next = cursor.as_bytes().get(4).copied().unwrap_or(0);
    if !(next.is_ascii_whitespace() || next == b'>' || next == b'/') {
        return false;
    }
    let lower = cursor.to_ascii_lowercase();
    lower.contains("http://www.w3.org/2000/svg")
        || lower.contains("viewbox=")
        || lower.contains("</svg>")
        || lower.contains("/>")
}

/// Classifies a file from its leading sniff bytes and total byte size.
pub(crate) fn classify_file_bytes(sample: &[u8], total_size: u64) -> FileClassification {
    if total_size == 0 || sample.is_empty() {
        return FileClassification {
            kind: FilesFileKind::Text,
            mime: "text/plain",
        };
    }

    let detected = detect_magic_mime(sample);
    if let Some(mime) = detected {
        if is_previewable_image_mime(mime) {
            return FileClassification {
                kind: if total_size <= FILES_IMAGE_MAX_BYTES {
                    FilesFileKind::Image
                } else {
                    FilesFileKind::Binary
                },
                mime,
            };
        }
        if mime != "application/xml" {
            return FileClassification {
                kind: FilesFileKind::Binary,
                mime,
            };
        }
    }

    if is_binary_sample(sample) {
        return FileClassification {
            kind: FilesFileKind::Binary,
            mime: detected.unwrap_or("application/octet-stream"),
        };
    }

    if looks_like_svg(sample) {
        return FileClassification {
            kind: if total_size <= FILES_IMAGE_MAX_BYTES {
                FilesFileKind::Image
            } else {
                FilesFileKind::Binary
            },
            mime: "image/svg+xml",
        };
    }

    FileClassification {
        kind: FilesFileKind::Text,
        mime: if detected == Some("application/xml") {
            "application/xml"
        } else {
            "text/plain"
        },
    }
}

/// Counts lines in a UTF-8 byte buffer using POSIX line semantics (trailing LF does not add an extra line).
pub(crate) fn count_text_lines(bytes: &[u8]) -> u64 {
    if bytes.is_empty() {
        return 0;
    }
    let newlines = bytes.iter().filter(|&&b| b == b'\n').count() as u64;
    if bytes.last() == Some(&b'\n') {
        newlines
    } else {
        newlines + 1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_magic_bytes_nul_svg_and_size_caps() {
        // Minimal PNG header
        let png = [
            0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
        ];
        assert_eq!(
            classify_file_bytes(&png, 1024),
            FileClassification {
                kind: FilesFileKind::Image,
                mime: "image/png"
            }
        );
        // Oversized image (> 8 MiB) degrades to binary metadata-only
        assert_eq!(
            classify_file_bytes(&png, FILES_IMAGE_MAX_BYTES + 1),
            FileClassification {
                kind: FilesFileKind::Binary,
                mime: "image/png"
            }
        );
        // NUL byte in .ts -> binary
        assert_eq!(
            classify_file_bytes(&[0x61, 0x00, 0x62, 0xff], 4).kind,
            FilesFileKind::Binary
        );
        // Fake PNG (plain text) -> text
        assert_eq!(
            classify_file_bytes(b"not really a png\nline two\n", 26),
            FileClassification {
                kind: FilesFileKind::Text,
                mime: "text/plain"
            }
        );
        // CJK UTF-8 text -> text
        let cjk = "# 中文标题\n这是测试内容\n".as_bytes();
        assert_eq!(
            classify_file_bytes(cjk, cjk.len() as u64),
            FileClassification {
                kind: FilesFileKind::Text,
                mime: "text/plain"
            }
        );
        // SVG -> image/svg+xml
        let svg = b"<?xml version=\"1.0\"?><!-- c --><svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 10 10\"/>";
        assert_eq!(
            classify_file_bytes(svg, svg.len() as u64),
            FileClassification {
                kind: FilesFileKind::Image,
                mime: "image/svg+xml"
            }
        );
    }

    #[test]
    fn counts_lines_with_posix_semantics() {
        assert_eq!(count_text_lines(b""), 0);
        assert_eq!(count_text_lines(b"one"), 1);
        assert_eq!(count_text_lines(b"one\n"), 1);
        assert_eq!(count_text_lines(b"one\ntwo"), 2);
        assert_eq!(count_text_lines(b"one\ntwo\n"), 2);
    }
}
