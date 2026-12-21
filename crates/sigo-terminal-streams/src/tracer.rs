//! Optional low-overhead latency tracer for local terminal hop budget verification (`p99 <= 1 ms`).

use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sigo_types::sync::MutexExt;

pub struct LatencyTracer {
    enabled: AtomicBool,
    input_hops_ns: StdMutex<Vec<u64>>,
    output_hops_ns: StdMutex<Vec<u64>>,
}

impl LatencyTracer {
    pub fn from_env() -> Self {
        let enabled = std::env::var("SIGO_TRACE_LATENCY")
            .ok()
            .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
        Self::new(enabled)
    }

    pub fn new(enabled: bool) -> Self {
        Self {
            enabled: AtomicBool::new(enabled),
            input_hops_ns: StdMutex::new(Vec::new()),
            output_hops_ns: StdMutex::new(Vec::new()),
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Release);
    }

    #[inline]
    pub fn record_input_hop(&self, dur: Duration) {
        if self.enabled.load(Ordering::Acquire) {
            self.input_hops_ns
                .lock_unpoisoned()
                .push(u64::try_from(dur.as_nanos()).unwrap_or(u64::MAX));
        }
    }

    #[inline]
    pub fn record_output_hop(&self, dur: Duration) {
        if self.enabled.load(Ordering::Acquire) {
            self.output_hops_ns
                .lock_unpoisoned()
                .push(u64::try_from(dur.as_nanos()).unwrap_or(u64::MAX));
        }
    }

    pub fn snapshot(&self) -> (Vec<u64>, Vec<u64>) {
        let inp = self.input_hops_ns.lock_unpoisoned().clone();
        let out = self.output_hops_ns.lock_unpoisoned().clone();
        (inp, out)
    }
}
