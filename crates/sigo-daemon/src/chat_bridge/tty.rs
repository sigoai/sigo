//! Terminal raw-mode toggling and simple raw-mode line editor for `sigo chat`
//! (mirrors `contexts/conversations/src/server/chat-bridge-support.ts`).

pub const ESC: &str = "\x1b";
pub const CTRL_C: char = '\x03';

/// Manages toggling stdin between cooked mode (idle) and raw mode (active turn/permission wait)
/// and guarantees restoration of the original `termios` on drop.
#[cfg(unix)]
pub struct TtyController {
    fd: std::os::fd::RawFd,
    saved: Option<libc::termios>,
    raw: bool,
}

#[cfg(unix)]
impl TtyController {
    /// Creates a no-op controller for injected non-TTY stdin (unit/integration tests).
    pub fn non_tty() -> Self {
        Self {
            fd: -1,
            saved: None,
            raw: false,
        }
    }

    /// Probes stdin (fd 0) and captures its initial `termios` if it is a TTY.
    pub fn from_stdin() -> Self {
        let fd = libc::STDIN_FILENO;
        // SAFETY: `isatty` and `tcgetattr` only inspect fd 0.
        let is_tty = unsafe { libc::isatty(fd) } == 1;
        if !is_tty {
            return Self {
                fd,
                saved: None,
                raw: false,
            };
        }
        let mut termios = std::mem::MaybeUninit::<libc::termios>::uninit();
        // SAFETY: `tcgetattr` initializes `termios` when it returns 0.
        let rc = unsafe { libc::tcgetattr(fd, termios.as_mut_ptr()) };
        if rc != 0 {
            return Self {
                fd,
                saved: None,
                raw: false,
            };
        }
        // SAFETY: `rc == 0` guarantees `termios` is initialized.
        let saved = unsafe { termios.assume_init() };
        Self {
            fd,
            saved: Some(saved),
            raw: false,
        }
    }

    /// Returns whether stdin is currently in raw mode.
    pub fn is_raw(&self) -> bool {
        self.raw
    }

    /// Toggles raw mode on stdin if it is a TTY.
    ///
    /// Matches Node.js `ReadStream.setRawMode(true)`: disables canonical input, echo, and
    /// signal generation (`ISIG`) so `Esc`, `Ctrl+C`, and single-key permission replies arrive
    /// immediately while a turn is running; restores saved `termios` when disabled so `Ctrl+C`
    /// sends `SIGINT` while idle.
    pub fn set_raw_mode(&mut self, enable: bool) {
        let Some(saved) = self.saved else {
            return;
        };
        if self.raw == enable {
            return;
        }
        if enable {
            let mut next = saved;
            // Keep output processing (OPOST) intact so `\n` still renders as `\r\n` on the PTY,
            // matching libuv `uv_tty_set_mode(UV_TTY_MODE_RAW)` / Node `setRawMode(true)`.
            next.c_iflag &= !(libc::BRKINT | libc::ICRNL | libc::INPCK | libc::ISTRIP | libc::IXON);
            next.c_cflag |= libc::CS8;
            next.c_lflag &= !(libc::ECHO | libc::ICANON | libc::IEXTEN | libc::ISIG);
            next.c_cc[libc::VMIN] = 1;
            next.c_cc[libc::VTIME] = 0;
            // SAFETY: `next` is a valid `termios` struct for `self.fd`.
            if unsafe { libc::tcsetattr(self.fd, libc::TCSANOW, &next) } == 0 {
                self.raw = true;
            }
        } else {
            // SAFETY: `saved` is the original `termios` captured from `self.fd`.
            if unsafe { libc::tcsetattr(self.fd, libc::TCSANOW, &saved) } == 0 {
                self.raw = false;
            }
        }
    }
}

#[cfg(unix)]
impl Drop for TtyController {
    fn drop(&mut self) {
        self.set_raw_mode(false);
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
