use super::{
    DEFAULT_PREVIEW_LINES, DirectoryTarget, HashSet, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE,
    MAX_PREVIEW_BATCH, MAX_PREVIEW_LINES, MAX_REF_PART_LEN, OnceLock, Path, StatusCode,
    TerminalImageType, TerminalRef, Trailer, codes,
};

// --- Validation helpers ---

pub(super) fn is_valid_ref_part(part: &str) -> bool {
    !part.is_empty()
        && part.len() <= MAX_REF_PART_LEN
        && !part.chars().any(|ch| ch.is_control() || ch.is_whitespace())
}

pub(super) fn validate_terminal_ref(
    reference: Option<&TerminalRef>,
) -> Result<DirectoryTarget, Trailer> {
    let Some(r) = reference else {
        return Err(invalid_request_trailer("Missing terminal reference."));
    };
    if !is_valid_ref_part(&r.environment_id)
        || !is_valid_ref_part(&r.core_id)
        || !is_valid_ref_part(&r.terminal_id)
    {
        return Err(invalid_request_trailer("Invalid terminal reference."));
    }
    let invalid = || invalid_request_trailer("Invalid terminal reference.");
    Ok(DirectoryTarget {
        environment: r.environment_id.parse().map_err(|_| invalid())?,
        core_id: r.core_id.parse().map_err(|_| invalid())?,
        terminal_id: r.terminal_id.parse().map_err(|_| invalid())?,
    })
}

pub(super) fn validate_preview_request(
    references: &[TerminalRef],
    lines: Option<u32>,
) -> Result<(Vec<DirectoryTarget>, usize), Trailer> {
    if references.is_empty() || references.len() > MAX_PREVIEW_BATCH {
        return Err(invalid_request_trailer(
            "Preview batch must contain 1..=16 references.",
        ));
    }
    let max_lines = match lines {
        None => DEFAULT_PREVIEW_LINES,
        Some(n) if (1..=MAX_PREVIEW_LINES).contains(&(n as usize)) => n as usize,
        Some(_) => {
            return Err(invalid_request_trailer(
                "Preview lines must be between 1 and 40.",
            ));
        }
    };
    let mut seen = HashSet::with_capacity(references.len());
    let mut unique = Vec::with_capacity(references.len());
    for raw in references {
        let valid = validate_terminal_ref(Some(raw))?;
        if seen.insert(valid.clone()) {
            unique.push(valid);
        }
    }
    Ok((unique, max_lines))
}

/// Validates a staged upload file name (`contexts/terminals/src/file-upload-contract.ts`).
pub fn is_valid_upload_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && name.len() <= 255
        && !name
            .chars()
            .any(|ch| ch.is_control() || ch == '/' || ch == '\\')
}

pub fn image_type_for_name(name: &str) -> Option<TerminalImageType> {
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())?
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some(TerminalImageType::Png),
        "jpg" | "jpeg" => Some(TerminalImageType::Jpeg),
        "gif" => Some(TerminalImageType::Gif),
        "webp" => Some(TerminalImageType::Webp),
        _ => None,
    }
}

// --- Structural image validation (ADR-0027, matches apps/host-daemon/src/terminal-image-format.ts) ---

pub(super) fn image_size_ok(width: u32, height: u32) -> bool {
    width > 0
        && height > 0
        && width <= MAX_IMAGE_SIDE
        && height <= MAX_IMAGE_SIDE
        && u64::from(width) * u64::from(height) <= MAX_IMAGE_PIXELS
}

pub(super) fn crc32_ieee(bytes: &[u8]) -> u32 {
    static TABLE: OnceLock<[u32; 256]> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let mut t = [0u32; 256];
        for (slot, i) in t.iter_mut().zip(0u32..) {
            let mut c = i;
            for _ in 0..8 {
                c = if c & 1 != 0 {
                    0xedb8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                };
            }
            *slot = c;
        }
        t
    });
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        let idx = ((crc ^ u32::from(b)) & 0xff) as usize;
        #[expect(
            clippy::indexing_slicing,
            reason = "`& 0xff` bounds `idx` to 0..=255 and the table has 256 entries"
        )]
        let entry = table[idx];
        crc = entry ^ (crc >> 8);
    }
    !crc
}

