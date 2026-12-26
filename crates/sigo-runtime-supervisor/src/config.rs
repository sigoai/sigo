use std::path::PathBuf;
use std::time::Duration;

use sigo_host_state::{DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS};
use sigo_types::id::EnvironmentId;

/// Default Runtime idle exit window (7 minutes, within the ADR-0072 5..10 min range).
const DEFAULT_RUNTIME_IDLE_MS: u64 = 7 * 60 * 1000;

/// Environment variable overriding the Runtime idle exit timeout in milliseconds (for testing).
const ENV_RUNTIME_IDLE_MS: &str = "SIGO_RUNTIME_IDLE_MS";

/// Environment variable overriding the Runtime executable path (for crash/unavailability testing).
const ENV_RUNTIME_EXECUTABLE: &str = "SIGO_RUNTIME_EXECUTABLE";

/// Environment variables overriding ADR-0068 Runtime crash backoff bounds in milliseconds.
const ENV_RUNTIME_RETRY_BASE_MS: &str = "SIGO_RUNTIME_RETRY_BASE_MS";
const ENV_RUNTIME_RETRY_MAX_MS: &str = "SIGO_RUNTIME_RETRY_MAX_MS";

/// Configuration for the on-demand Runtime child.
#[derive(Debug, Clone)]
pub struct RuntimeSupervisorConfig {
    pub state_dir: PathBuf,
    pub fallback_environment_id: EnvironmentId,
    pub executable: Option<PathBuf>,
    pub idle_timeout: Duration,
    pub retry_base_ms: u64,
    pub retry_max_ms: u64,
}

impl RuntimeSupervisorConfig {
    pub fn from_env(state_dir: PathBuf, fallback_environment_id: EnvironmentId) -> Self {
        let idle_ms = std::env::var(ENV_RUNTIME_IDLE_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_RUNTIME_IDLE_MS)
            .max(50);
        let executable = std::env::var_os(ENV_RUNTIME_EXECUTABLE)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let retry_base_ms = std::env::var(ENV_RUNTIME_RETRY_BASE_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_FIRST_RETRY_MS);
        let retry_max_ms = std::env::var(ENV_RUNTIME_RETRY_MAX_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v >= retry_base_ms)
            .unwrap_or(DEFAULT_MAX_RETRY_MS.max(retry_base_ms));

        Self {
            state_dir,
            fallback_environment_id,
            executable,
            idle_timeout: Duration::from_millis(idle_ms),
            retry_base_ms,
            retry_max_ms,
        }
    }
}
/// Environment override for the deterministic Drain deadline in milliseconds (default 3000).
const ENV_RUNTIME_DRAIN_MS: &str = "SIGO_RUNTIME_DRAIN_MS";

/// Environment override for the SIGTERM grace window in milliseconds (default 2000).
const ENV_RUNTIME_SIGTERM_GRACE_MS: &str = "SIGO_RUNTIME_SIGTERM_GRACE_MS";

const DEFAULT_RUNTIME_DRAIN_TIMEOUT_MS: u64 = 3_000;
const DEFAULT_RUNTIME_SIGTERM_GRACE_MS: u64 = 2_000;

fn env_millis(name: &str, default_ms: u64) -> Duration {
    let millis = std::env::var(name)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|&value| value > 0)
        .unwrap_or(default_ms)
        .min(60_000);
    Duration::from_millis(millis)
}

pub fn drain_timeout() -> Duration {
    env_millis(ENV_RUNTIME_DRAIN_MS, DEFAULT_RUNTIME_DRAIN_TIMEOUT_MS)
}

pub fn sigterm_grace() -> Duration {
    env_millis(
        ENV_RUNTIME_SIGTERM_GRACE_MS,
        DEFAULT_RUNTIME_SIGTERM_GRACE_MS,
    )
}
