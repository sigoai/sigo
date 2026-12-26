//! Store checks and wire projections for the Host daemon supervision registry.

use sigo_host_state::{DegradedCode, SupervisionRegistry};
use sigo_store::{
    MigrationDrift, SchemaPlan, open_query_only_existing, verify_existing_wal_database,
    verify_migration_ledger,
};
use std::path::Path;
use std::time::Duration;

/// Inspect existing WAL stores and their migration ledgers before starting
/// their owners. A drifted module degrades independently of terminal access.
pub(crate) async fn verify_stores(
    supervision: &SupervisionRegistry,
    code: DegradedCode,
    state_dir: &Path,
    existing: &'static [(&'static str, &'static str)],
    owned: impl IntoIterator<Item = (&'static str, &'static str, SchemaPlan)> + Send + 'static,
) {
    let state_dir = state_dir.to_owned();
    let supervision = supervision.clone();
    let _ = sigo_store::run_sqlite_async(move || {
        for &(module, filename) in existing {
            let path = state_dir.join(filename);
            if !path.exists() {
                continue;
            }
            let recovery = format!("rm '{}' && sigo daemon restart", path.display());
            let _ = supervision.supervise_sync(module, code, &recovery, || {
                verify_existing_wal_database(&path)
            });
        }
        for (module, file, plan) in owned {
            if let Some(drift) = find_migration_drift(&state_dir.join(file), &plan) {
                tracing::error!(module, %drift, "Migration drift");
                supervision.degrade(module, code, drift.summary(), drift.recovery_action());
            }
        }
    })
    .await;
}

fn find_migration_drift(path: &Path, plan: &SchemaPlan) -> Option<MigrationDrift> {
    if !path.exists() {
        return None;
    }
    let conn = open_query_only_existing(path, -1024, Duration::from_millis(500)).ok()?;
    let err = verify_migration_ledger(path, &conn, plan).err()?;
    err.migration_drift().cloned()
}

pub(crate) fn degraded_snapshot(
    registry: &SupervisionRegistry,
) -> Vec<sigo_protocol::environment::v1::DegradedCapability> {
    registry
        .snapshot()
        .into_iter()
        .map(|entry| sigo_protocol::environment::v1::DegradedCapability {
            module: entry.module,
            code: entry.code as i32,
            message: entry.message,
            recovery_action: entry.recovery_action,
        })
        .collect()
}
