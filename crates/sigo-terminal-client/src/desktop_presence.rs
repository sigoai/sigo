//! Whether the user is at this computer, for Desktop Handoff (`DP-051`, ADR-0007).
//!
//! [`AwayTracker`] is the pure rule set; [`PresenceSources`] carries the system signals that feed
//! it. The macOS sources live in `appkit::presence` and `appkit::idle`.

use std::time::Duration;

use crate::HANDOFF_IDLE_MS;
use sigo_environment_client::CorePowerEvent;
use tokio::sync::watch;

use sigo_environment_client::PowerEventStream;

/// How often the presence watch samples the system idle state.
pub const PRESENCE_POLL: Duration = Duration::from_secs(15);

/// One reading of the system: is someone using this computer now?
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PresenceSample {
    /// Input arrived within [`HANDOFF_IDLE_MS`].
    Active,
    /// No input for at least [`HANDOFF_IDLE_MS`].
    Idle,
    /// The screen is locked, however recent the last input is.
    Locked,
}

impl PresenceSample {
    /// Classifies the time since the last input and the screen lock.
    #[must_use]
    pub fn new(idle: Duration, locked: bool) -> Self {
        if locked {
            Self::Locked
        } else if idle >= Duration::from_millis(HANDOFF_IDLE_MS) {
            Self::Idle
        } else {
            Self::Active
        }
    }

    const fn is_away(self) -> bool {
        matches!(self, Self::Idle | Self::Locked)
    }
}

/// Input events of [`AwayTracker`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PresenceInput {
    /// The screen locked.
    Lock,
    /// The screen unlocked.
    Unlock,
    /// The system is about to sleep.
    Suspend,
    /// The system woke up. Sleep without a screen lock sends no unlock, so waking samples again.
    Resume { sample: PresenceSample },
    /// The periodic sample.
    Poll { sample: PresenceSample },
}

/// Decides when the user leaves and comes back.
///
/// Lock, unlock and suspend apply at once. A polled sample applies only when it differs from the
/// previous one, so it never overrides an explicit lock or unlock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AwayTracker {
    sample: PresenceSample,
    away: bool,
}

impl AwayTracker {
    /// Starts from the first sample. The computer can already be idle or locked at launch, so read
    /// [`Self::is_away`] once for the initial state.
    #[must_use]
    pub const fn new(sample: PresenceSample) -> Self {
        Self {
            sample,
            away: sample.is_away(),
        }
    }

    /// Whether the user is away now.
    #[must_use]
    pub const fn is_away(&self) -> bool {
        self.away
    }

    /// Applies `input` and returns the new away state only when it flips.
    pub fn apply(&mut self, input: PresenceInput) -> Option<bool> {
        let next = match input {
            PresenceInput::Lock | PresenceInput::Suspend => true,
            PresenceInput::Unlock => false,
            PresenceInput::Resume { sample } => {
                self.sample = sample;
                sample.is_away()
            }
            PresenceInput::Poll { sample } => {
                if sample == self.sample {
                    return None;
                }
                self.sample = sample;
                sample.is_away()
            }
        };
        if next == self.away {
            return None;
        }
        self.away = next;
        Some(next)
    }
}

/// A screen lock transition reported by the system.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScreenLockEvent {
    Locked,
    Unlocked,
}

/// System signals that drive [`AwayTracker`]. A source that does not exist on this platform is a
/// closed channel.
pub struct PresenceSources {
    /// Reads the system idle and lock state now.
    pub sample: Box<dyn Fn() -> PresenceSample + Send>,
    /// Latest screen state, initially unknown. Bursts coalesce to the last notification, so an
    /// AppKit callback never waits for a consumer and the last unlock cannot be dropped.
    pub screen_lock: watch::Receiver<Option<ScreenLockEvent>>,
    /// System sleep and wake.
    pub power: PowerEventStream,
}

