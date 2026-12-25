//! Process stream output of launch modes: the `--agent` launch stream contract (`DP-040..043`): the single `READY` line on stdout, the
//! token expiry `WARN` and the fatal `ERROR` lines on stderr, the exit status, and the
//! fatal `ERROR` line for an invalid development launch configuration. This is the only
//! place `sigo-native` writes to the process streams or exits; other diagnostics go through
//! `tracing` (ADR-0097 section 5).
#![expect(
    clippy::print_stdout,
    clippy::print_stderr,
    clippy::exit,
    reason = "the --agent launch mode reports READY, WARN and ERROR lines and its exit status to the launching automation (DP-040..043), and an invalid SIGO_DEV_LAUNCH stops the process in the terminal that started it"
)]

use std::fmt::Display;
use std::io::Write as _;

/// Writes the single `READY` line to stdout.
pub(crate) fn ready(line: impl Display) {
    println!("{line}");
    let _ = std::io::stdout().flush();
}

/// Writes a non-fatal warning line to stderr.
pub(crate) fn warn(line: impl Display) {
    eprintln!("{line}");
}

/// Writes a fatal error line to stderr and exits with status 1.
pub(crate) fn fail(line: impl Display) -> ! {
    eprintln!("{line}");
    std::process::exit(1)
}

/// Writes a fatal error line to stderr, tells the person in `show`, and exits with status 1.
#[cfg(target_os = "macos")]
pub(crate) fn fail_after(line: impl Display, show: impl FnOnce()) -> ! {
    eprintln!("{line}");
    show();
    std::process::exit(1)
}
