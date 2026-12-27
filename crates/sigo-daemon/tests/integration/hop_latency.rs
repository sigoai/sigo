//! The `p99 <= 1 ms` budget of a terminal hop. Shared CI machines are too noisy to judge it, so it is
//! enforced only on the reference runner, which sets `SIGO_JUDGE_LATENCY` (ADR-0106). Everywhere else
//! the tests prove that every hop is recorded, and print what they measured.

use std::time::Duration;

const BUDGET: Duration = Duration::from_millis(1);
const WARM_UP_SAMPLES: usize = 20;

pub(crate) fn judged() -> bool {
    std::env::var_os("SIGO_JUDGE_LATENCY").is_some_and(|value| !value.is_empty())
}

/// Says why a latency test cannot run. The reference runner must not pass by skipping it.
pub(crate) fn skip(reason: &str) {
    assert!(!judged(), "latency was not measured: {reason}");
    eprintln!("skipping latency test: {reason}");
}

pub(crate) fn check(name: &str, input: Vec<u64>, output: Vec<u64>, min_samples: usize) {
    for (direction, mut hops) in [("input", input), ("output", output)] {
        assert!(
            hops.len() >= min_samples,
            "{name} recorded {} {direction} hops, expected {min_samples}",
            hops.len()
        );
        hops.drain(..WARM_UP_SAMPLES);
        hops.sort_unstable();
        let p50 = percentile(&hops, 50);
        let p99 = percentile(&hops, 99);
        eprintln!("HOP_LATENCY {name} {direction}: p50={p50:?} p99={p99:?}");
        assert!(
            !judged() || p99 <= BUDGET,
            "{name} {direction} hop p99 {p99:?} exceeded {BUDGET:?}"
        );
    }
}

/// Nearest-rank percentile of sorted samples in nanoseconds.
fn percentile(sorted: &[u64], percent: usize) -> Duration {
    let rank = (sorted.len() * percent).div_ceil(100).max(1);
    Duration::from_nanos(sorted[rank - 1])
}
