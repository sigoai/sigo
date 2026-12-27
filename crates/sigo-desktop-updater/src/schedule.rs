//! When background updates check and install (ADR-0051, `DP-123`, `DP-124`, `DP-126`).
//!
//! [`run`] owns the timing only. What a check or an install does belongs to the updater, behind
//! [`UpdateWork`].

use std::future::Future;
use std::time::{Duration, SystemTime};

use sigo_environment_client::{CorePowerEvent, PowerEventStream};
use tokio::time::{Instant, sleep, sleep_until};

/// Delay of the first check, which keeps it out of the cold start. A check after waking waits as
/// long, because the network is not back yet when macOS reports the wake.
pub(crate) const STARTUP_CHECK_DELAY: Duration = Duration::from_secs(12);
/// Time between two scheduled checks.
const CHECK_INTERVAL: Duration = Duration::from_hours(4);
/// First wait after a check or download that failed. It doubles up to [`CHECK_INTERVAL`].
const RETRY_AFTER: Duration = Duration::from_mins(15);
/// Waking checks again only when the last completed check is at least this old.
const WAKE_CHECK_MIN_AGE: Duration = Duration::from_hours(1);
/// How often a ready update looks for a moment when nobody uses Sigo.
const INSTALL_POLL: Duration = Duration::from_secs(5);
/// With one window open, nobody uses Sigo after this long without input.
const INSTALL_IDLE: Duration = Duration::from_mins(15);

/// Why nobody is using Sigo now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Unattended {
    /// No Desktop window is open.
    NoWindow,
    /// One window is open, and this computer had no input for [`INSTALL_IDLE`].
    IdleWindow,
}

/// Reads whether somebody uses Sigo now.
pub struct Attendance {
    /// How many Desktop windows are open.
    pub open_windows: Box<dyn Fn() -> usize + Send + Sync>,
    /// Time since the last input on this computer.
    pub idle: Box<dyn Fn() -> Duration + Send + Sync>,
}

impl Attendance {
    /// Why nobody uses Sigo now, or `None` while somebody may.
    pub(crate) fn unattended(&self) -> Option<Unattended> {
        match (self.open_windows)() {
            0 => Some(Unattended::NoWindow),
            1 if (self.idle)() >= INSTALL_IDLE => Some(Unattended::IdleWindow),
            _ => None,
        }
    }
}

/// What the schedule drives.
pub(crate) trait UpdateWork: Send + Sync {
    /// Wall-clock time. Monotonic clocks stop while a Mac sleeps, so they cannot age a check.
    fn now(&self) -> SystemTime;
    /// When the update feed last answered.
    fn last_check(&self) -> Option<SystemTime>;
    /// Runs one silent check, including the download it leads to. False when one of them failed.
    fn check(&self) -> impl Future<Output = bool> + Send;
    /// Resolves once an update may install without being asked for.
    fn ready(&self) -> impl Future<Output = ()> + Send;
    /// Installs the ready update.
    fn install(&self, reason: Unattended) -> impl Future<Output = ()> + Send;
}

/// Checks and installs in the background until dropped.
pub(crate) async fn run(
    work: &impl UpdateWork,
    attendance: &Attendance,
    mut power: PowerEventStream,
    startup_delay: Duration,
) {
    let mut next_check = Instant::now() + startup_delay;
    let mut retry_after = RETRY_AFTER;
    let mut power_open = true;
    loop {
        tokio::select! {
            () = sleep_until(next_check) => {
                let wait = if work.check().await {
                    retry_after = RETRY_AFTER;
                    CHECK_INTERVAL
                } else {
                    let wait = retry_after;
                    retry_after = (retry_after * 2).min(CHECK_INTERVAL);
                    wait
                };
                next_check = Instant::now() + wait;
            }
            event = power.next(), if power_open => match event {
                Some(CorePowerEvent::Resume) if wake_check_is_due(work) => {
                    next_check = next_check.min(Instant::now() + startup_delay);
                }
                Some(_) => {}
                None => power_open = false,
            },
            reason = next_unattended(work, attendance) => work.install(reason).await,
        }
    }
}

