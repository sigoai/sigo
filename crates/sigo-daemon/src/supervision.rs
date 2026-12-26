//! Store checks and wire projections for the Host daemon supervision registry.

use sigo_host_state::{DegradedCode, SupervisionRegistry};
use sigo_store::{SchemaPlan, maintenance::Database};
use std::path::Path;

/// Inspect existing WAL stores and their migration ledgers before starting
/// their owners. A drifted module degrades independently of terminal access.
pub(crate) async fn verify_stores(
    supervision: &SupervisionRegistry,
    code: DegradedCode,
    state_dir: &Path,
    existing: &'static [(&'static str, Database)],
    owned: impl IntoIterator<Item = (&'static str, Database, SchemaPlan)> + Send + 'static,
) {
    let state_dir = state_dir.to_owned();
    let supervision = supervision.clone();
    let _ = sigo_store::run_sqlite_async(move || {
        for &(module, database) in existing {
            let path = state_dir.join(database.filename());
            if !path.exists() {
                continue;
            }
            let recovery = format!("rm '{}' && sigo daemon restart", path.display());
            let _ =
                supervision.supervise_sync(module, code, &recovery, || database.verify(&state_dir));
        }
        for (module, database, plan) in owned {
            if let Some(drift) = database.inspect_ledger(&state_dir, &plan) {
                tracing::error!(module, %drift, "Migration drift");
                supervision.degrade(module, code, drift.summary(), drift.recovery_action());
            }
        }
    })
    .await;
}
