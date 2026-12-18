// Configuring mimalloc on Linux musl is the only production `unsafe` outside `sigo-platform`.
#![cfg_attr(
    not(all(target_os = "linux", target_env = "musl")),
    forbid(unsafe_code)
)]

#[cfg(all(target_os = "linux", target_env = "musl"))]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

#[cfg(all(target_os = "linux", target_env = "musl"))]
mod linux_allocator {
    // Stable enum values from mimalloc's `mi_option_e` (both v2 and v3 headers):
    // mi_option_arena_eager_commit = 4, mi_option_purge_delay = 15.
    // SIGO-819 showed these reduce Linux musl idle PSS by ~7.5 MiB.
    const MI_OPTION_ARENA_EAGER_COMMIT: libmimalloc_sys::mi_option_t = 4;
    const MI_OPTION_PURGE_DELAY: libmimalloc_sys::mi_option_t = 15;

    pub fn configure() {
        // SAFETY: `mi_option_set` updates mimalloc's global option table and is safe to call
        // at process startup before multi-threaded daemon work begins.
        unsafe {
            libmimalloc_sys::mi_option_set(MI_OPTION_ARENA_EAGER_COMMIT, 0);
            libmimalloc_sys::mi_option_set(MI_OPTION_PURGE_DELAY, 0);
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn configures_mimalloc_options() {
            configure();
            // SAFETY: `mi_option_get` reads mimalloc's global option table.
            unsafe {
                assert_eq!(
                    libmimalloc_sys::mi_option_get(MI_OPTION_ARENA_EAGER_COMMIT),
                    0
                );
                assert_eq!(libmimalloc_sys::mi_option_get(MI_OPTION_PURGE_DELAY), 0);
            }
        }
    }
}

use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use sigo_cli::codes::{ErrorCode, ExitCode};
use sigo_cli::output::{CliError, OutputWriter};
use sigo_cli::{ChatInvocation, ProcessCommandRunner};
use sigo_daemon::daemon::ReplicaCredentialProvider;
use sigo_daemon::foreground::{
    ForegroundFailureKind, ForegroundOutput, ForegroundReadyRecord, run_foreground,
};

/// Bridges [`sigo_daemon::foreground`] onto the CLI JSON/human error and output contract.
struct ForegroundAdapter<'output, 'streams> {
    output: &'output mut OutputWriter<'streams>,
}

impl ForegroundOutput for ForegroundAdapter<'_, '_> {
    fn is_json(&self) -> bool {
        self.output.is_json()
    }

    fn app_version(&self) -> String {
        sigo_cli::update::current_app_version()
    }

    fn replica_credential_provider(&self, state_dir: &Path) -> Option<ReplicaCredentialProvider> {
        let reader = sigo_cli::daemon::replica_credential_reader(state_dir);
        Some(ReplicaCredentialProvider(Arc::new(reader)))
    }

    fn register_remote_updater(
        &self,
        state_dir: &Path,
    ) -> Option<sigo_host_core::RemoteUpdaterGuard> {
        sigo_cli::update::maybe_register_remote_updater(state_dir)
    }

    fn degraded_probe(&self) -> sigo_daemon::foreground::DegradedProbe {
        Arc::new(sigo_runtime::connector_degradations)
    }

    fn write_stdout_line(&mut self, line: &str) {
        let _ = self.output.write_raw_stdout(format!("{line}\n").as_bytes());
    }

    fn progress(&mut self, message: &str) {
        self.output.progress(message);
    }

    fn record_ready(&mut self, record: &ForegroundReadyRecord) {
        self.output.record(record);
    }

    fn failure(&mut self, kind: ForegroundFailureKind, message: String, next: &str) -> i32 {
        let code = match kind {
            ForegroundFailureKind::Usage => ErrorCode::Usage,
            ForegroundFailureKind::Failed => ErrorCode::Failed,
        };
        self.output
            .failure(&CliError::new(code, message, next))
            .as_i32()
    }
}

/// Bridges the `sigo chat` personality onto the CLI presentation writer.
struct ChatAdapter<'output, 'streams> {
    output: &'output mut OutputWriter<'streams>,
}

impl sigo_conversations::ChatCliOutput for ChatAdapter<'_, '_> {
    fn is_json(&self) -> bool {
        self.output.is_json()
    }

    fn stderr_is_tty(&self) -> bool {
        self.output.stderr_is_tty()
    }

    fn no_color(&self) -> bool {
        self.output.no_color()
    }

    fn write_stdout(&mut self, bytes: &[u8]) {
        let _ = self.output.write_raw_stdout(bytes);
    }

    fn write_stderr(&mut self, bytes: &[u8]) {
        let _ = self.output.write_raw_stderr(bytes);
    }
}

/// Host daemon and Chat process personalities for the `sigo` binary.
struct ProcessRunner;

impl ProcessCommandRunner for ProcessRunner {
    fn run_foreground(&self, output: &mut OutputWriter<'_>) -> ExitCode {
        let mut adapter = ForegroundAdapter { output };
        ExitCode::Custom(run_foreground(&mut adapter))
    }

