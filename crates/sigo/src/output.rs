//! The only place the `sigo` binary writes to the process streams outside `sigo_cli::output`
//! (ADR-0097 section 5).
#![expect(
    clippy::print_stderr,
    reason = "hidden internal personalities run before a CLI OutputWriter exists and report to stderr"
)]

use std::fmt::Display;

/// Writes one progress or error line to stderr.
pub(crate) fn error_line(text: impl Display) {
    eprintln!("{text}");
}
