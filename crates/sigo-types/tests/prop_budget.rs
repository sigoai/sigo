use std::env;
use std::process::Command;

use sigo_types::test_support::{PropBudget, PropTier, prop_budget};

const CHILD_MARKER: &str = "SIGO_TYPES_PROP_BUDGET_CHILD";

/// Child-process half of [`budgets`]: prints both tiers under the environment it was given.
#[test]
fn print_budgets_for_parent() {
    if env::var_os(CHILD_MARKER).is_some() {
        for tier in [PropTier::Unit, PropTier::Sim] {
            let PropBudget {
                cases,
                max_shrink_iters,
                max_shrink_time_ms,
            } = prop_budget(tier);
            println!("\nbudget {cases} {max_shrink_iters} {max_shrink_time_ms}");
        }
    }
}

/// Runs `prop_budget` in a child process, because mutating this process's environment is unsafe.
fn budgets(vars: &[(&str, &str)]) -> Vec<String> {
    let output = Command::new(env::current_exe().unwrap())
        .args(["--exact", "print_budgets_for_parent", "--nocapture"])
        .env_remove("PROPTEST_CASES")
        .env_remove("SIGO_PROPTEST_PROFILE")
        .env(CHILD_MARKER, "1")
        .envs(vars.iter().copied())
        .output()
        .unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .filter_map(|line| line.strip_prefix("budget ").map(str::to_owned))
        .collect()
}

#[test]
fn fast_is_the_default_profile() {
    let fast = ["64 1024 10000", "32 1024 10000"];
    assert_eq!(budgets(&[]), fast);
    assert_eq!(budgets(&[("SIGO_PROPTEST_PROFILE", "fast")]), fast);
    assert_eq!(budgets(&[("SIGO_PROPTEST_PROFILE", "unknown")]), fast);
}

#[test]
fn deep_profile_raises_every_limit() {
    assert_eq!(
        budgets(&[("SIGO_PROPTEST_PROFILE", "deep")]),
        ["1024 4096 30000", "256 4096 30000"]
    );
}

#[test]
fn explicit_proptest_cases_always_wins() {
    assert_eq!(
        budgets(&[("PROPTEST_CASES", "7")]),
        ["7 1024 10000", "7 1024 10000"]
    );
    assert_eq!(
        budgets(&[("PROPTEST_CASES", "7"), ("SIGO_PROPTEST_PROFILE", "deep")]),
        ["7 4096 30000", "7 4096 30000"]
    );
}
