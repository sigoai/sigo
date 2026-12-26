//! Per-module supervision boundary for non-core daemon capabilities (ADR-0068, ADR-0072).

use sigo_store::{
    MigrationDrift, SchemaPlan, open_query_only_existing, verify_existing_wal_database,
    verify_migration_ledger,
};
use std::collections::BTreeMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use sigo_protocol::environment::v1::DegradedCapability;
pub use sigo_protocol::environment::v1::DegradedCapabilityCode as DegradedCode;
use sigo_types::sync::RwLockExt;

type DegradationProbe = Arc<dyn Fn() -> Vec<DegradedCapability> + Send + Sync>;

/// Thread-safe registry of currently degraded non-core modules.
///
/// Exposed in `EnvironmentService.Hello`, `Status`, and `Diagnostics` so clients and `sigo doctor`
/// always see structured module names, stable codes, and recovery actions without taking down the
/// resident Host daemon.
#[derive(Clone, Default)]
pub struct SupervisionRegistry {
    modules: Arc<RwLock<BTreeMap<String, DegradedCapability>>>,
    probes: Arc<RwLock<Vec<DegradationProbe>>>,
}

impl SupervisionRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Inspect existing WAL stores and their migration ledgers before starting
    /// their owners. A drifted module degrades independently of terminal access.
    pub async fn verify_stores(
        &self,
        code: DegradedCode,
        state_dir: &Path,
        existing: &'static [(&'static str, &'static str)],
        owned: impl IntoIterator<Item = (&'static str, &'static str, SchemaPlan)> + Send + 'static,
    ) {
        let state_dir = state_dir.to_owned();
        let supervision = self.clone();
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

    /// Marks `module` as degraded with a stable capability code and recovery action.
    pub fn degrade(
        &self,
        module: impl Into<String>,
        code: DegradedCode,
        message: impl Into<String>,
        recovery_action: impl Into<String>,
    ) {
        let module = module.into();
        let entry = DegradedCapability {
            module: module.clone(),
            code: code as i32,
            message: message.into(),
            recovery_action: recovery_action.into(),
        };
        self.modules.write_unpoisoned().insert(module, entry);
    }

    /// Clears a previously degraded module once it recovers.
    pub fn recover(&self, module: &str) {
        self.modules.write_unpoisoned().remove(module);
    }

    /// Registers a dynamic read-only probe whose degraded entries are merged into `snapshot()`.
    pub fn register_probe(
        &self,
        probe: impl Fn() -> Vec<DegradedCapability> + Send + Sync + 'static,
    ) {
        self.probes.write_unpoisoned().push(Arc::new(probe));
    }

    /// Returns a deterministically ordered snapshot of all degraded capabilities.
    pub fn snapshot(&self) -> Vec<DegradedCapability> {
        let mut merged = self.modules.read_unpoisoned().clone();
        let probes: Vec<DegradationProbe> = self.probes.read_unpoisoned().clone();
        for probe in probes {
            if let Ok(items) = catch_unwind(AssertUnwindSafe(|| probe())) {
                for item in items {
                    merged.insert(item.module.clone(), item);
                }
            }
        }
        merged.into_values().collect()
    }

    pub fn is_degraded(&self, module: &str) -> bool {
        if self.modules.read_unpoisoned().contains_key(module) {
            return true;
        }
        self.snapshot().iter().any(|item| item.module == module)
    }

    /// Runs a fallible non-core initialization or check inside a panic-safe supervision boundary.
    ///
    /// On error or panic, degrades ONLY `module` and returns `None`, allowing the daemon to keep
    /// serving all healthy capabilities.
    pub fn supervise_sync<T, E, F>(
        &self,
        module: &str,
        code: DegradedCode,
        recovery_action: &str,
        f: F,
    ) -> Option<T>
    where
        E: std::fmt::Display,
        F: FnOnce() -> Result<T, E>,
    {
        match catch_unwind(AssertUnwindSafe(f)) {
            Ok(Ok(value)) => {
                self.recover(module);
                Some(value)
            }
            Ok(Err(err)) => {
                self.degrade(module, code, err.to_string(), recovery_action);
                None
            }
            Err(_) => {
                self.degrade(
                    module,
                    code,
                    format!("Module '{module}' panicked during initialization."),
                    recovery_action,
                );
                None
            }
        }
    }
}

mod wire;
pub use wire::degraded_code_str;

fn find_migration_drift(path: &Path, plan: &SchemaPlan) -> Option<MigrationDrift> {
    if !path.exists() {
        return None;
    }
    let conn = open_query_only_existing(path, -1024, Duration::from_millis(500)).ok()?;
    let err = verify_migration_ledger(path, &conn, plan).err()?;
    err.migration_drift().cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supervise_sync_isolates_error_and_panic_without_affecting_other_modules() {
        let reg = SupervisionRegistry::new();

        let err_res: Option<()> = reg.supervise_sync(
            "bots_store",
            DegradedCode::StoreDegraded,
            "sigo doctor",
            || Err("corrupt sqlite header"),
        );
        assert!(err_res.is_none());
        assert!(reg.is_degraded("bots_store"));

        let panic_res: Option<()> = reg.supervise_sync(
            "watcher",
            DegradedCode::WatcherDegraded,
            "sigo daemon restart",
            || -> Result<(), &str> { panic!("boom") },
        );
        assert!(panic_res.is_none());

        let healthy = reg.supervise_sync(
            "healthy_mod",
            DegradedCode::StoreDegraded,
            "sigo doctor",
            || -> Result<u32, &str> { Ok(42) },
        );
        assert_eq!(healthy, Some(42));
        assert!(!reg.is_degraded("healthy_mod"));

        let snap = reg.snapshot();
        assert_eq!(snap.len(), 2);
        assert_eq!(snap[0].module, "bots_store");
        assert_eq!(snap[0].code, DegradedCode::StoreDegraded as i32);
        assert_eq!(snap[0].recovery_action, "sigo doctor");
        assert_eq!(snap[1].module, "watcher");

        reg.recover("bots_store");
        assert_eq!(reg.snapshot().len(), 1);
    }
}
