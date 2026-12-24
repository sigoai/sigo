//! Clipboard text for the terminal (bracketed paste, DEC private mode 2004).

use alloc::vec::Vec;

const BRACKETED_PASTE_START: &str = "\x1b[200~";
const BRACKETED_PASTE_END: &str = "\x1b[201~";

/// Control bytes that end a paste, press a key of the terminal line discipline (Ctrl+C, Ctrl+Z), or
/// edit the line. xterm and Ghostty (`src/input/paste.zig`) replace the same ones.
const fn is_unsafe(character: char) -> bool {
    matches!(
        character,
        '\x00' | '\x03'..='\x05' | '\x08' | '\x0f' | '\x11'..='\x13' | '\x15'..='\x17' | '\x1a'..='\x1c' | '\x7f'
    )
}

/// Encodes pasted text: line endings become `\r`, unsafe control characters become spaces, and with
/// `bracketed_paste` the text is wrapped in the markers the program asked for. Without ESC the text
/// cannot hold a marker, so clipboard text cannot leave the paste and run as typed input.
#[must_use]
pub fn encode_text_paste(text: &str, bracketed_paste: bool) -> Vec<u8> {
    if text.is_empty() {
        return Vec::new();
    }
    let safe = text
        .replace("\r\n", "\r")
        .replace('\n', "\r")
        .replace(is_unsafe, " ");
    if !bracketed_paste {
        return safe.into_bytes();
    }
    [BRACKETED_PASTE_START, &safe, BRACKETED_PASTE_END]
        .concat()
        .into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_paste_keeps_text_and_tabs_and_turns_line_endings_into_returns() {
        assert_eq!(encode_text_paste("", true), Vec::<u8>::new());
        let text = "a\tb\r\nworld\n\u{4f60}\u{597d}";
        let encoded = "a\tb\rworld\r\u{4f60}\u{597d}";
        assert_eq!(encode_text_paste(text, false), encoded.as_bytes());
        assert_eq!(
            encode_text_paste(text, true),
            ["\x1b[200~", encoded, "\x1b[201~"].concat().into_bytes()
        );
    }

    #[test]
    fn control_bytes_cannot_leave_the_paste_or_press_a_key() {
        for byte in [
            0x00_u8, 0x03, 0x04, 0x05, 0x08, 0x0f, 0x11, 0x12, 0x13, 0x15, 0x16, 0x17, 0x1a, 0x1b,
            0x1c, 0x7f,
        ] {
            let hostile = ["safe", char::from(byte).encode_utf8(&mut [0; 4]), "rm\n"].concat();
            assert_eq!(
                encode_text_paste(&hostile, false),
                b"safe rm\r",
                "{byte:#x}"
            );
            assert_eq!(
                encode_text_paste(&hostile, true),
                b"\x1b[200~safe rm\r\x1b[201~",
                "{byte:#x}"
            );
        }
        assert_eq!(
            encode_text_paste("a\x1b[20\x1b[201~1~b", true),
            b"\x1b[200~a [20 [201~1~b\x1b[201~"
        );
    }
}
