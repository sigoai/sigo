//! Lightweight process-wide measurement counters for Environment client liveness probes.
//!
//! Production code increments atomic counters at the RPC boundary so the Desktop idle/recovery
//! benchmark (SIGO-1140) can observe periodic probes without adding behavior. Downstream tickets
//! drive these deltas to zero on healthy connections (ADR-0093).

use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

/// Monotonic counters for Environment client connection and RPC probes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentClientMetrics {
    /// Transport connection attempts (`attempt_connect_once`).
    pub connect_attempts: u64,
    /// `EnvironmentService/Hello` handshakes sent on connect.
    pub hello_calls: u64,
    /// Explicit `EnvironmentService/Ping` liveness checks.
    pub ping_calls: u64,
    /// `EnvironmentService/Status` calls.
    pub status_calls: u64,
    /// `EnvironmentService/Diagnostics` calls.
    pub diagnostics_calls: u64,
    /// `CoreManagementService/GetCoreState` calls.
    pub core_state_calls: u64,
    /// Explicit reconnect requests from upper layers.
    pub reconnect_requests: u64,
    /// Times a Secure channel was replaced more than three times within a minute.
    pub generation_churns: u64,
}

static CONNECT_ATTEMPTS: AtomicU64 = AtomicU64::new(0);
static HELLO_CALLS: AtomicU64 = AtomicU64::new(0);
static PING_CALLS: AtomicU64 = AtomicU64::new(0);
static STATUS_CALLS: AtomicU64 = AtomicU64::new(0);
static DIAGNOSTICS_CALLS: AtomicU64 = AtomicU64::new(0);
static CORE_STATE_CALLS: AtomicU64 = AtomicU64::new(0);
static RECONNECT_REQUESTS: AtomicU64 = AtomicU64::new(0);
static GENERATION_CHURNS: AtomicU64 = AtomicU64::new(0);

fn increment(counter: &AtomicU64) {
    let _ = counter.fetch_add(1, Ordering::Relaxed);
}

/// Records one transport connection attempt.
pub fn record_connect_attempt() {
    increment(&CONNECT_ATTEMPTS);
}

/// Records one `EnvironmentService/Hello` handshake.
pub fn record_hello_call() {
    increment(&HELLO_CALLS);
}

/// Records one `EnvironmentService/Ping` liveness check.
pub fn record_ping_call() {
    increment(&PING_CALLS);
}

/// Records one `EnvironmentService/Status` call.
pub fn record_status_call() {
    increment(&STATUS_CALLS);
}

/// Records one `EnvironmentService/Diagnostics` call.
pub fn record_diagnostics_call() {
    increment(&DIAGNOSTICS_CALLS);
}

/// Records one `CoreManagementService/GetCoreState` call.
pub fn record_core_state_call() {
    increment(&CORE_STATE_CALLS);
}

/// Records one explicit reconnect request.
pub fn record_reconnect_request() {
    increment(&RECONNECT_REQUESTS);
}

/// Records that connection generations followed each other too fast.
pub(crate) fn record_generation_churn() {
    increment(&GENERATION_CHURNS);
}

/// Returns the current monotonic Environment client metrics snapshot.
#[must_use]
pub fn snapshot() -> EnvironmentClientMetrics {
    EnvironmentClientMetrics {
        connect_attempts: CONNECT_ATTEMPTS.load(Ordering::Relaxed),
        hello_calls: HELLO_CALLS.load(Ordering::Relaxed),
        ping_calls: PING_CALLS.load(Ordering::Relaxed),
        status_calls: STATUS_CALLS.load(Ordering::Relaxed),
        diagnostics_calls: DIAGNOSTICS_CALLS.load(Ordering::Relaxed),
        core_state_calls: CORE_STATE_CALLS.load(Ordering::Relaxed),
        reconnect_requests: RECONNECT_REQUESTS.load(Ordering::Relaxed),
        generation_churns: GENERATION_CHURNS.load(Ordering::Relaxed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_each_probe_counter_monotonically() {
        let before = snapshot();
        record_connect_attempt();
        record_hello_call();
        record_ping_call();
        record_status_call();
        record_diagnostics_call();
        record_core_state_call();
        record_reconnect_request();
        let after = snapshot();
        assert!(after.connect_attempts > before.connect_attempts);
        assert!(after.hello_calls > before.hello_calls);
        assert!(after.ping_calls > before.ping_calls);
        assert!(after.status_calls > before.status_calls);
        assert!(after.diagnostics_calls > before.diagnostics_calls);
        assert!(after.core_state_calls > before.core_state_calls);
        assert!(after.reconnect_requests > before.reconnect_requests);
    }
}
