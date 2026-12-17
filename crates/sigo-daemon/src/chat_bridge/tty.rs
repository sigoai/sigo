//! Terminal raw-mode toggling and simple raw-mode line editor for `sigo chat`
//! (mirrors `contexts/conversations/src/server/chat-bridge-support.ts`).

#[cfg(unix)]
use std::io::{IsTerminal as _, Stdin};

#[cfg(unix)]
use sigo_platform::tty::{RawMode, RawTerminalGuard};

pub const ESC: &str = "\x1b";
pub const CTRL_C: char = '\x03';

/// Switches stdin between cooked mode (idle) and raw mode (active turn or permission wait), and
/// restores the original settings on drop.
#[cfg(unix)]
pub struct TtyController {
    is_tty: bool,
    raw: Option<RawTerminalGuard<Stdin>>,
}

#[cfg(unix)]
impl TtyController {
    /// Creates a no-op controller for injected non-TTY stdin (unit/integration tests).
    pub fn non_tty() -> Self {
        Self {
            is_tty: false,
            raw: None,
        }
    }

    pub fn from_stdin() -> Self {
        Self {
            is_tty: std::io::stdin().is_terminal(),
            raw: None,
        }
    }

    /// Returns whether stdin is currently in raw mode.
    pub fn is_raw(&self) -> bool {
        self.raw.is_some()
    }

    /// Toggles raw mode on stdin if it is a TTY.
    ///
    /// Raw mode delivers `Esc`, `Ctrl+C`, and single-key permission replies immediately while a
    /// turn is running, like Node.js `ReadStream.setRawMode(true)`. In cooked mode `Ctrl+C` sends
    /// `SIGINT` while idle.
    pub fn set_raw_mode(&mut self, enable: bool) {
        if !enable {
            self.raw = None;
        } else if self.is_tty && self.raw.is_none() {
            let mode = RawMode::KeysWithOutputProcessing;
            self.raw = RawTerminalGuard::enter(std::io::stdin(), mode).ok();
        }
    }
}

#[cfg(not(unix))]
pub struct TtyController;

#[cfg(not(unix))]
impl TtyController {
    pub fn non_tty() -> Self {
        Self
    }
    pub fn from_stdin() -> Self {
        Self
    }
    pub fn is_raw(&self) -> bool {
        false
    }
    pub fn set_raw_mode(&mut self, _enable: bool) {}
}

/// Echoes and edits lines typed ahead while the terminal is in raw mode.
#[derive(Default)]
pub struct LineEditor {
    typed: String,
}

impl LineEditor {
    pub fn new() -> Self {
        Self {
            typed: String::new(),
        }
    }

    /// Processes a chunk of raw terminal input, returning any completed non-empty lines to submit
    /// and writing local echo to `write`.
    pub fn edit(&mut self, text: &str, write: &mut dyn FnMut(&str)) -> Vec<String> {
        let mut submitted = Vec::new();
        // Ignore escape sequences (arrow keys, etc.): typeahead supports backspace only.
        if text.starts_with(ESC) {
            return submitted;
        }
        for ch in text.chars() {
            if ch == '\r' || ch == '\n' {
                write("\n");
                if !self.typed.trim().is_empty() {
                    submitted.push(std::mem::take(&mut self.typed));
                } else {
                    self.typed.clear();
                }
            } else if ch == '\x7f' || ch == '\x08' {
                if self.typed.pop().is_some() {
                    write("\x08 \x08");
                }
            } else if ch >= ' ' {
                self.typed.push(ch);
                let mut buf = [0u8; 4];
                write(ch.encode_utf8(&mut buf));
            }
        }
        submitted
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_editor_echoes_backspaces_and_submits() {
        let mut editor = LineEditor::new();
        let mut echoed = String::new();

        assert!(
            editor
                .edit("\x1b[A", &mut |s| echoed.push_str(s))
                .is_empty()
        );
        assert!(echoed.is_empty());

        let lines = editor.edit("helo\x7flo\r", &mut |s| echoed.push_str(s));
        assert_eq!(lines, vec!["hello".to_owned()]);
        assert_eq!(echoed, "helo\x08 \x08lo\n");
    }
}
