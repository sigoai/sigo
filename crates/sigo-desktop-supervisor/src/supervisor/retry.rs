use sigo_environment_client::{BackoffConfig, EnvironmentConnectionSnapshot, jitter_seed};
use std::time::Duration;
use tokio::{sync::watch, time::Instant};
use tokio_util::sync::CancellationToken;

const LOST_CONNECTION_DELAY: Duration = Duration::from_secs(10);

/// The pauses between the tries to open the Environment stream on a channel that stays healthy.
#[derive(Default)]
pub(super) struct StreamRetry {
    failures: u32,
}

impl StreamRetry {
    /// A stream that ended sooner than this did not work, so the pauses keep growing.
    const WORKED: Duration = Duration::from_secs(5);

    pub(super) fn ended_after(&mut self, lived: Duration) {
        if lived >= Self::WORKED {
            self.failures = 0;
        }
    }

    fn next_pause(&mut self) -> Duration {
        self.failures = self.failures.saturating_add(1);
        Duration::from_millis(BackoffConfig::default().delay_ms(self.failures, jitter_seed()))
    }

    /// Waits for the next try. A change of the connection ends the pause, and a new connection
    /// starts with short ones. Returns `false` when there is nothing more to follow.
    pub(super) async fn wait(
        &mut self,
        connection: &mut watch::Receiver<EnvironmentConnectionSnapshot>,
        cancel: &CancellationToken,
        shutdown: &CancellationToken,
    ) -> bool {
        let generation = connection.borrow().generation;
        let moved = connection.wait_for(|now| !now.connected || now.generation != generation);
        tokio::select! {
            // A cancel wins over a connection that is away at the same time.
            biased;
            () = cancel.cancelled() => false,
            () = shutdown.cancelled() => false,
            moved = moved => {
                self.failures = 0;
                moved.is_ok()
            }
            () = tokio::time::sleep(self.next_pause()) => true,
        }
    }
}

/// What became of a connection that ended without a planned restart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum LostConnection {
    #[default]
    No,
    /// It may come back by itself. Then the service is looked at.
    LookAt(Instant),
    /// The service was looked at. From now on only the client dials, with its own pauses, and an
    /// event of the state directory asks for another look (ADR-0093).
    Looked,
}

impl LostConnection {
    /// The connection is still away, which its client reports on every attempt.
    pub(super) fn still_lost(&mut self, now: Instant) {
        if *self == Self::No {
            *self = Self::LookAt(now + LOST_CONNECTION_DELAY);
        }
    }

    pub(super) const fn look_at(self) -> Option<Instant> {
        match self {
            Self::LookAt(at) => Some(at),
            Self::No | Self::Looked => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_stream_that_fails_on_a_healthy_channel_is_opened_again_ever_more_rarely() {
        let connected = EnvironmentConnectionSnapshot {
            connected: true,
            generation: 1,
            ..EnvironmentConnectionSnapshot::default()
        };
        let (connection, mut rx) = watch::channel(connected.clone());
        let (cancel, shutdown) = (CancellationToken::new(), CancellationToken::new());
        let mut retry = StreamRetry::default();
        let started = Instant::now();
        for _ in 0..10 {
            // The stream opens and ends at once.
            retry.ended_after(Duration::ZERO);
            assert!(retry.wait(&mut rx, &cancel, &shutdown).await);
        }
        let waited = started.elapsed();
        assert!(waited > Duration::from_secs(20), "{waited:?}");
        assert!(waited < Duration::from_secs(50), "{waited:?}");

        // A stream that worked, and a new connection, are tried soon.
        retry.ended_after(Duration::from_secs(60));
        assert!(retry.next_pause() < Duration::from_millis(200));
        retry.failures = 10;
        connection.send_replace(EnvironmentConnectionSnapshot {
            generation: 2,
            ..connected
        });
        let started = Instant::now();
        rx.mark_unchanged();
        connection.send_modify(|now| now.connected = false);
        assert!(retry.wait(&mut rx, &cancel, &shutdown).await);
        assert_eq!(started.elapsed(), Duration::ZERO);

        cancel.cancel();
        assert!(!retry.wait(&mut rx, &cancel, &shutdown).await);
    }

    #[test]
    fn a_connection_that_stays_away_asks_for_one_look_at_the_service() {
        let now = Instant::now();
        let mut lost = LostConnection::default();
        lost.still_lost(now);
        assert_eq!(lost.look_at(), Some(now + LOST_CONNECTION_DELAY));
        // The client tries again meanwhile, which does not move the look.
        lost.still_lost(now + Duration::from_secs(5));
        assert_eq!(lost.look_at(), Some(now + LOST_CONNECTION_DELAY));

        lost = LostConnection::Looked;
        lost.still_lost(now + Duration::from_secs(20));
        assert_eq!(lost.look_at(), None);
    }
}
