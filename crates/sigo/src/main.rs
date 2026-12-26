#![cfg_attr(
    all(target_os = "linux", target_env = "musl"),
    expect(
        unsafe_code,
        reason = "Linux musl mimalloc global allocator and mi_option_set (ADR-0079 section 2)"
    )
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

    pub(crate) fn configure() {
        // SAFETY: `mi_option_set` updates mimalloc's global option table and is safe to call
        // at process startup before multi-threaded daemon work begins.
        unsafe { libmimalloc_sys::mi_option_set(MI_OPTION_ARENA_EAGER_COMMIT, 0) };
        // SAFETY: as above; still at process startup, before multi-threaded daemon work begins.
        unsafe { libmimalloc_sys::mi_option_set(MI_OPTION_PURGE_DELAY, 0) };
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn configures_mimalloc_options() {
            configure();
            // SAFETY: `mi_option_get` only reads mimalloc's global option table.
            let eager_commit =
                unsafe { libmimalloc_sys::mi_option_get(MI_OPTION_ARENA_EAGER_COMMIT) };
            // SAFETY: `mi_option_get` only reads mimalloc's global option table.
            let purge_delay = unsafe { libmimalloc_sys::mi_option_get(MI_OPTION_PURGE_DELAY) };
            assert_eq!(eager_commit, 0);
            assert_eq!(purge_delay, 0);
        }
    }
}

mod output;

use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use sigo_cli::ProcessCommandRunner;
use sigo_cli::codes::{ErrorCode, ExitCode};
use sigo_cli::output::{CliError, OutputWriter};
use sigo_daemon::{
    ForegroundFailureKind, ForegroundOutput, ForegroundReadyRecord, ReplicaCredentialProvider,
    run_foreground,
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

    fn degraded_probe(&self) -> sigo_daemon::DegradedProbe {
        Arc::new(sigo_runtime::degraded_capabilities)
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

/// Host daemon process personality for the `sigo` binary.
struct ProcessRunner;

impl ProcessCommandRunner for ProcessRunner {
    fn run_foreground(&self, output: &mut OutputWriter<'_>) -> ExitCode {
        let mut adapter = ForegroundAdapter { output };
        ExitCode::Custom(run_foreground(&mut adapter))
    }
}

/// Hidden `--internal-rehearse-migrations <copyDir>` upgrade rehearsal personality: aggregates
/// every crate's `SchemaPlan` across the store copy and verifies integrity.
fn run_internal_rehearse_migrations(args: &[String]) -> i32 {
    use sigo_host_core::{
        ENVIRONMENT_SCHEMA_PLAN, MIGRATION_PROGRESS_PREFIX, REHEARSED_SQLITE_STORES,
    };
    use sigo_store::{
        MigrationDrift, SqliteStore, StoreConfig, StoreError, verify_existing_wal_database,
    };

    fn note_drift(store_name: &str, drift: &MigrationDrift) {
        output::error_line(format_args!(
            "Migration rehearsal skipped a namespace of {store_name}. {}",
            drift.summary()
        ));
    }

    let [copy_dir] = args else {
        output::error_line("Migration rehearsal requires a single copy directory path.");
        return 1;
    };
    if copy_dir.is_empty() {
        output::error_line("Migration rehearsal requires a single copy directory path.");
        return 1;
    }
    let copy_dir = Path::new(copy_dir);
    if !copy_dir.is_dir() {
        output::error_line(format_args!(
            "Migration rehearsal directory does not exist: {}",
            copy_dir.display()
        ));
        return 1;
    }
    let present: Vec<&str> = REHEARSED_SQLITE_STORES
        .iter()
        .copied()
        .filter(|name| copy_dir.join(name).exists())
        .collect();
    let total = present.len();
    let started = Instant::now();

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
            "bots.sqlite" => sigo_runtime::rehearse_bots_store(&path).map(|drifts| {
                for drift in &drifts {
                    note_drift(store_name, drift);
                }
            }),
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
            "notifications.sqlite" => sigo_notifications::rehearse_store(&path),
            _ => verify_existing_wal_database(&path),
        };
        // Drift is as old as the installed release and stops only its own namespace, so it must not
        // keep this computer from the release that may repair it.
        if let Err(StoreError::MigrationDrift(drift)) = &step_result {
            note_drift(store_name, drift);
        } else if let Err(err) = step_result {
            output::error_line(format_args!(
                "Migration rehearsal failed for {store_name}: {err}"
            ));
            return 1;
        }
        let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        if elapsed_ms > 2_000 {
            let secs = started.elapsed().as_secs_f64();
            let completed = idx + 1;
            output::error_line(format_args!(
                "{MIGRATION_PROGRESS_PREFIX}Migrating {namespace} ({completed}/{total}, {secs:.1}s)..."
            ));
        }
    }
    0
}

fn run() -> i32 {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rest = args.get(1..).unwrap_or_default();
    match args.first().map(String::as_str) {
        Some("__complete") => sigo_cli::run_args(&args, &ProcessRunner),
        Some("--internal-runtime") => sigo_runtime::run_internal_runtime(rest),
        Some(sigo_host_core::INTERNAL_MIGRATE_ARGUMENT) => run_internal_rehearse_migrations(rest),
        Some(sigo_host_core::INTERNAL_CUTOVER_ARGUMENT) => {
            sigo_cli::update::run_internal_runtime_cutover(rest)
        }
        _ => sigo_cli::run_args(&args, &ProcessRunner),
    }
}

fn main() {
    #[cfg(all(target_os = "linux", target_env = "musl"))]
    linux_allocator::configure();

    std::process::exit(run());
}
