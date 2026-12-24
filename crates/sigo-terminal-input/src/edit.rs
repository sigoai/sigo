//! Line-editing shortcuts, such as Option+Left and Command+Backspace.

/// One line-editing command of the shortcut table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineEdit {
    WordLeft,
    WordRight,
    DeleteWord,
    LineStart,
    LineEnd,
    DeleteLine,
}

impl LineEdit {
    /// The command of a shortcut action from `packages/keymap`.
    #[must_use]
    pub fn from_action(action: &str) -> Option<Self> {
        Some(match action {
            "word-left" => Self::WordLeft,
            "word-right" => Self::WordRight,
            "delete-word" => Self::DeleteWord,
            "line-start" => Self::LineStart,
            "line-end" => Self::LineEnd,
            "delete-line" => Self::DeleteLine,
            _ => return None,
        })
    }

    /// The bytes readline understands.
    #[must_use]
    pub const fn readline_bytes(self) -> &'static [u8] {
        match self {
            Self::WordLeft => b"\x1bb",
            Self::WordRight => b"\x1bf",
            Self::DeleteWord => b"\x17",
            Self::LineStart => b"\x01",
            Self::LineEnd => b"\x05",
            Self::DeleteLine => b"\x15",
        }
    }

    /// The readline bytes while the program keeps the legacy keyboard protocol. `None` once it
    /// negotiated Kitty keyboard flags: then it gets the encoded key.
    #[must_use]
    pub const fn legacy_bytes(self, kitty_flags: u8) -> Option<&'static [u8]> {
        if kitty_flags == 0 {
            Some(self.readline_bytes())
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_with_the_kitty_protocol_gets_the_key_instead_of_readline_bytes() {
        let edit = LineEdit::from_action("line-start").unwrap();
        assert_eq!(edit.legacy_bytes(0), Some(b"\x01".as_slice()));
        assert_eq!(edit.legacy_bytes(1), None);
        assert_eq!(LineEdit::from_action("copy"), None);
    }
}
