//! Checks an image for the message field, and quotes the path it was saved at (ADR-0027,
//! decision 0090).

/// 8 MiB.
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 16 * 1024 * 1024;

fn size_ok(width: u32, height: u32) -> bool {
    width > 0
        && height > 0
        && width <= MAX_SIDE
        && height <= MAX_SIDE
        && u64::from(width) * u64::from(height) <= MAX_PIXELS
}

/// Computes IEEE 802.3 CRC-32 (used for PNG chunk verification without adding an extra crate).
fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn read_be_u32(bytes: &[u8], at: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(at..at + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

fn read_le_u32(bytes: &[u8], at: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(at..at + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

fn read_be_u16(bytes: &[u8], at: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(at..at + 2)?.try_into().ok()?;
    Some(u16::from_be_bytes(slice))
}

fn read_le_u16(bytes: &[u8], at: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(at..at + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(slice))
}

fn valid_png(bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return false;
    }
    let mut offset = 8usize;
    let mut index = 0usize;
    let mut has_data = false;
    while offset + 12 <= bytes.len() {
        let Some(length_u32) = read_be_u32(bytes, offset) else {
            return false;
        };
        let length = length_u32 as usize;
        let Some(end) = offset.checked_add(12).and_then(|v| v.checked_add(length)) else {
            return false;
        };
        if end > bytes.len() {
            return false;
        }
        let Some(chunk_type) = bytes.get(offset + 4..offset + 8) else {
            return false;
        };
        let Some(expected_crc) = read_be_u32(bytes, end - 4) else {
            return false;
        };
        let Some(crc_input) = bytes.get(offset + 4..offset + 8 + length) else {
            return false;
        };
        if crc32_ieee(crc_input) != expected_crc {
            return false;
        }
        if index == 0 {
            if chunk_type != b"IHDR" || length != 13 {
                return false;
            }
            let (Some(w), Some(h)) = (
                read_be_u32(bytes, offset + 8),
                read_be_u32(bytes, offset + 12),
            ) else {
                return false;
            };
            if !size_ok(w, h) {
                return false;
            }
        }
        if chunk_type == b"IDAT" && length > 0 {
            has_data = true;
        }
        if chunk_type == b"IEND" {
            return length == 0 && end == bytes.len() && has_data;
        }
        offset = end;
        index += 1;
    }
    false
}

fn valid_gif(bytes: &[u8]) -> bool {
    if bytes.len() < 14 {
        return false;
    }
    if !bytes.starts_with(b"GIF87a") && !bytes.starts_with(b"GIF89a") {
        return false;
    }
    let (Some(w), Some(h)) = (read_le_u16(bytes, 6), read_le_u16(bytes, 8)) else {
        return false;
    };
    if !size_ok(u32::from(w), u32::from(h)) {
        return false;
    }
    if *bytes.last().unwrap_or(&0) != 0x3b {
        return false;
    }
    bytes.get(13..).is_some_and(|rest| rest.contains(&0x2c))
}

fn valid_jpeg(bytes: &[u8]) -> bool {
    if bytes.len() < 4 || !bytes.starts_with(&[0xff, 0xd8]) || !bytes.ends_with(&[0xff, 0xd9]) {
        return false;
    }
    let mut offset = 2usize;
    let mut has_frame = false;
    while offset + 4 <= bytes.len() {
        let Some(&[0xff, marker]) = bytes.get(offset..offset + 2) else {
            return false;
        };
        if marker == 0xff {
            offset += 1;
            continue;
        }
        let Some(length_u16) = read_be_u16(bytes, offset + 2) else {
            return false;
        };
        let length = usize::from(length_u16);
        if length < 2 || offset + 2 + length > bytes.len() {
            return false;
        }
        if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            if length < 8 {
                return false;
            }
            let (Some(h), Some(w)) = (
                read_be_u16(bytes, offset + 5),
                read_be_u16(bytes, offset + 7),
            ) else {
                return false;
            };
            if !size_ok(u32::from(w), u32::from(h)) {
                return false;
            }
            has_frame = true;
        }
        if marker == 0xda {
            return has_frame;
        }
        offset += 2 + length;
    }
    false
}

fn valid_webp(bytes: &[u8]) -> bool {
    if bytes.len() < 30
        || !bytes.starts_with(b"RIFF")
        || bytes.get(8..12) != Some(b"WEBP".as_slice())
    {
        return false;
    }
    let Some(riff_len) = read_le_u32(bytes, 4) else {
        return false;
    };
    if riff_len as usize != bytes.len() - 8 {
        return false;
    }
    let Some(chunk) = bytes.get(12..16) else {
        return false;
    };
    let Some(length_u32) = read_le_u32(bytes, 16) else {
        return false;
    };
    let length = length_u32 as usize;
    if 20usize
        .checked_add(length)
        .is_none_or(|end| end > bytes.len())
    {
        return false;
    }
    if chunk == b"VP8 " {
        if length < 10 || bytes.get(23..26) != Some([0x9d, 0x01, 0x2a].as_slice()) {
            return false;
        }
        let (Some(w), Some(h)) = (read_le_u16(bytes, 26), read_le_u16(bytes, 28)) else {
            return false;
        };
        return size_ok(u32::from(w & 0x3fff), u32::from(h & 0x3fff));
    }
    if chunk == b"VP8L" {
        if length < 5 || bytes.get(20) != Some(&0x2f) {
            return false;
        }
        let Some(bits) = read_le_u32(bytes, 21) else {
            return false;
        };
        return size_ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if chunk == b"VP8X" {
        if length < 10 {
            return false;
        }
        let Some(&[w0, w1, w2, h0, h1, h2]) = bytes.get(24..30) else {
            return false;
        };
        let w = u32::from_le_bytes([w0, w1, w2, 0]);
        let h = u32::from_le_bytes([h0, h1, h2, 0]);
        return size_ok(w + 1, h + 1);
    }
    false
}

/// Validates the size and the bytes of an image against the declared MIME type (ADR-0027).
pub(crate) fn valid_terminal_image(bytes: &[u8], media_type: &str) -> bool {
    if bytes.len() > MAX_IMAGE_BYTES {
        return false;
    }
    match media_type {
        "image/png" => valid_png(bytes),
        "image/gif" => valid_gif(bytes),
        "image/jpeg" => valid_jpeg(bytes),
        "image/webp" => valid_webp(bytes),
        _ => false,
    }
}

/// Maps a supported image MIME type to its file extension.
pub fn terminal_image_extension(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

/// Quotes a saved image path as a shell argument (mirrors `terminal-image-path.ts`).
pub fn terminal_image_path_argument(path: &str, foreground: Option<&str>) -> Option<String> {
    if path.len() > 4096 || path.chars().any(char::is_control) {
        return None;
    }
    if path.starts_with('/') {
        return Some(format!("'{}'", path.replace('\'', "'\\''")));
    }
    let is_win_drive =
        matches!(path.as_bytes(), [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic());
    if (!is_win_drive && !path.starts_with("\\\\")) || path.contains('"') {
        return None;
    }
    let shell = foreground.map(|s| {
        let lower = s.to_ascii_lowercase();
        lower.strip_suffix(".exe").unwrap_or(&lower).to_owned()
    });
    if matches!(shell.as_deref(), Some("powershell" | "pwsh")) {
        let mut escaped = String::with_capacity(path.len() + 4);
        escaped.push('\'');
        for ch in path.chars() {
            if matches!(ch, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
                escaped.push(ch);
            }
            escaped.push(ch);
        }
        escaped.push('\'');
        return Some(escaped);
    }
    if path.contains('%') || path.contains('!') {
        return None;
    }
    if shell.as_deref() == Some("cmd")
        || !path.chars().any(|c| {
            matches!(
                c,
                '$' | '`' | '\u{201c}' | '\u{201d}' | '\u{201e}' | '\u{201f}'
            )
        })
    {
        return Some(format!("\"{path}\""));
    }
    None
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;

    use super::*;

    const TINY_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    #[test]
    fn validates_real_png_and_rejects_corrupt_crc() {
        let mut png = BASE64_STANDARD.decode(TINY_PNG_B64).unwrap();
        assert!(valid_terminal_image(&png, "image/png"));
        assert!(!valid_terminal_image(&png, "image/jpeg"));
        // Corrupt one byte in the IHDR/IDAT payload.
        png[20] ^= 0xff;
        assert!(!valid_terminal_image(&png, "image/png"));
    }

    #[test]
    fn quotes_posix_and_windows_paths() {
        assert_eq!(
            terminal_image_path_argument("/tmp/a'b/sigo-chat.png", None).as_deref(),
            Some("'/tmp/a'\\''b/sigo-chat.png'")
        );
        assert_eq!(
            terminal_image_path_argument(r"C:\tmp\sigo-chat.png", Some("powershell.exe"))
                .as_deref(),
            Some(r"'C:\tmp\sigo-chat.png'")
        );
        assert_eq!(
            terminal_image_path_argument("/tmp/bad\npath.png", None),
            None
        );
    }
}
