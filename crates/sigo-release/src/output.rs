//! The only place `sigo-release` writes to the process streams (ADR-0096 section 5).
#![expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "sigo-release is a CLI: JSON results go to stdout and usage and errors to stderr"
)]

use std::fmt::Display;

/// Writes one command result line to stdout.
pub(crate) fn result(text: impl Display) {
    println!("{text}");
}

/// Writes one usage or error message to stderr.
pub(crate) fn message(text: impl Display) {
    eprintln!("{text}");
}
