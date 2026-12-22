//! Lifecycle of the Web surface host: the one WebKit view per window that carries every Web
//! surface (ADR-0093).
//!
//! Pure state machine. `WebSurfaceController` owns the only instance and performs the returned
//! effects; WebKit callbacks carry the generation they were created for, so an event from a
//! replaced view cannot change the current one.

use std::time::{Duration, Instant};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};

/// Loading longer than this tells the user it is slow; the load itself continues.
pub(crate) const SLOW_AFTER: Duration = Duration::from_secs(10);
/// A second WebKit crash within this window stops automatic reloads.
const CRASH_WINDOW: Duration = Duration::from_secs(60);
const MAX_RETRY_DELAY: Duration = Duration::from_secs(15);

/// Why the Web surface host cannot show content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
pub enum WebHostFailure {
    /// Development build started without a launch configuration.
    OriginMissing,
    /// Installed app without its bundled Web app.
    BundleMissing,
    /// The Web app could not be loaded.
    Unreachable,
    /// The WebKit content process crashed repeatedly.
    Crashed,
}

impl WebHostFailure {
    /// Whether loading again can succeed without changing the installation.
    fn is_recoverable(self) -> bool {
        matches!(self, Self::Unreachable | Self::Crashed)
    }
}

/// What the Web surface host is doing.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
pub enum WebHostPhase {
    /// No Web surface was requested yet.
    #[default]
    Dormant,
    Loading {
        slow: bool,
    },
    Ready,
    Failed {
        reason: WebHostFailure,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(
    not(any(target_os = "macos", test)),
    expect(
        dead_code,
        reason = "only the macOS view reports failures and unmounts"
    )
)]
pub(crate) enum WebHostEvent {
    /// A Web surface or palette search needs the host.
    Demanded,
    /// The document answered over the bridge.
    BridgeReady,
    SlowTimerElapsed,
    LoadFailed(WebHostFailure),
    ProcessCrashed {
        at: Instant,
    },
    RetryTimerElapsed,
    /// The user asked to load again.
    RetryRequested,
    /// The account or its storage changed, so the view must be replaced.
    Replaced,
    /// The window and its view are gone.
    Unmounted,
}

/// Work the owner performs after a transition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WebHostEffect {
    None,
    /// Build a new view for the current generation and start the slow timer.
    Build,
    /// Send `RetryTimerElapsed` for the current generation after the delay.
    RetryAfter(Duration),
}

#[derive(Debug, Default)]
pub(crate) struct WebHost {
    phase: WebHostPhase,
    generation: u64,
    failed_attempts: u32,
    last_crash: Option<Instant>,
}

impl WebHost {
    pub(crate) fn phase(&self) -> WebHostPhase {
        self.phase
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation
    }

    pub(crate) fn is_ready(&self) -> bool {
        self.phase == WebHostPhase::Ready
    }

    /// Applies an event raised by the view of `generation`, ignoring replaced views.
    pub(crate) fn apply_from(&mut self, generation: u64, event: WebHostEvent) -> WebHostEffect {
        if generation == self.generation {
            self.apply(event)
        } else {
            WebHostEffect::None
        }
    }

    pub(crate) fn apply(&mut self, event: WebHostEvent) -> WebHostEffect {
        use WebHostEvent as Event;
        use WebHostPhase as Phase;

        match (self.phase, event) {
            (Phase::Dormant, Event::Demanded) => self.load(),
            (Phase::Loading { .. } | Phase::Failed { .. }, Event::BridgeReady) => {
                self.phase = Phase::Ready;
                self.failed_attempts = 0;
                WebHostEffect::None
            }
            (Phase::Loading { .. }, Event::SlowTimerElapsed) => {
                self.phase = Phase::Loading { slow: true };
                WebHostEffect::None
            }
            (Phase::Loading { .. } | Phase::Failed { .. }, Event::LoadFailed(reason)) => {
                self.fail(reason)
            }
            (Phase::Loading { .. } | Phase::Ready, Event::ProcessCrashed { at }) => {
                let repeated = self
                    .last_crash
                    .replace(at)
                    .is_some_and(|last| at.saturating_duration_since(last) < CRASH_WINDOW);
                if repeated {
                    self.phase = Phase::Failed {
                        reason: WebHostFailure::Crashed,
                    };
                    WebHostEffect::None
                } else {
                    self.load()
                }
            }
            // Keep showing the failure while a background attempt runs, so the view does not
            // flicker between loading and failed.
            (Phase::Failed { reason }, Event::RetryTimerElapsed) if reason.is_recoverable() => {
                self.build()
            }
            (Phase::Failed { reason }, Event::RetryRequested) if reason.is_recoverable() => {
                self.failed_attempts = 0;
                self.last_crash = None;
                self.load()
            }
            (Phase::Loading { slow: true }, Event::RetryRequested) => self.load(),
            (Phase::Loading { .. } | Phase::Ready | Phase::Failed { .. }, Event::Replaced) => {
                self.failed_attempts = 0;
                self.load()
            }
            (_, Event::Unmounted) => {
                *self = Self {
                    generation: self.generation + 1,
                    ..Self::default()
                };
                WebHostEffect::None
            }
            _ => WebHostEffect::None,
        }
    }

    fn load(&mut self) -> WebHostEffect {
        self.phase = WebHostPhase::Loading { slow: false };
        self.build()
    }

