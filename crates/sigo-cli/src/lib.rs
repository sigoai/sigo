//! Pure Sigo CLI subcommand library (ADR-0082).
//!
//! Communicates through [`sigo_host_core::LocalDaemonClient`], [`sigo_service_client`], and the
//! public facades of the Layer 2/3 crates. Process personalities that need the Host daemon or
//! Runtime crates live in the multi-personality `sigo` binary (ADR-0082).

#![forbid(unsafe_code)]

pub mod account;
pub mod agent;
pub mod api;
pub mod browser_sign_in;
pub mod child_env;
pub mod cli;
pub mod codes;
pub mod completion;
pub mod completion_scripts;
pub mod computer;
pub mod credential_store;
pub mod daemon;
pub mod device;
pub mod doctor;
pub mod document;
mod explainer;
mod explainer_access;
mod explainer_answer;
pub mod failure;
pub mod inbox;
pub mod local_state;
pub mod output;
pub mod project;
pub mod remote_computer;
pub mod status;
pub mod table;
pub mod task;
pub mod terminal;
pub mod terminal_attach;
pub mod update;
pub mod version;
pub mod workbench;
pub mod workspace;

use std::io::{IsTerminal, Write};

use crate::codes::ExitCode;
use crate::output::OutputWriter;

/// Parsed `sigo chat` arguments handed to the `sigo-conversations` personality.
#[derive(Debug, Clone)]
pub struct ChatInvocation {
    pub agent: String,
    pub executable: String,
    pub bridges: Option<String>,
    pub conversation: Option<String>,
}

/// Process-personality hooks for `sigo daemon run` / `sigo start` and `sigo chat`, implemented
/// by the `sigo` binary on top of `sigo-daemon` and `sigo-conversations` so `sigo-cli` stays
/// free of Host daemon and Runtime dependencies (ADR-0082).
pub trait ProcessCommandRunner {
    fn run_foreground(&self, output: &mut OutputWriter<'_>) -> ExitCode;
    fn run_chat(&self, invocation: ChatInvocation, output: &mut OutputWriter<'_>) -> ExitCode;
}

/// Multi-personality entry used by the `sigo` binary.
pub fn run_env(runner: &dyn ProcessCommandRunner) -> i32 {
    let args: Vec<String> = std::env::args().skip(1).collect();
    run_args(&args, runner)
}

/// Runs a pre-collected argument list (zero-Tokio fast paths included) from the `sigo` binary.
pub fn run_args(args: &[String], runner: &dyn ProcessCommandRunner) -> i32 {
    if args.first().map(String::as_str) == Some("__complete") {
        let mut stdout = std::io::stdout().lock();
        return completion::run(&args[1..], &mut stdout);
    }

    let no_color = std::env::var_os("NO_COLOR").is_some();
    let stderr_is_tty = std::io::stderr().is_terminal();
    // Do not hold `StdoutLock`/`StderrLock` across long-running commands like `sigo daemon run`:
    // background Tokio worker threads printing notices would deadlock against a main-thread lock.
    let mut stdout = std::io::stdout();
    let mut stderr = std::io::stderr();
    run_with_io(
        args,
        stderr_is_tty,
        no_color,
        &mut stdout,
        &mut stderr,
        runner,
    )
}

/// Runs one CLI invocation with explicit I/O streams and process-personality hooks.
pub fn run_with_io(
    args: &[String],
    stderr_is_tty: bool,
    no_color: bool,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
    runner: &dyn ProcessCommandRunner,
) -> i32 {
    if args.first().map(String::as_str) == Some("__complete") {
        return completion::run(&args[1..], stdout);
    }
    let (json, normalized) = cli::preprocess_args(args);
    let mut output = OutputWriter::new(json, stderr_is_tty, no_color, stdout, stderr);
    cli::dispatch(&normalized, &mut output, runner).as_i32()
}