pub(super) fn read_be_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

pub(super) fn read_be_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_be_bytes(slice))
}

pub(super) fn read_le_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

pub(super) fn read_le_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(slice))
}

pub(super) fn valid_png(bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return false;
    }
    let mut offset = 8usize;
    let mut index = 0usize;
    let mut has_data = false;
    while offset + 12 <= bytes.len() {
        let Some(length) = read_be_u32(bytes, offset).map(|v| v as usize) else {
            return false;
        };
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
            if !image_size_ok(w, h) {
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

pub(super) fn valid_gif(bytes: &[u8]) -> bool {
    if bytes.len() < 14 || (!bytes.starts_with(b"GIF87a") && !bytes.starts_with(b"GIF89a")) {
        return false;
    }
    let (Some(w), Some(h)) = (read_le_u16(bytes, 6), read_le_u16(bytes, 8)) else {
        return false;
    };
    if !image_size_ok(u32::from(w), u32::from(h)) {
        return false;
    }
    if bytes.last() != Some(&0x3b) {
        return false;
    }
    bytes.get(13..).is_some_and(|rest| rest.contains(&0x2c))
}

pub(super) fn valid_jpeg(bytes: &[u8]) -> bool {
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
        let Some(length) = read_be_u16(bytes, offset + 2).map(usize::from) else {
            return false;
        };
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
            if !image_size_ok(u32::from(w), u32::from(h)) {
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

pub(super) fn valid_webp(bytes: &[u8]) -> bool {
    if bytes.len() < 30
        || !bytes.starts_with(b"RIFF")
        || bytes.get(8..12) != Some(b"WEBP".as_slice())
    {
        return false;
    }
    let Some(riff_len) = read_le_u32(bytes, 4).map(|v| v as usize) else {
        return false;
    };
    if riff_len != bytes.len() - 8 {
        return false;
    }
    let Some(chunk) = bytes.get(12..16) else {
        return false;
    };
    let Some(length) = read_le_u32(bytes, 16).map(|v| v as usize) else {
        return false;
    };
    if 20usize
        .checked_add(length)
        .is_none_or(|end| end > bytes.len())
    {
        return false;
    }
    match chunk {
        b"VP8 " => {
            if length < 10 || bytes.get(23..26) != Some([0x9d, 0x01, 0x2a].as_slice()) {
                return false;
            }
            let (Some(w), Some(h)) = (read_le_u16(bytes, 26), read_le_u16(bytes, 28)) else {
                return false;
            };
            image_size_ok(u32::from(w & 0x3fff), u32::from(h & 0x3fff))
        }
        b"VP8L" => {
            if length < 5 || bytes.get(20) != Some(&0x2f) {
                return false;
            }
            let Some(bits) = read_le_u32(bytes, 21) else {
                return false;
            };
            image_size_ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
        }
        b"VP8X" => {
            if length < 10 {
                return false;
            }
            let Some(&[w0, w1, w2, h0, h1, h2]) = bytes.get(24..30) else {
                return false;
            };
            let w = u32::from_le_bytes([w0, w1, w2, 0]);
            let h = u32::from_le_bytes([h0, h1, h2, 0]);
            image_size_ok(w + 1, h + 1)
        }
        _ => false,
    }
}

/// Validates structural image integrity against the declared `TerminalImageType` (ADR-0027).
pub fn valid_terminal_image(bytes: &[u8], image_type: TerminalImageType) -> bool {
    match image_type {
        TerminalImageType::Png => valid_png(bytes),
        TerminalImageType::Gif => valid_gif(bytes),
        TerminalImageType::Jpeg => valid_jpeg(bytes),
        TerminalImageType::Webp => valid_webp(bytes),
    }
}

pub(super) fn invalid_request_trailer(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

pub(super) fn terminal_unavailable_trailer() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::TERMINAL_UNAVAILABLE,
        "The selected Terminal is unavailable.",
    )
}

pub(super) fn core_unavailable_trailer() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        codes::CORE_UNAVAILABLE,
        "No reachable herdr-core instance.",
    )
}

pub(super) fn session_required_trailer() -> Trailer {
    Trailer::error(
        StatusCode::Unauthenticated,
        codes::SESSION_REQUIRED,
        "Trusted device session required.",
    )
}
