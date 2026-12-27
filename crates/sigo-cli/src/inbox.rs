//! Local CLI `sigo inbox` command (ADR-0063, ADR-0072).

use crate::agent::run_agent_list_impl;
use crate::codes::ExitCode;
use crate::output::OutputWriter;

/// Runs `sigo inbox [--computer <c>]`, listing pinned agents and agents currently in `Needs you`.
pub async fn run_inbox(computer: Option<&str>, output: &mut OutputWriter<'_>) -> ExitCode {
    run_agent_list_impl(computer, true, output).await
}