impl PresenceSources {
    /// Waits for the next lock, sleep or wake event. Pending forever once every source closed.
    pub async fn next_event(&mut self) -> PresenceInput {
        tokio::select! {
            Some(event) = async {
                self.screen_lock.changed().await.ok()?;
                *self.screen_lock.borrow_and_update()
            } => match event {
                ScreenLockEvent::Locked => PresenceInput::Lock,
                ScreenLockEvent::Unlocked => PresenceInput::Unlock,
            },
            Some(event) = self.power.next() => match event {
                CorePowerEvent::Suspend => PresenceInput::Suspend,
                CorePowerEvent::Resume => PresenceInput::Resume {
                    sample: (self.sample)(),
                },
            },
            else => std::future::pending().await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::PresenceSample::{Active, Idle, Locked};
    use super::*;

    #[tokio::test]
    async fn a_burst_of_notifications_preserves_the_final_unlock() {
        let (lock, screen_lock) = watch::channel(None);
        let mut sources = PresenceSources {
            sample: Box::new(|| Active),
            screen_lock,
            power: sigo_environment_client::PowerEvents::new().subscribe(),
        };
        lock.send_replace(Some(ScreenLockEvent::Locked));
        lock.send_replace(Some(ScreenLockEvent::Unlocked));
        drop(lock);
        assert_eq!(sources.next_event().await, PresenceInput::Unlock);
    }

    #[test]
    fn away_tracker_lock_marks_away_and_unlock_marks_back() {
        let mut tracker = AwayTracker::new(Active);
        assert_eq!(tracker.apply(PresenceInput::Lock), Some(true));
        assert_eq!(tracker.apply(PresenceInput::Unlock), Some(false));
    }

    #[test]
    fn away_tracker_suspend_marks_away_and_resume_samples_again() {
        let mut tracker = AwayTracker::new(Active);
        assert_eq!(tracker.apply(PresenceInput::Suspend), Some(true));
        assert_eq!(
            tracker.apply(PresenceInput::Resume { sample: Active }),
            Some(false)
        );

        // Waking to the lock screen or untouched is still away.
        for sample in [Locked, Idle] {
            let mut tracker = AwayTracker::new(Active);
            assert_eq!(tracker.apply(PresenceInput::Suspend), Some(true));
            assert_eq!(tracker.apply(PresenceInput::Resume { sample }), None);
            assert_eq!(
                tracker.apply(PresenceInput::Poll { sample: Active }),
                Some(false)
            );
        }
    }

    #[test]
    fn away_tracker_poll_applies_only_on_change_and_never_overrides_lock_or_unlock() {
        let mut tracker = AwayTracker::new(Active);
        assert_eq!(tracker.apply(PresenceInput::Lock), Some(true));
        // The lock came before the sample changed: the unchanged sample must not undo it.
        assert_eq!(tracker.apply(PresenceInput::Poll { sample: Active }), None);
        assert!(tracker.is_away());
        assert_eq!(tracker.apply(PresenceInput::Poll { sample: Locked }), None);

        assert_eq!(tracker.apply(PresenceInput::Unlock), Some(false));
        // The unlock came before the sample changed.
        assert_eq!(tracker.apply(PresenceInput::Poll { sample: Locked }), None);
        assert!(!tracker.is_away());
        assert_eq!(tracker.apply(PresenceInput::Poll { sample: Active }), None);
    }

    #[test]
    fn away_tracker_input_on_the_lock_screen_does_not_mark_back() {
        let mut tracker = AwayTracker::new(Active);
        assert_eq!(tracker.apply(PresenceInput::Lock), Some(true));
        for idle in [Duration::ZERO, Duration::from_secs(600), Duration::ZERO] {
            let sample = PresenceSample::new(idle, true);
            assert_eq!(tracker.apply(PresenceInput::Poll { sample }), None);
        }
        assert!(tracker.is_away());
    }

    #[test]
    fn away_tracker_five_idle_minutes_mark_away_and_input_marks_back() {
        let almost = PresenceSample::new(Duration::from_millis(299_999), false);
        let reached = PresenceSample::new(Duration::from_secs(300), false);
        let mut tracker = AwayTracker::new(PresenceSample::new(Duration::ZERO, false));
        assert_eq!(tracker.apply(PresenceInput::Poll { sample: almost }), None);
        assert_eq!(
            tracker.apply(PresenceInput::Poll { sample: reached }),
            Some(true)
        );
        assert_eq!(tracker.apply(PresenceInput::Poll { sample: reached }), None);
        assert_eq!(
            tracker.apply(PresenceInput::Poll { sample: almost }),
            Some(false)
        );
    }

    #[test]
    fn away_tracker_initial_state_is_reported_once() {
        for (sample, away) in [(Active, false), (Idle, true), (Locked, true)] {
            let mut tracker = AwayTracker::new(sample);
            assert_eq!(tracker.is_away(), away);
            assert_eq!(tracker.apply(PresenceInput::Poll { sample }), None);
        }
    }

    #[test]
    fn away_tracker_emits_nothing_without_a_flip() {
        let mut tracker = AwayTracker::new(Active);
        assert_eq!(tracker.apply(PresenceInput::Unlock), None);
        assert_eq!(tracker.apply(PresenceInput::Lock), Some(true));
        assert_eq!(tracker.apply(PresenceInput::Lock), None);
        assert_eq!(tracker.apply(PresenceInput::Suspend), None);
        assert_eq!(tracker.apply(PresenceInput::Poll { sample: Idle }), None);
    }
}
