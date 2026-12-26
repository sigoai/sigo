//! Per-module supervision boundary for non-core daemon capabilities (ADR-0068, ADR-0072).

use sigo_types::sync::RwLockExt;
use std::collections::BTreeMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, RwLock};

/// Stable domain codes shared by the Host daemon and its supervised modules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum DegradedCode {
    CoreUnavailable = 1,
    RelayDisconnected = 2,
    CredentialUnavailable = 3,
    StoreDegraded = 4,
    WatcherDegraded = 5,
    RuntimeUnavailable = 6,
}

/// A degraded module and the action that restores it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DegradedCapability {
    pub module: String,
    pub code: DegradedCode,
    pub message: String,
    pub recovery_action: String,
}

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
        code: DegradedCode,
        message: impl Into<String>,
        recovery_action: impl Into<String>,
    ) {
        let module = module.into();
        let entry = DegradedCapability {
            module: module.clone(),
            code,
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

/// Resolves a reported code for diagnostics, including unknown future codes.
pub fn degraded_code_str(code: i32) -> &'static str {
    match code {
        value if value == DegradedCode::CoreUnavailable as i32 => "core_unavailable",
        value if value == DegradedCode::RelayDisconnected as i32 => "relay_disconnected",
        value if value == DegradedCode::CredentialUnavailable as i32 => "credential_unavailable",
        value if value == DegradedCode::StoreDegraded as i32 => "store_degraded",
        value if value == DegradedCode::WatcherDegraded as i32 => "watcher_degraded",
        value if value == DegradedCode::RuntimeUnavailable as i32 => "runtime_unavailable",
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
        assert_eq!(snap[0].code, DegradedCode::StoreDegraded);
        assert_eq!(snap[0].recovery_action, "sigo doctor");
        assert_eq!(snap[1].module, "watcher");

        reg.recover("bots_store");
        assert_eq!(reg.snapshot().len(), 1);
    }
}
