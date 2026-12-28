//! Notices that the computer slept, or that its network changed. Either can leave a connection
//! that looks open and is dead, and either makes a wait before the next attempt pointless.

use std::time::Duration;

use sigo_platform::net::{InterfaceAddress, NetworkMonitor, SystemNetworkMonitor};
use sigo_types::time::{Clock, UnixMs};
use tokio::time::Instant;

/// Both looks are local and cheap, so that a dead connection is found soon after waking.
const LOOK_EVERY: Duration = Duration::from_secs(5);
/// How much further the clock on the wall may go than the time this computer was awake.
const SLEPT: Duration = Duration::from_secs(2);

pub(super) struct Wake<'a> {
    clock: &'a dyn Clock,
    wall: UnixMs,
    awake: Instant,
    network: Vec<InterfaceAddress>,
}

impl<'a> Wake<'a> {
    pub(super) fn new(clock: &'a dyn Clock) -> Self {
        Self {
            clock,
            wall: clock.now(),
            awake: Instant::now(),
            network: network(),
        }
    }

    /// Returns once the computer woke up or is on another network. Asking again loses nothing.
    pub(super) async fn happened(&mut self) {
        loop {
            tokio::time::sleep_until(self.awake + LOOK_EVERY).await;
            if self.look() {
                return;
            }
        }
    }

    fn look(&mut self) -> bool {
        let next = Self::new(self.clock);
        // Time asleep counts on the wall only.
        let slept =
            next.wall.saturating_duration_since(self.wall) > (next.awake - self.awake) + SLEPT;
        let moved = next.network != self.network;
        *self = next;
        slept || moved
    }
}

fn network() -> Vec<InterfaceAddress> {
    SystemNetworkMonitor.active_addresses().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_types::time::FakeClock;

    #[tokio::test(start_paused = true)]
    async fn only_time_that_the_computer_did_not_live_through_is_sleep() {
        let clock = FakeClock::new(UnixMs(0));
        let mut wake = Wake::new(&clock);
        tokio::time::advance(LOOK_EVERY).await;
        clock.advance(LOOK_EVERY + SLEPT);
        assert!(!wake.look());
        clock.advance(Duration::from_secs(3_600));
        assert!(wake.look());
        assert!(!wake.look());
        // Somebody put the clock back.
        clock.set(UnixMs(0));
        assert!(!wake.look());
    }
}