fn wake_check_is_due(work: &impl UpdateWork) -> bool {
    work.last_check().is_none_or(|at| {
        // A check in the future means that the clock was set back.
        work.now()
            .duration_since(at)
            .map_or(true, |age| age >= WAKE_CHECK_MIN_AGE)
    })
}

async fn next_unattended(work: &impl UpdateWork, attendance: &Attendance) -> Unattended {
    work.ready().await;
    loop {
        sleep(INSTALL_POLL).await;
        if let Some(reason) = attendance.unattended() {
            return reason;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};

    use super::*;
    use sigo_environment_client::PowerEvents;

    const HOUR: Duration = Duration::from_secs(3600);

    /// Records what the schedule asks for. Its wall clock follows the paused Tokio clock plus the
    /// time the computer slept.
    struct FakeWork {
        started: Instant,
        slept_secs: AtomicU64,
        checks: AtomicUsize,
        last_check: std::sync::Mutex<Option<SystemTime>>,
        ready: AtomicBool,
        offline: AtomicBool,
        installs: std::sync::Mutex<Vec<Unattended>>,
    }

    impl UpdateWork for FakeWork {
        fn now(&self) -> SystemTime {
            SystemTime::UNIX_EPOCH
                + self.started.elapsed()
                + Duration::from_secs(self.slept_secs.load(Ordering::Relaxed))
        }
        fn last_check(&self) -> Option<SystemTime> {
            *self.last_check.lock().unwrap()
        }
        fn check(&self) -> impl Future<Output = bool> + Send {
            self.checks.fetch_add(1, Ordering::Relaxed);
            let answered = !self.offline.load(Ordering::Relaxed);
            if answered {
                *self.last_check.lock().unwrap() = Some(self.now());
            }
            std::future::ready(answered)
        }
        async fn ready(&self) {
            if !self.ready.load(Ordering::Relaxed) {
                std::future::pending::<()>().await;
            }
        }
        async fn install(&self, reason: Unattended) {
            self.ready.store(false, Ordering::Relaxed);
            self.installs.lock().unwrap().push(reason);
        }
    }

    struct Harness {
        tasks: tokio::task::JoinSet<()>,
        work: Arc<FakeWork>,
        power: PowerEvents,
        windows: Arc<AtomicUsize>,
        idle_secs: Arc<AtomicU64>,
    }

    impl Harness {
        async fn start(ready: bool) -> Self {
            let mut harness = Self {
                tasks: tokio::task::JoinSet::new(),
                work: Arc::new(FakeWork {
                    started: Instant::now(),
                    slept_secs: AtomicU64::new(0),
                    checks: AtomicUsize::new(0),
                    last_check: std::sync::Mutex::new(None),
                    ready: AtomicBool::new(ready),
                    offline: AtomicBool::new(false),
                    installs: std::sync::Mutex::new(Vec::new()),
                }),
                power: PowerEvents::new(),
                windows: Arc::new(AtomicUsize::new(1)),
                idle_secs: Arc::new(AtomicU64::new(0)),
            };
            let (windows, idle) = (Arc::clone(&harness.windows), Arc::clone(&harness.idle_secs));
            let attendance = Attendance {
                open_windows: Box::new(move || windows.load(Ordering::Relaxed)),
                idle: Box::new(move || Duration::from_secs(idle.load(Ordering::Relaxed))),
            };
            let (work, power) = (Arc::clone(&harness.work), harness.power.subscribe());
            harness.tasks.spawn(async move {
                run(&*work, &attendance, power, STARTUP_CHECK_DELAY).await;
            });
            sleep(Duration::ZERO).await;
            harness
        }

        fn checks(&self) -> usize {
            self.work.checks.load(Ordering::Relaxed)
        }

        fn installs(&self) -> Vec<Unattended> {
            self.work.installs.lock().unwrap().clone()
        }

        /// The computer sleeps for `duration`, which the monotonic clock does not see.
        async fn sleep_and_wake(&self, duration: Duration) {
            self.power.publish(CorePowerEvent::Suspend);
            self.work
                .slept_secs
                .fetch_add(duration.as_secs(), Ordering::Relaxed);
            self.power.publish(CorePowerEvent::Resume);
            sleep(Duration::from_secs(13)).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_first_check_runs_once_after_the_startup_delay() {
        let harness = Harness::start(false).await;
        sleep(Duration::from_secs(11)).await;
        assert_eq!(harness.checks(), 0);
        sleep(Duration::from_secs(2)).await;
        assert_eq!(harness.checks(), 1);
        sleep(HOUR * 3).await;
        assert_eq!(harness.checks(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn checks_repeat_every_four_hours() {
        let harness = Harness::start(false).await;
        sleep(Duration::from_secs(13)).await;
        assert_eq!(harness.checks(), 1);
        sleep(Duration::from_secs(4 * 3600 - 5)).await;
        assert_eq!(harness.checks(), 1);
        sleep(Duration::from_secs(5)).await;
        assert_eq!(harness.checks(), 2);
        sleep(HOUR * 4).await;
        assert_eq!(harness.checks(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_check_repeats_sooner_and_then_less_and_less_often() {
        let harness = Harness::start(false).await;
        harness.work.offline.store(true, Ordering::Relaxed);
        sleep(Duration::from_secs(13)).await;
        assert_eq!(harness.checks(), 1);
        sleep(Duration::from_mins(15)).await;
        assert_eq!(harness.checks(), 2);
        sleep(Duration::from_mins(15)).await;
        assert_eq!(harness.checks(), 2);
        sleep(Duration::from_mins(15)).await;
        assert_eq!(harness.checks(), 3);

        // One that works brings the usual pace back.
        harness.work.offline.store(false, Ordering::Relaxed);
        sleep(HOUR).await;
        assert_eq!(harness.checks(), 4);
        sleep(HOUR * 3).await;
        assert_eq!(harness.checks(), 4);
        sleep(HOUR).await;
        assert_eq!(harness.checks(), 5);
    }

    #[tokio::test(start_paused = true)]
    async fn waking_checks_again_only_when_the_last_check_is_an_hour_old() {
        let harness = Harness::start(false).await;
        sleep(Duration::from_secs(13)).await;
        assert_eq!(harness.checks(), 1);

        harness.sleep_and_wake(Duration::from_mins(50)).await;
        assert_eq!(harness.checks(), 1);

        // The monotonic clock moved by seconds only; the hour passed while the computer slept.
        harness.sleep_and_wake(Duration::from_mins(10)).await;
        assert_eq!(harness.checks(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_ready_update_installs_once_no_window_is_open() {
        let harness = Harness::start(true).await;
        harness.idle_secs.store(0, Ordering::Relaxed);
        sleep(HOUR).await;
        assert_eq!(harness.installs(), []);
        harness.windows.store(0, Ordering::Relaxed);
        sleep(Duration::from_secs(6)).await;
        assert_eq!(harness.installs(), [Unattended::NoWindow]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_ready_update_installs_behind_one_window_after_fifteen_idle_minutes() {
        let harness = Harness::start(true).await;
        harness.idle_secs.store(899, Ordering::Relaxed);
        sleep(Duration::from_secs(60)).await;
        assert_eq!(harness.installs(), []);

        // Settings next to the workbench: the idle time does not count.
        harness.idle_secs.store(900, Ordering::Relaxed);
        harness.windows.store(2, Ordering::Relaxed);
        sleep(Duration::from_secs(60)).await;
        assert_eq!(harness.installs(), []);

        harness.windows.store(1, Ordering::Relaxed);
        sleep(Duration::from_secs(6)).await;
        assert_eq!(harness.installs(), [Unattended::IdleWindow]);
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_installs_while_no_update_is_ready() {
        let harness = Harness::start(false).await;
        harness.windows.store(0, Ordering::Relaxed);
        sleep(HOUR).await;
        assert_eq!(harness.installs(), []);
    }
}
