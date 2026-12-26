//! `Insert path` and `Send selection`: puts one line of text from Files into the focused terminal
//! (Decision 0081, SIGO-1196). It never presses Enter.

use sigo_types::id::{CoreId, EnvironmentId};
use std::path::Path;
use std::sync::Arc;

use sigo_layout_client::PaneContent;
use sigo_terminal_client::{TerminalPane, shell_escape_posix_path};
use thiserror::Error;

const PASTE_END: &str = "\x1b[201~";

/// Why nothing was put into the terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum TerminalInsertError {
    #[error("the focused pane is not a terminal on the computer that has the file")]
    NoTerminal,
    #[error("the path is not absolute or contains control characters")]
    InvalidPath,
    #[error("the terminal does not take input now")]
    NotReady,
}

impl TerminalInsertError {
    /// Stable code read by TSX (`src/files/terminal-actions.ts`).
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::NoTerminal => "no_terminal",
            Self::InvalidPath => "invalid_path",
            Self::NotReady => "not_ready",
        }
    }
}

pub trait TerminalInsertPort {
    fn focused_scene(&self) -> Option<sigo_layout_client::LayoutSceneView>;
    fn terminal_pane(&self, id: &sigo_types::id::PaneId) -> Option<Arc<TerminalPane>>;
    fn paste(&self, pane: &TerminalPane, text: &str) -> Result<(), TerminalInsertError>;
}

/// Inserts the shell-escaped absolute `path` of a file on the given computer.
pub fn insert_path(
    port: &impl TerminalInsertPort,
    environment_id: &EnvironmentId,
    core_id: &CoreId,
    path: &str,
) -> Result<(), TerminalInsertError> {
    insert_into_focused_terminal(port, environment_id, core_id, &shell_path(path)?)
}

/// Inserts `text` as one line, when the focused pane is a terminal of the given computer.
/// Another device that types there loses control, as with any paste (Decision 0012).
pub fn insert_into_focused_terminal(
    port: &impl TerminalInsertPort,
    environment_id: &EnvironmentId,
    core_id: &CoreId,
    text: &str,
) -> Result<(), TerminalInsertError> {
    let pane = focused_terminal(port)
        .filter(|pane| {
            let address = pane.address();
            &address.environment_id == environment_id && &address.core_id == core_id
        })
        .ok_or(TerminalInsertError::NoTerminal)?;
    port.paste(&pane, &single_line(text))
}

fn focused_terminal(port: &impl TerminalInsertPort) -> Option<Arc<TerminalPane>> {
    let scene = port.focused_scene()?;
    let pane_id = scene.focused_pane_id.as_ref()?;
    let (_, _, pane) = scene.model.locate_pane(pane_id)?;
    let PaneContent::Terminal { terminal_id } = &pane.content else {
        return None;
    };
    port.terminal_pane(pane_id)
        .filter(|pane| pane.address().terminal_id == *terminal_id)
}

/// Dropping a control character would name another file, so such a path is refused.
fn shell_path(path: &str) -> Result<String, TerminalInsertError> {
    if !Path::new(path).is_absolute() || path.chars().any(char::is_control) {
        return Err(TerminalInsertError::InvalidPath);
    }
    Ok(shell_escape_posix_path(path))
}

/// Drops what could press Enter, end a bracketed paste or start an escape sequence.
fn single_line(text: &str) -> String {
    text.replace(PASTE_END, "")
        .chars()
        .filter(|ch| !ch.is_control())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inserted_text_cannot_press_enter_or_leave_the_paste() {
        assert_eq!(
            single_line("src/a.rs:2-4\r\nrm -rf x\x1b[201~\n"),
            "src/a.rs:2-4rm -rf x"
        );
        assert_eq!(single_line("a\0b\x07c\x7fd\u{9b}e\tf"), "abcdef");
        // Removing one end marker must not build another.
        assert_eq!(single_line("\x1b[20\x1b[201~1~"), "[201~");
        assert_eq!(single_line("目录/文件.rs:1"), "目录/文件.rs:1");
    }

    #[test]
    fn a_path_is_escaped_for_the_shell_or_refused() {
        assert_eq!(shell_path("/repo/src/a.rs").unwrap(), "/repo/src/a.rs");
        assert_eq!(
            shell_path("/repo/it's $HOME.md").unwrap(),
            r"'/repo/it'\''s $HOME.md'"
        );
        for path in ["", "src/a.rs", "~/a.rs", "/repo/a\nb", "/repo/\x1b[201~"] {
            assert_eq!(
                shell_path(path),
                Err(TerminalInsertError::InvalidPath),
                "{path:?}"
            );
        }
    }
}
