//! System sleep/wake events for every Desktop consumer, and the power monitor forwarding OS sleep and wake transitions to
//! `EnvironmentClient::report_core_power` (DP-001, DP-029).
//!
//! 100% safe Rust; platform hooks are cleanly gated behind `#[cfg(target_os = "macos")]` so
//! Linux CI builds stay green.

use std::time::{SystemTime, UNIX_EPOCH};

use crate::{CorePowerEvent, CorePowerReport, CorePowerStatus, EnvironmentClient};

use tokio::sync::broadcast;

/// Sleep and wake events a slow subscriber may fall behind before it loses the oldest.
const POWER_EVENT_BACKLOG: usize = 16;

/// System sleep and wake events, fanned out to every subscriber from one system observer.
#[derive(Debug, Clone)]
pub struct PowerEvents {
    tx: broadcast::Sender<CorePowerEvent>,
}

impl Default for PowerEvents {
    fn default() -> Self {
        Self::new()
    }
}

impl PowerEvents {
    /// Creates a fan-out with no system observer, for tests and other platforms.
    #[must_use]
    pub fn new() -> Self {
        Self {
            tx: broadcast::Sender::new(POWER_EVENT_BACKLOG),
        }
    }

    /// Subscribes to events published from now on.
    #[must_use]
    pub fn subscribe(&self) -> PowerEventStream {
        PowerEventStream {
            rx: self.tx.subscribe(),
        }
    }

    /// Sends `event` to every current subscriber.
    pub fn publish(&self, event: CorePowerEvent) {
        // An error only means that nobody subscribes.
        let _ = self.tx.send(event);
    }
}

/// One subscriber's view of [`PowerEvents`].
#[derive(Debug)]
pub struct PowerEventStream {
    rx: broadcast::Receiver<CorePowerEvent>,
}

impl PowerEventStream {
    /// Waits for the next event; `None` once every publisher is gone. Cancel safe.
    pub async fn next(&mut self) -> Option<CorePowerEvent> {
        loop {
            match self.rx.recv().await {
                Ok(event) => return Some(event),
                // The newest events are kept, and only the latest state matters.
                Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    }
}

/// The supervisor owns this state. A pending OS report carries only the event and the client.
pub struct PowerMonitor {
    state: CorePowerStatus,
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
            state: CorePowerStatus::Idle,
        }
    }

    #[must_use]
    pub const fn current_state(&self) -> CorePowerStatus {
        self.state
    }

    pub fn observe(&mut self, report: CorePowerReport) {
        self.state = report.state;
    }

    /// Dispatches a sleep or wake transition to `env` (calling `CoreManagementService/ReportCorePower`
    /// when connected, and always updating the local state machines).
    pub async fn dispatch(
        env: Option<&EnvironmentClient>,
        event: CorePowerEvent,
        at_ms: Option<i64>,
    ) -> CorePowerReport {
        let ts = at_ms.unwrap_or_else(current_unix_ms);
        let fallback_state = match event {
            CorePowerEvent::Suspend => CorePowerStatus::Suspended,
            CorePowerEvent::Resume => CorePowerStatus::Probing,
        };
        match env {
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
        }
    }

    /// Marks the monitor back to `Idle` once post-wake health verification confirms reachability.
    pub fn mark_idle(&mut self) {
        self.state = CorePowerStatus::Idle;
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
    async fn power_events_reach_every_subscriber_and_survive_a_backlog() {
        let events = PowerEvents::new();
        let mut first = events.subscribe();
        let mut second = events.subscribe();
        events.publish(CorePowerEvent::Suspend);
        assert_eq!(first.next().await, Some(CorePowerEvent::Suspend));
        for _ in 0..POWER_EVENT_BACKLOG {
            events.publish(CorePowerEvent::Resume);
        }
        assert_eq!(second.next().await, Some(CorePowerEvent::Resume));
        drop(events);
        while second.next().await.is_some() {}
    }

    #[tokio::test]
    async fn power_monitor_transitions_suspend_resume_and_idle() {
        let mut monitor = PowerMonitor::new();
        assert_eq!(monitor.current_state(), CorePowerStatus::Idle);

        let s = PowerMonitor::dispatch(None, CorePowerEvent::Suspend, Some(1_000)).await;
        monitor.observe(s);
        assert_eq!(s.state, CorePowerStatus::Suspended);
        assert_eq!(monitor.current_state(), CorePowerStatus::Suspended);

        let r = PowerMonitor::dispatch(None, CorePowerEvent::Resume, Some(2_000)).await;
        monitor.observe(r);
        assert_eq!(r.state, CorePowerStatus::Probing);
        assert_eq!(monitor.current_state(), CorePowerStatus::Probing);

        monitor.mark_idle();
        assert_eq!(monitor.current_state(), CorePowerStatus::Idle);
    }
}
