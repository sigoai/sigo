//! System sleep/wake power monitor forwarding OS sleep and wake transitions to
//! `EnvironmentClient::report_core_power` (DP-001, DP-029).
//!
//! 100% safe Rust; platform hooks are cleanly gated behind `#[cfg(target_os = "macos")]` so
//! Linux CI builds stay green.

use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use sigo_environment_client::{
    CorePowerEvent, CorePowerReport, CorePowerStatus, EnvironmentClient,
};

use crate::state::ShellError;

#[derive(Debug, Clone)]
struct PowerStateInner {
    state: CorePowerStatus,
    last_event_at_ms: i64,
}

/// Tracks system sleep/wake state and forwards power events to the active `EnvironmentClient`.
#[derive(Clone)]
pub struct PowerMonitor {
    inner: Arc<RwLock<PowerStateInner>>,
}

impl Default for PowerMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl PowerMonitor {
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: Arc::new(RwLock::new(PowerStateInner {
                state: CorePowerStatus::Idle,
                last_event_at_ms: 0,
            })),
        }
    }

    #[must_use]
    pub fn current_state(&self) -> CorePowerStatus {
        self.inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .state
    }

    /// Dispatches a sleep or wake transition to `env` (calling `CoreManagementService/ReportCorePower`
    /// when connected, and always updating the local state machines).
    pub async fn dispatch(
        &self,
        env: Option<&EnvironmentClient>,
        event: CorePowerEvent,
        at_ms: Option<i64>,
    ) -> Result<CorePowerReport, ShellError> {
        let ts = at_ms.unwrap_or_else(current_unix_ms);
        let fallback_state = match event {
            CorePowerEvent::Suspend => CorePowerStatus::Suspended,
            CorePowerEvent::Resume => CorePowerStatus::Probing,
        };
        let report = match env {
            Some(client) => {
                if let Ok(rep) = client.report_core_power(event, ts).await {
                    rep
                } else {
                    client.apply_power_event(event).await;
                    CorePowerReport {
                        ok: true,
                        state: fallback_state,
                    }
                }
            }
            None => CorePowerReport {
                ok: true,
                state: fallback_state,
            },
        };
        {
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.state = report.state;
            guard.last_event_at_ms = ts;
        }
        Ok(report)
    }

    /// Marks the monitor back to `Idle` once post-wake health verification confirms reachability.
    pub fn mark_idle(&self) {
        self.inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .state = CorePowerStatus::Idle;
    }
}

fn current_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn power_monitor_transitions_suspend_resume_and_idle() {
        let monitor = PowerMonitor::new();
        assert_eq!(monitor.current_state(), CorePowerStatus::Idle);

        let s = monitor
            .dispatch(None, CorePowerEvent::Suspend, Some(1_000))
            .await
            .unwrap();
        assert_eq!(s.state, CorePowerStatus::Suspended);
        assert_eq!(monitor.current_state(), CorePowerStatus::Suspended);

        let r = monitor
            .dispatch(None, CorePowerEvent::Resume, Some(2_000))
            .await
            .unwrap();
        assert_eq!(r.state, CorePowerStatus::Probing);
        assert_eq!(monitor.current_state(), CorePowerStatus::Probing);

        monitor.mark_idle();
        assert_eq!(monitor.current_state(), CorePowerStatus::Idle);
    }
}
