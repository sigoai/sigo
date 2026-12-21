//! Host launch provenance and authoritative core terminal completion.

use herdr_client::types::{Terminal, TerminalState};

// Set as part of terminal.run. Unmarked terminals have unknown shell launch provenance.
pub(crate) const LAUNCH_KIND_LABEL: &str = "sigo.launch-kind";
pub(crate) const LAUNCH_PANE_LABEL: &str = "sigo.launch-pane";
pub(crate) const INTERACTIVE_SHELL: &str = "interactive-shell";

pub(crate) fn completed_interactive_shell_pane(terminal: &Terminal) -> Option<&str> {
    (terminal
        .labels
        .get(LAUNCH_KIND_LABEL)
        .is_some_and(|kind| kind == INTERACTIVE_SHELL)
        && terminal.state == TerminalState::Finished
        && terminal.reason.as_deref() == Some("exited")
        && terminal.exit_code == Some(0)
        && terminal.signal.is_none()
        && terminal.finished_ms.is_some())
    .then(|| terminal.labels.get(LAUNCH_PANE_LABEL))
    .flatten()
    .map(String::as_str)
    .filter(|pane_id| !pane_id.is_empty())
}
