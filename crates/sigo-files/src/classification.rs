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
    const MAGIC: &[(&[u8], &str)] = &[
        (
            &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a],
            "image/png",
        ),
        (&[0xff, 0xd8, 0xff], "image/jpeg"),
        (b"GIF87a", "image/gif"),
        (b"GIF89a", "image/gif"),
        (b"%PDF-", "application/pdf"),
        (b"PK\x03\x04", "application/zip"),
        (b"PK\x05\x06", "application/zip"),
        (b"PK\x07\x08", "application/zip"),
        (&[0x1f, 0x8b], "application/gzip"),
        (&[0x7f, b'E', b'L', b'F'], "application/x-elf"),
        (&[0xfe, 0xed, 0xfa, 0xce], "application/x-mach-binary"),
        (&[0xce, 0xfa, 0xed, 0xfe], "application/x-mach-binary"),
        (&[0xfe, 0xed, 0xfa, 0xcf], "application/x-mach-binary"),
        (&[0xcf, 0xfa, 0xed, 0xfe], "application/x-mach-binary"),
        (&[0xca, 0xfe, 0xba, 0xbe], "application/x-mach-binary"),
        (&[0x00, b'a', b's', b'm'], "application/wasm"),
        (b"SQLite format 3\0", "application/vnd.sqlite3"),
        (&[0x49, 0x49, 0x2a, 0x00], "image/tiff"),
        (&[0x4d, 0x4d, 0x00, 0x2a], "image/tiff"),
        (&[0x00, 0x00, 0x01, 0x00], "image/x-icon"),
    ];
    if let Some(&(_, mime)) = MAGIC.iter().find(|(prefix, _)| sample.starts_with(prefix)) {
        return Some(mime);
    }
    // WebP is `RIFF<size: u32>WEBP`; no prefix above starts with `RIFF`.
    if sample.starts_with(b"RIFF") && sample.get(8..12) == Some(b"WEBP".as_slice()) {
        return Some("image/webp");
    }
    // Check for XML declaration (may still be SVG or plain XML text).
    let trimmed = sample.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(sample);
    if trimmed
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"<?xml"))
    {
        return Some("application/xml");
    }
    None
}

/// The first `max` bytes of `bytes`, or all of them when there are fewer.
pub(crate) fn byte_prefix(bytes: &[u8], max: usize) -> &[u8] {
    bytes.get(..max).unwrap_or(bytes)
}

fn is_previewable_image_mime(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml"
    )
}

/// Heuristic matching `isbinaryfile`: detects NUL bytes and excessive non-text/control bytes
/// while permitting valid UTF-8 (including CJK/emoji) and UTF-16 BOM text.
#[expect(
    clippy::arithmetic_side_effects,
    reason = "every index and count is bounded by the sniff window length, far below usize::MAX / 100"
)]
fn is_binary_sample(sample: &[u8]) -> bool {
    if sample.is_empty() {
        return false;
    }
    let slice = byte_prefix(sample, 512);

    // UTF-16 BOM check (allow UTF-16 text files without falsely treating alternating NULs as binary).
    if slice.starts_with(&[0xff, 0xfe]) || slice.starts_with(&[0xfe, 0xff]) {
        return false;
    }

    // Any NUL byte in the sniff window marks binary immediately.
    if sample.contains(&0) {
        return true;
    }

    // Count suspicious ASCII control characters (excluding \t, \n, \r, \x0c, \x1b).
    let mut suspicious = 0usize;
    let mut i = 0usize;
    while let Some(&b) = slice.get(i) {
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
            if let Some(sequence) = slice.get(i..i + expected) {
                if std::str::from_utf8(sequence).is_ok() {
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
                cursor = cursor[end.saturating_add(2)..].trim_start();
                continue;
            }
        } else if cursor.starts_with("<!--") {
            if let Some(end) = cursor.find("-->") {
                cursor = cursor[end.saturating_add(3)..].trim_start();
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
                cursor = cursor[end.saturating_add(1)..].trim_start();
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
    #[expect(
        clippy::naive_bytecount,
        reason = "one linear scan of an in-memory buffer; the bytecount crate is not a dependency"
    )]
    let newlines = bytes.iter().filter(|&&b| b == b'\n').count() as u64;
    if bytes.last() == Some(&b'\n') {
        newlines
    } else {
        newlines.saturating_add(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Empty and truncated samples never panic and never claim a format whose magic is cut off
    /// (SIGO-1173).
    #[test]
    fn empty_and_truncated_magic_bytes_classify_without_panicking() {
        assert_eq!(classify_file_bytes(&[], 0).kind, FilesFileKind::Text);
        // Every prefix of a WebP header shorter than 12 bytes is not WebP.
        let webp = b"RIFF\x00\x00\x00\x00WEBPVP8 ";
        for len in 0..12 {
            assert_ne!(
                detect_magic_mime(&webp[..len]),
                Some("image/webp"),
                "{len} bytes"
            );
        }
        assert_eq!(detect_magic_mime(webp), Some("image/webp"));
        // A PNG signature cut by one byte is not PNG.
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        assert_eq!(detect_magic_mime(&png[..7]), None);
        assert_eq!(detect_magic_mime(&png), Some("image/png"));
        assert_eq!(detect_magic_mime(b"<?xm"), None);
        // A UTF-8 sequence cut at the end of the sniff window stays text.
        let cut = [b"text ".as_slice(), &[0xe4, 0xb8]].concat();
        assert!(!is_binary_sample(&cut));
        assert!(!is_binary_sample(&[0xfe, 0xff]));
        assert_eq!(byte_prefix(&[], 4), Vec::<u8>::new());
        assert_eq!(byte_prefix(&[1, 2], 4), &[1, 2]);
        assert_eq!(byte_prefix(&[1, 2, 3], 2), &[1, 2]);
    }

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
