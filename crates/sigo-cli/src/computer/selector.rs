use super::is_control_char;
pub(super) fn decode_computer_selector(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.contains('/') || raw.contains(':') {
        return None;
    }
    if raw.chars().any(is_control_char) {
        return None;
    }
    let decoded = percent_decode_utf8(raw)?;
    if decoded.trim().is_empty() {
        return None;
    }
    Some(decoded)
}

fn percent_decode_utf8(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some((&byte, tail)) = rest.split_first() {
        if byte == b'%' {
            let &[hi, lo, ref after @ ..] = tail else {
                return None;
            };
            out.push((hex_nibble(hi)? << 4) | hex_nibble(lo)?);
            rest = after;
        } else {
            out.push(byte);
            rest = tail;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
