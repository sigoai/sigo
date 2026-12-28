//! Consolidated integration test binary for `sigo` (reduces 15 link units to 1).

mod agent_blackbox;
mod bot_durable_turns_sigkill;
mod cli;
mod coding_plan_resume;
mod completion;
mod computer_miniflare;
mod connector_refresh_sigkill;
mod connectors_mcp;
mod daemon_logging;
mod document_cli;
#[cfg(unix)]
mod evidence_daemon;
#[cfg(unix)]
mod first_bot_daemon;
#[cfg(unix)]
mod foreman_daemon;
#[cfg(unix)]
mod foreman_lent;
mod foreman_requests;
mod formatting;
mod isolated_hc;
mod migration_drift;
mod migration_lock;
mod model_access_runtime;
mod module_names;
mod project_cli;
#[cfg(unix)]
mod recovery_daemon;
mod runtime_host;
#[cfg(unix)]
#[path = "../../../sigo-bots/tests/test_bench/mod.rs"]
mod test_bench;
mod test_bench_daemon;
mod update_rollback;
mod workbench_and_api;

/// `PATH` for the CLI, with a recording stand-in for the system browser launcher first
/// (`tooling/tests/fixtures/opener/open`).
fn path_with_fake_opener() -> String {
    format!(
        "{}/../../tooling/tests/fixtures/opener:{}",
        env!("CARGO_MANIFEST_DIR"),
        std::env::var("PATH").unwrap_or_default()
    )
}
