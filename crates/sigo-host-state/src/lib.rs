//! Local Host daemon state, socket locations, startup health and supervision.
mod attempt_recovery;
mod core_discovery;
mod health;
mod paths;
mod supervisor;

pub use attempt_recovery::{
    has_unfinished_attempts, routine_recovery_needed, set_routine_recovery, set_unfinished_attempts,
};
pub use core_discovery::{local_core_directories, scan_local_core_sockets};
pub use health::{
    DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS, DaemonExitClass, RuntimeVersion,
    STARTUP_HEALTH_FILE, StartupHealth, read_startup_health, record_startup_failure,
    record_startup_serving, startup_retry_delay_ms, startup_retry_delay_ms_with_bounds,
};
pub use paths::{
    DAEMON_SOCKET_FILE, DEFAULT_STATE_DIR_NAME, ENV_HANDOFF_PATH, HANDOFF_STATE_FILE,
    MAX_DIRECT_SOCKET_PATH_BYTES, SocketEndpoint, SocketPermissionError, canonical_path,
    default_state_dir, ensure_private_socket_dir, fallback_socket_dir, inspect_native_socket,
    installed_state_dir, lasting_executable, now_ms_u64, resolve_socket_endpoint,
    runtime_store_dir,
};
pub use supervisor::{DegradedCapability, DegradedCode, SupervisionRegistry, degraded_code_str};

/// Activity of the local Host, published by the runtime supervisor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostActivity {
    Idle,
    BotTurnRunning,
}