    fn build(&mut self) -> WebHostEffect {
        self.generation += 1;
        WebHostEffect::Build
    }

    fn fail(&mut self, reason: WebHostFailure) -> WebHostEffect {
        self.phase = WebHostPhase::Failed { reason };
        if reason != WebHostFailure::Unreachable {
            return WebHostEffect::None;
        }
        let delay = Duration::from_secs(1 << self.failed_attempts.min(4)).min(MAX_RETRY_DELAY);
        self.failed_attempts += 1;
        WebHostEffect::RetryAfter(delay)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FAILED: WebHostEvent = WebHostEvent::LoadFailed(WebHostFailure::Unreachable);

    fn loading() -> WebHost {
        let mut host = WebHost::default();
        assert_eq!(host.apply(WebHostEvent::Demanded), WebHostEffect::Build);
        host
    }

    fn ready() -> WebHost {
        let mut host = loading();
        host.apply(WebHostEvent::BridgeReady);
        assert!(host.is_ready());
        host
    }

    #[test]
    fn demand_loads_once() {
        let mut host = loading();
        assert_eq!(host.phase(), WebHostPhase::Loading { slow: false });
        assert_eq!(host.apply(WebHostEvent::Demanded), WebHostEffect::None);
        assert_eq!(host.generation(), 1);
    }

    #[test]
    fn a_slow_load_can_still_finish_or_be_restarted() {
        let mut host = loading();
        host.apply(WebHostEvent::SlowTimerElapsed);
        assert_eq!(host.phase(), WebHostPhase::Loading { slow: true });
        host.apply(WebHostEvent::BridgeReady);
        assert!(host.is_ready());

        let mut host = loading();
        assert_eq!(
            host.apply(WebHostEvent::RetryRequested),
            WebHostEffect::None
        );
        host.apply(WebHostEvent::SlowTimerElapsed);
        assert_eq!(
            host.apply(WebHostEvent::RetryRequested),
            WebHostEffect::Build
        );
    }

    #[test]
    fn unreachable_retries_with_capped_backoff_and_keeps_showing_the_failure() {
        let mut host = loading();
        for seconds in [1, 2, 4, 8, 15, 15] {
            assert_eq!(
                host.apply(FAILED),
                WebHostEffect::RetryAfter(Duration::from_secs(seconds))
            );
            assert_eq!(
                host.apply(WebHostEvent::RetryTimerElapsed),
                WebHostEffect::Build
            );
            assert_eq!(
                host.phase(),
                WebHostPhase::Failed {
                    reason: WebHostFailure::Unreachable
                }
            );
        }
        host.apply(WebHostEvent::BridgeReady);
        assert!(host.is_ready());
    }

    #[test]
    fn a_missing_web_app_is_not_retried() {
        for reason in [WebHostFailure::OriginMissing, WebHostFailure::BundleMissing] {
            let mut host = loading();
            assert_eq!(
                host.apply(WebHostEvent::LoadFailed(reason)),
                WebHostEffect::None
            );
            assert_eq!(
                host.apply(WebHostEvent::RetryRequested),
                WebHostEffect::None
            );
        }
    }

    #[test]
    fn one_crash_reloads_and_a_second_within_a_minute_stops() {
        let start = Instant::now();
        let crash = |seconds| WebHostEvent::ProcessCrashed {
            at: start + Duration::from_secs(seconds),
        };
        let mut host = ready();
        assert_eq!(host.apply(crash(0)), WebHostEffect::Build);
        host.apply(WebHostEvent::BridgeReady);
        assert_eq!(host.apply(crash(61)), WebHostEffect::Build);
        host.apply(WebHostEvent::BridgeReady);
        assert_eq!(host.apply(crash(90)), WebHostEffect::None);
        assert_eq!(
            host.phase(),
            WebHostPhase::Failed {
                reason: WebHostFailure::Crashed
            }
        );
        assert_eq!(
            host.apply(WebHostEvent::RetryRequested),
            WebHostEffect::Build
        );
    }

    #[test]
    fn events_from_a_replaced_view_are_ignored() {
        let mut host = ready();
        let old = host.generation();
        assert_eq!(host.apply(WebHostEvent::Replaced), WebHostEffect::Build);
        for event in [WebHostEvent::BridgeReady, FAILED] {
            assert_eq!(host.apply_from(old, event), WebHostEffect::None);
            assert_eq!(host.phase(), WebHostPhase::Loading { slow: false });
        }
        host.apply_from(host.generation(), WebHostEvent::BridgeReady);
        assert!(host.is_ready());
    }

    #[test]
    fn replacing_before_demand_keeps_webkit_cold() {
        let mut host = WebHost::default();
        assert_eq!(host.apply(WebHostEvent::Replaced), WebHostEffect::None);
        assert_eq!(host.phase(), WebHostPhase::Dormant);
    }

    #[test]
    fn closing_the_window_returns_to_dormant_and_retires_the_view() {
        let mut host = ready();
        let old = host.generation();
        host.apply(WebHostEvent::Unmounted);
        assert_eq!(host.phase(), WebHostPhase::Dormant);
        assert_ne!(host.generation(), old);
        assert_eq!(host.apply(WebHostEvent::Demanded), WebHostEffect::Build);
    }
}
