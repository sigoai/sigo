//! Property-test budgets without a `proptest` dependency (ADR-0085 section 1).

use std::env;

/// How expensive one case of a property test is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PropTier {
    /// Pure codec, parser, or state-machine step.
    Unit,
    /// Multi-step simulation.
    Sim,
}

/// Values to copy into `proptest`'s `ProptestConfig`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PropBudget {
    pub cases: u32,
    pub max_shrink_iters: u32,
    pub max_shrink_time_ms: u32,
}

/// Returns the budget for `tier` under `SIGO_PROPTEST_PROFILE` (`fast` by default, or `deep`).
///
/// An explicit `PROPTEST_CASES` always overrides the case count. Unrecognized values fall back to
/// the default and print a warning.
pub fn prop_budget(tier: PropTier) -> PropBudget {
    let deep = match env::var("SIGO_PROPTEST_PROFILE").as_deref() {
        Ok("deep") => true,
        Ok("fast" | "") | Err(env::VarError::NotPresent) => false,
        other => {
            eprintln!("Ignoring unknown SIGO_PROPTEST_PROFILE {other:?}; using fast.");
            false
        }
    };
    let (cases, max_shrink_iters, max_shrink_time_ms) = match (deep, tier) {
        (false, PropTier::Unit) => (64, 1_024, 10_000),
        (false, PropTier::Sim) => (32, 1_024, 10_000),
        (true, PropTier::Unit) => (1_024, 4_096, 30_000),
        (true, PropTier::Sim) => (256, 4_096, 30_000),
    };
    PropBudget {
        cases: explicit_cases().unwrap_or(cases),
        max_shrink_iters,
        max_shrink_time_ms,
    }
}

fn explicit_cases() -> Option<u32> {
    let raw = env::var("PROPTEST_CASES").ok()?;
    let cases = raw.parse().ok();
    if cases.is_none() {
        eprintln!("Ignoring invalid PROPTEST_CASES {raw:?}.");
    }
    cases
}