    fn run_chat(&self, invocation: ChatInvocation, output: &mut OutputWriter<'_>) -> ExitCode {
        let state_dir = sigo_host_core::default_state_dir();
        let mut adapter = ChatAdapter { output };
        ExitCode::Custom(sigo_conversations::run_chat_command(
            sigo_conversations::ChatCommand {
                agent: &invocation.agent,
                executable: &invocation.executable,
                bridges: invocation.bridges.as_deref(),
                conversation: invocation.conversation.as_deref(),
                state_dir: &state_dir,
            },
            &mut adapter,
        ))
    }
}

/// Hidden `--internal-rehearse-migrations <copyDir>` upgrade rehearsal personality: aggregates
/// every crate's `SchemaPlan` across the store copy and verifies integrity.
fn run_internal_rehearse_migrations(args: &[String]) -> i32 {
    use sigo_host_core::{
        ENVIRONMENT_SCHEMA_PLAN, MIGRATION_PROGRESS_PREFIX, REHEARSED_SQLITE_STORES,
    };
    use sigo_store::{
        SqliteStore, StoreConfig, StoreError, rehearse_and_apply, verify_existing_wal_database,
    };

    if args.len() != 1 || args[0].is_empty() {
        eprintln!("Migration rehearsal requires a single copy directory path.");
        return 1;
    }
    let copy_dir = Path::new(&args[0]);
    if !copy_dir.is_dir() {
        eprintln!(
            "Migration rehearsal directory does not exist: {}",
            copy_dir.display()
        );
        return 1;
    }
    let present: Vec<&str> = REHEARSED_SQLITE_STORES
        .iter()
        .copied()
        .filter(|name| copy_dir.join(name).exists())
        .collect();
    let total = present.len();
    let started = Instant::now();
    let bots_plans = sigo_runtime::schema_plans();

    for (idx, store_name) in present.iter().enumerate() {
        let path = copy_dir.join(store_name);
        let namespace = store_name.trim_end_matches(".sqlite");
        let step_result: Result<(), StoreError> = match *store_name {
            "environment.sqlite" => SqliteStore::open(
                &path,
                Some(&ENVIRONMENT_SCHEMA_PLAN),
                StoreConfig::default(),
            )
            .map(|store| store.close()),
            "bots.sqlite" => (|| -> Result<(), StoreError> {
                let store = SqliteStore::open(&path, None, StoreConfig::default())?;
                let result: Result<(), StoreError> = (|| {
                    for plan in &bots_plans {
                        let db_path = path.clone();
                        let plan = *plan;
                        store.write(move |conn| {
                            rehearse_and_apply(&db_path, conn, &plan)?;
                            Ok(())
                        })?;
                    }
                    Ok(())
                })();
                store.close();
                result
            })(),
            "workspace-replica.sqlite" => SqliteStore::open(
                &path,
                Some(sigo_workspace_replica::schema_plan()),
                StoreConfig::default(),
            )
            .map(|store| store.close()),
            "access.sqlite" => SqliteStore::open(
                &path,
                Some(sigo_access::schema_plan()),
                StoreConfig::default(),
            )
            .map(|store| store.close()),
            "inbox.sqlite" => {
                let plan = sigo_inbox::schema_plan();
                SqliteStore::open(&path, Some(&plan), StoreConfig::default())
                    .map(|store| store.close())
            }
            _ => verify_existing_wal_database(&path),
        };
        if let Err(err) = step_result {
            eprintln!("Migration rehearsal failed for {store_name}: {err}");
            return 1;
        }
        let elapsed_ms = started.elapsed().as_millis() as u64;
        if elapsed_ms > 2_000 {
            let secs = (elapsed_ms as f64) / 1000.0;
            let completed = idx + 1;
            eprintln!(
                "{MIGRATION_PROGRESS_PREFIX}Migrating {namespace} ({completed}/{total}, {secs:.1}s)..."
            );
        }
    }
    0
}

fn run() -> i32 {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("__complete") => sigo_cli::run_args(&args, &ProcessRunner),
        Some("--internal-runtime") => sigo_runtime::run_internal_runtime(&args[1..]),
        Some(sigo_host_core::INTERNAL_MIGRATE_ARGUMENT) => {
            run_internal_rehearse_migrations(&args[1..])
        }
        Some(sigo_host_core::INTERNAL_CUTOVER_ARGUMENT) => {
            sigo_cli::update::run_internal_runtime_cutover(&args[1..])
        }
        _ => sigo_cli::run_args(&args, &ProcessRunner),
    }
}

fn main() {
    #[cfg(all(target_os = "linux", target_env = "musl"))]
    linux_allocator::configure();

    std::process::exit(run());
}
