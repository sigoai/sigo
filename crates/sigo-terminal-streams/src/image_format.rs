//! Structural image validation and shell path quoting for pasted terminal images.
//! Mirrors `terminal-image-format.ts` and `terminal-image-path.ts`.

use sigo_records::records::TerminalImageType;

/// Maximum image side length in pixels (matches TS `terminal-image-format.ts`).
const MAX_SIDE: u64 = 8192;
/// Maximum total pixels per pasted image (16M).
const MAX_PIXELS: u64 = 16 * 1024 * 1024;

// ---- Structural image format validation (mirrors `terminal-image-format.ts`) ----

#[expect(
    clippy::indexing_slicing,
    reason = "`i < 256` is the loop guard and the table has 256 slots; the function only runs in const evaluation, so a bad index would fail compilation"
)]
const fn build_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "the loop bound keeps i below 256, which fits u32"
        )]
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            if c & 1 != 0 {
                c = 0xedb8_8320 ^ (c >> 1);
            } else {
                c >>= 1;
            }
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
}

const CRC32_TABLE: [u32; 256] = build_crc32_table();

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        let idx = ((crc ^ u32::from(b)) & 0xff) as usize;
        #[expect(
            clippy::indexing_slicing,
            reason = "`& 0xff` bounds `idx` to 0..=255 and the table has 256 entries"
        )]
        let entry = CRC32_TABLE[idx];
        crc = entry ^ (crc >> 8);
    }
    !crc
}

fn size_ok(width: u64, height: u64) -> bool {
    width > 0
        && height > 0
        && width <= MAX_SIDE
        && height <= MAX_SIDE
        && width.saturating_mul(height) <= MAX_PIXELS
}

fn read_be_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_be_bytes(slice))
}

fn read_be_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

fn read_le_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(slice))
}

fn read_le_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

