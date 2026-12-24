//! Clipboard text for the terminal (bracketed paste, DEC private mode 2004).

use alloc::string::String;
use alloc::vec::Vec;

const BRACKETED_PASTE_START: &str = "\x1b[200~";
const BRACKETED_PASTE_END: &str = "\x1b[201~";

/// Encodes pasted text: line endings become `\r`, and with `bracketed_paste` the text is wrapped in
/// the markers the program asked for. No end marker is left inside the text, so clipboard text cannot
/// leave the paste and run as typed input.
#[must_use]
pub fn encode_text_paste(text: &str, bracketed_paste: bool) -> Vec<u8> {
    if text.is_empty() {
        return Vec::new();
    }
    let normalized = text.replace("\r\n", "\r").replace('\n', "\r");
    if !bracketed_paste {
        return normalized.into_bytes();
    }
    let mut out = String::with_capacity(
        BRACKETED_PASTE_START.len() + normalized.len() + BRACKETED_PASTE_END.len(),
    );
    out.push_str(BRACKETED_PASTE_START);
    for character in normalized.chars() {
        out.push(character);
        // Checking the output after each character also catches a marker that removing another one
        // put together. The start marker cannot be part of a match: it differs from the end marker.
        if character == '~' && out.ends_with(BRACKETED_PASTE_END) {
            out.truncate(out.len() - BRACKETED_PASTE_END.len());
        }
    }
    out.push_str(BRACKETED_PASTE_END);
    out.into_bytes()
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
    fn text_that_rebuilds_the_end_marker_cannot_leave_the_paste() {
        for hostile in [
            "a\x1b[20\x1b[201~1~rm -rf /\r",
            "a\x1b[2\x1b[20\x1b[201~1~01~rm -rf /\r",
            "a\x1b\x1b\x1b[201~[201~[201~rm -rf /\r",
        ] {
            assert_eq!(
                encode_text_paste(hostile, true),
                b"\x1b[200~arm -rf /\r\x1b[201~",
                "{hostile:?}"
            );
        }
    }
}
