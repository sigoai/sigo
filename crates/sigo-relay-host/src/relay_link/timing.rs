use std::time::Duration;
/// Configurable timing knobs for Relay heartbeat, wake detection, and fast reconnect.
#[derive(Debug, Clone)]
pub(super) struct RelayTimingConfig {
    pub heartbeat_interval: Duration,
    pub pong_timeout: Duration,
    pub wake_probe_timeout: Duration,
    pub wake_check_interval: Duration,
    pub initial_reconnect_delay: Duration,
    pub max_reconnect_delay: Duration,
    pub connect_timeout: Duration,
}

impl Default for RelayTimingConfig {
    fn default() -> Self {
        Self {
            heartbeat_interval: Duration::from_secs(10),
            pong_timeout: Duration::from_millis(2_500),
            wake_probe_timeout: Duration::from_millis(400),
            wake_check_interval: Duration::from_secs(1),
            initial_reconnect_delay: Duration::from_millis(50),
            max_reconnect_delay: Duration::from_secs(8),
            connect_timeout: Duration::from_secs(5),
        }
    }
}