fn valid_png(bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return false;
    }
    let mut offset = 8usize;
    let mut index = 0usize;
    let mut has_data = false;
    while offset + 12 <= bytes.len() {
        let Some(length) = read_be_u32(bytes, offset) else {
            return false;
        };
        let Some(end) = offset
            .checked_add(12)
            .and_then(|v| v.checked_add(length as usize))
        else {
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
        let Some(crc_input) = bytes.get(offset + 4..end - 4) else {
            return false;
        };
        if crc32(crc_input) != expected_crc {
            return false;
        }
        if index == 0 {
            if chunk_type != b"IHDR" || length != 13 {
                return false;
            }
            let Some(w) = read_be_u32(bytes, offset + 8) else {
                return false;
            };
            let Some(h) = read_be_u32(bytes, offset + 12) else {
                return false;
            };
            if !size_ok(u64::from(w), u64::from(h)) {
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
    if bytes.len() < 14 || !(bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return false;
    }
    let Some(w) = read_le_u16(bytes, 6) else {
        return false;
    };
    let Some(h) = read_le_u16(bytes, 8) else {
        return false;
    };
    if !size_ok(u64::from(w), u64::from(h)) {
        return false;
    }
    if bytes.last() != Some(&0x3b) {
        return false;
    }
    bytes.get(13..).is_some_and(|rest| rest.contains(&0x2c))
}

fn valid_jpeg(bytes: &[u8]) -> bool {
    if bytes.len() < 4 || !bytes.starts_with(&[0xff, 0xd8]) {
        return false;
    }
    if !bytes.ends_with(&[0xff, 0xd9]) {
        return false;
    }
    let mut offset = 2usize;
    let mut frame = false;
    while offset + 4 <= bytes.len() {
        let (Some(&0xff), Some(&marker)) = (bytes.get(offset), bytes.get(offset + 1)) else {
            return false;
        };
        if marker == 0xff {
            offset += 1;
            continue;
        }
        let Some(length) = read_be_u16(bytes, offset + 2) else {
            return false;
        };
        let seg_len = usize::from(length);
        if seg_len < 2 || offset + 2 + seg_len > bytes.len() {
            return false;
        }
        // SOF0-SOF15, excluding DHT (C4), JPG (C8), and DAC (CC).
        if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            if seg_len < 8 {
                return false;
            }
            let Some(h) = read_be_u16(bytes, offset + 5) else {
                return false;
            };
            let Some(w) = read_be_u16(bytes, offset + 7) else {
                return false;
            };
            if !size_ok(u64::from(w), u64::from(h)) {
                return false;
            }
            frame = true;
        }
        if marker == 0xda {
            return frame;
        }
        offset += 2 + seg_len;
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
    let Some(length) = read_le_u32(bytes, 16) else {
        return false;
    };
    let Some(end) = 20usize.checked_add(length as usize) else {
        return false;
    };
    if end > bytes.len() {
        return false;
    }
    match chunk {
        b"VP8 " => {
            if length < 10 || bytes.get(23..26) != Some([0x9d, 0x01, 0x2a].as_slice()) {
                return false;
            }
            let Some(w_raw) = read_le_u16(bytes, 26) else {
                return false;
            };
            let Some(h_raw) = read_le_u16(bytes, 28) else {
                return false;
            };
            size_ok(u64::from(w_raw & 0x3fff), u64::from(h_raw & 0x3fff))
        }
        b"VP8L" => {
            if length < 5 || bytes.get(20) != Some(&0x2f) {
                return false;
            }
            let Some(bits) = read_le_u32(bytes, 21) else {
                return false;
            };
            let w = u64::from(bits & 0x3fff) + 1;
            let h = u64::from((bits >> 14) & 0x3fff) + 1;
            size_ok(w, h)
        }
        b"VP8X" => {
            if length < 10 {
                return false;
            }
            let Some(&[w0, w1, w2, h0, h1, h2]) = bytes.get(24..30) else {
                return false;
            };
            let w = u64::from(w0) | (u64::from(w1) << 8) | (u64::from(w2) << 16);
            let h = u64::from(h0) | (u64::from(h1) << 8) | (u64::from(h2) << 16);
            size_ok(w + 1, h + 1)
        }
        _ => false,
    }
}

/// Validates that `bytes` structurally match the declared `TerminalImageType`.
pub fn valid_terminal_image(bytes: &[u8], image_type: TerminalImageType) -> bool {
    match image_type {
        TerminalImageType::Png => valid_png(bytes),
        TerminalImageType::Gif => valid_gif(bytes),
        TerminalImageType::Jpeg => valid_jpeg(bytes),
        TerminalImageType::Webp => valid_webp(bytes),
    }
}

// ---- Path argument quoting (mirrors `terminal-image-path.ts`) ----

/// Quotes a landed file path as a shell argument for the target platform (ADR-0027).
pub fn terminal_image_path_argument(path: &str, foreground: Option<&str>) -> Option<String> {
    if path.encode_utf16().count() > 4096 || path.chars().any(char::is_control) {
        return None;
    }
    if path.starts_with('/') {
        return Some(format!("'{}'", path.replace('\'', "'\\''")));
    }
    let is_windows_drive = matches!(
        path.as_bytes(),
        [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic()
    );
    let is_unc = path.starts_with("\\\\");
    if (!is_windows_drive && !is_unc) || path.contains('"') {
        return None;
    }
    let shell = foreground.map(|fg| {
        let lower = fg.to_ascii_lowercase();
        lower.strip_suffix(".exe").unwrap_or(&lower).to_owned()
    });
    if matches!(shell.as_deref(), Some("powershell" | "pwsh")) {
        let mut quoted = String::with_capacity(path.len() + 4);
        quoted.push('\'');
        for ch in path.chars() {
            if matches!(ch, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
                quoted.push(ch);
            }
            quoted.push(ch);
        }
        quoted.push('\'');
        return Some(quoted);
    }
    if path.contains('%') || path.contains('!') {
        return None;
    }
    if shell.as_deref() == Some("cmd")
        || !path.chars().any(|c| {
            matches!(
                c,
                '$' | '`' | '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{201F}'
            )
        })
    {
        return Some(format!("\"{path}\""));
    }
    None
}
