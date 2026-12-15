//! Per-module supervision boundary for non-core daemon capabilities (ADR-0068, ADR-0072).

use std::collections::BTreeMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, RwLock};

use sigo_protocol::environment::v1::{DegradedCapability, DegradedCapabilityCode};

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

    /// Marks `module` as degraded with a stable capability code and recovery action.
    pub fn degrade(
        &self,
        module: impl Into<String>,
        code: DegradedCapabilityCode,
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
        self.modules
            .write()
            .expect("supervision registry poisoned")
            .insert(module, entry);
    }

    /// Clears a previously degraded module once it recovers.
    pub fn recover(&self, module: &str) {
        self.modules
            .write()
            .expect("supervision registry poisoned")
            .remove(module);
    }

    /// Registers a dynamic read-only probe whose degraded entries are merged into `snapshot()`.
    pub fn register_probe(
        &self,
        probe: impl Fn() -> Vec<DegradedCapability> + Send + Sync + 'static,
    ) {
        self.probes
            .write()
            .expect("supervision probes poisoned")
            .push(Arc::new(probe));
    }

    /// Returns a deterministically ordered snapshot of all degraded capabilities.
    pub fn snapshot(&self) -> Vec<DegradedCapability> {
        let mut merged = self
            .modules
            .read()
            .expect("supervision registry poisoned")
            .clone();
        let probes: Vec<DegradationProbe> = self
            .probes
            .read()
            .expect("supervision probes poisoned")
            .clone();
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
        if self
            .modules
            .read()
            .expect("supervision registry poisoned")
            .contains_key(module)
        {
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
        code: DegradedCapabilityCode,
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

/// Stable snake_case diagnostic code string for `DegradedCapabilityCode`.
pub fn degraded_code_str(code: i32) -> &'static str {
    match DegradedCapabilityCode::try_from(code) {
        Ok(DegradedCapabilityCode::CoreUnavailable) => "core_unavailable",
        Ok(DegradedCapabilityCode::RelayDisconnected) => "relay_disconnected",
        Ok(DegradedCapabilityCode::CredentialUnavailable) => "credential_unavailable",
        Ok(DegradedCapabilityCode::StoreDegraded) => "store_degraded",
        Ok(DegradedCapabilityCode::WatcherDegraded) => "watcher_degraded",
        Ok(DegradedCapabilityCode::RuntimeUnavailable) => "runtime_unavailable",
        _ => "degraded",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supervise_sync_isolates_error_and_panic_without_affecting_other_modules() {
        let reg = SupervisionRegistry::new();

        let err_res: Option<()> = reg.supervise_sync(
            "bots_store",
            DegradedCapabilityCode::StoreDegraded,
            "sigo doctor",
            || Err("corrupt sqlite header"),
        );
        assert!(err_res.is_none());
        assert!(reg.is_degraded("bots_store"));

        let panic_res: Option<()> = reg.supervise_sync(
            "watcher",
            DegradedCapabilityCode::WatcherDegraded,
            "sigo daemon restart",
            || -> Result<(), &str> { panic!("boom") },
        );
        assert!(panic_res.is_none());

        let healthy = reg.supervise_sync(
            "healthy_mod",
            DegradedCapabilityCode::StoreDegraded,
            "sigo doctor",
            || -> Result<u32, &str> { Ok(42) },
        );
        assert_eq!(healthy, Some(42));
        assert!(!reg.is_degraded("healthy_mod"));

        let snap = reg.snapshot();
        assert_eq!(snap.len(), 2);
        assert_eq!(snap[0].module, "bots_store");
        assert_eq!(snap[0].code, DegradedCapabilityCode::StoreDegraded as i32);
        assert_eq!(snap[0].recovery_action, "sigo doctor");
        assert_eq!(snap[1].module, "watcher");

        reg.recover("bots_store");
        assert_eq!(reg.snapshot().len(), 1);
    }
}
