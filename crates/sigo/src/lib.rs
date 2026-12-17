#![forbid(unsafe_code)]

pub mod account;
pub mod agent;
pub mod api;
pub mod browser_sign_in;
pub mod chat;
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
pub mod runtime_host;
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

use crate::output::OutputWriter;

pub fn run_env() -> i32 {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("__complete") {
        let mut stdout = std::io::stdout().lock();
        return completion::run(&args[1..], &mut stdout);
    }
    if args.first().map(String::as_str) == Some("--internal-runtime") {
        return runtime_host::run(&args[1..]);
    }
    if args.first().map(String::as_str) == Some(sigo_daemon::updater::INTERNAL_MIGRATE_ARGUMENT) {
        return update::run_internal_rehearse_migrations(&args[1..]);
    }
    if args.first().map(String::as_str) == Some(sigo_daemon::updater::INTERNAL_CUTOVER_ARGUMENT) {
        return update::run_internal_runtime_cutover(&args[1..]);
    }

    let no_color = std::env::var_os("NO_COLOR").is_some();
    let stderr_is_tty = std::io::stderr().is_terminal();
    // Do not hold `StdoutLock`/`StderrLock` across long-running commands like `sigo daemon run`:
    // background Tokio worker threads printing notices would deadlock against a main-thread lock.
    let mut stdout = std::io::stdout();
    let mut stderr = std::io::stderr();
    run_with_io(&args, stderr_is_tty, no_color, &mut stdout, &mut stderr)
}

pub fn run_with_io(
    args: &[String],
    stderr_is_tty: bool,
    no_color: bool,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> i32 {
    if args.first().map(String::as_str) == Some("__complete") {
        return completion::run(&args[1..], stdout);
    }
    let (json, normalized) = cli::preprocess_args(args);
    let mut output = OutputWriter::new(json, stderr_is_tty, no_color, stdout, stderr);
    cli::dispatch(&normalized, &mut output).as_i32()
}
