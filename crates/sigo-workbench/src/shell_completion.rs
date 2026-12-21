//! Host launch provenance and authoritative core terminal completion.

use herdr_client::types::{Terminal, TerminalState};

// Set as part of terminal.run. Unmarked terminals have unknown shell launch provenance.
pub(crate) const LAUNCH_KIND_LABEL: &str = "sigo.launch-kind";
pub(crate) const INTERACTIVE_SHELL: &str = "interactive-shell";

pub(crate) fn successful_interactive_shell_exit(terminal: &Terminal) -> bool {
    terminal
        .labels
        .get(LAUNCH_KIND_LABEL)
        .is_some_and(|kind| kind == INTERACTIVE_SHELL)
        && terminal.state == TerminalState::Finished
        && terminal.reason.as_deref() == Some("exited")
        && terminal.exit_code == Some(0)
        && terminal.signal.is_none()
        && terminal.finished_ms.is_some()
}
