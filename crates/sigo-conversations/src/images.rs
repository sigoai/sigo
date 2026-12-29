//! Checks an image for the message field, and quotes the path it was saved at (ADR-0027,
//! decision 0090).

use sigo_types::image::{ImageFormat, ImageHeader};

/// 8 MiB.
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 16 * 1024 * 1024;

fn size_ok(header: &ImageHeader) -> bool {
    header.width <= MAX_SIDE && header.height <= MAX_SIDE && header.pixels() <= MAX_PIXELS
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

/// Every chunk is whole, up to the end of the file.
fn complete_png(bytes: &[u8]) -> bool {
    let mut offset = 8usize;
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
        if chunk_type == b"IDAT" && length > 0 {
            has_data = true;
        }
        if chunk_type == b"IEND" {
            return length == 0 && end == bytes.len() && has_data;
        }
        offset = end;
    }
    false
}

fn complete_gif(bytes: &[u8]) -> bool {
    bytes.last() == Some(&0x3b) && bytes.get(13..).is_some_and(|rest| rest.contains(&0x2c))
}

/// The segments are whole up to the picture, and the file ends as one does.
fn complete_jpeg(bytes: &[u8]) -> bool {
    if !bytes.ends_with(&[0xff, 0xd9]) {
        return false;
    }
    let mut offset = 2usize;
    while let Some(&[0xff, marker, high, low]) = bytes.get(offset..offset + 4) {
        if marker == 0xff {
            offset += 1;
            continue;
        }
        let length = usize::from(u16::from_be_bytes([high, low]));
        if length < 2 || offset + 2 + length > bytes.len() {
            return false;
        }
        if marker == 0xda {
            return true;
        }
        offset += 2 + length;
    }
    false
}

fn complete_webp(bytes: &[u8]) -> bool {
    let (Some(riff), Some(chunk)) = (read_le_u32(bytes, 4), read_le_u32(bytes, 16)) else {
        return false;
    };
    let shortest = if bytes.get(12..16) == Some(b"VP8L") {
        5
    } else {
        10
    };
    let chunk = chunk as usize;
    bytes.len() >= 30
        && riff as usize == bytes.len() - 8
        && chunk >= shortest
        && 20usize
            .checked_add(chunk)
            .is_some_and(|end| end <= bytes.len())
}

/// Validates the size and the bytes of an image against the declared MIME type (ADR-0027). The Chat
/// view never decodes one, so it looks at the whole container.
pub(crate) fn valid_terminal_image(bytes: &[u8], media_type: &str) -> bool {
    if bytes.len() > MAX_IMAGE_BYTES {
        return false;
    }
    let Some(header) = ImageHeader::read(bytes) else {
        return false;
    };
    header.format.media_type() == media_type
        && size_ok(&header)
        && match header.format {
            ImageFormat::Png => complete_png(bytes),
            ImageFormat::Gif => complete_gif(bytes),
            ImageFormat::Jpeg => complete_jpeg(bytes),
            ImageFormat::Webp => complete_webp(bytes),
        }
}

/// Maps a supported image MIME type to its file extension.
pub fn terminal_image_extension(media_type: &str) -> Option<&'static str> {
    [
        ImageFormat::Png,
        ImageFormat::Jpeg,
        ImageFormat::Gif,
        ImageFormat::Webp,
    ]
    .into_iter()
    .find(|format| format.media_type() == media_type)
    .map(ImageFormat::extension)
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
