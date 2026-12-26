//! Follows the terminal of every running Attempt: it hands over what the agent asks, and notices an
//! agent that stops without a report (ADR-0104).
//!
//! An agent that waits for an answer, or on a screen of its own, is not quiet: it has something to
//! say. One whose own **Agent limit** is used up waits, and goes on when the limit resets. The Bot
//! is woken for an agent that shows no progress or works very long. Nothing here stops an agent.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::chat::v1::ChatStatus;
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::runtime::v1::AttemptTerminal;
use tokio::sync::mpsc;
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{Instant, MissedTickBehavior, interval, sleep, sleep_until};
use tokio_util::sync::CancellationToken;

use super::requests::{RequestIntake, Sight};
use super::terminals::AttemptTerminalsPort;
use crate::attempt_machine::{AttemptId, AttemptInput, AttemptStatus, EventId, SystemEvent};
use crate::attempts::{Attempts, AttemptsError, RunningAttempt};

/// How long Sigo waits before it or the Bot looks after an agent.
#[derive(Debug, Clone, Copy)]
pub struct Patience {
    /// How long an agent can do nothing before Sigo asks where its report is. It can end a turn just
    /// before it goes on by itself.
    pub quiet_after: Duration,
    /// How long an agent can say that it works without anything changing. Time asleep does not count.
    pub still_after: Duration,
    /// The Bot looks each time an Attempt has worked this much longer, without waits for a limit.
    pub long_after: Duration,
    /// How often the clock is compared with a limit's reset and the time worked. A timer would be
    /// late after the computer slept.
    pub look_every: Duration,
}

impl Default for Patience {
    fn default() -> Self {
        Self {
            quiet_after: Duration::from_secs(10),
            still_after: Duration::from_mins(10),
            long_after: Duration::from_hours(2),
            look_every: Duration::from_secs(30),
        }
    }
}

const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

pub(crate) struct TerminalWatcher {
    pub(crate) attempts: Attempts,
    pub(crate) terminals: Arc<dyn AttemptTerminalsPort>,
    pub(crate) patience: Patience,
    pub(crate) requests: RequestIntake,
}

impl TerminalWatcher {
    /// Runs until `stop`.
    pub(crate) async fn run(self, stop: CancellationToken) {
        tokio::select! {
            biased;
            () = stop.cancelled() => {}
            () = Arc::new(self).watch_all() => {}
        }
    }

    async fn watch_all(self: Arc<Self>) {
        // Before the first look, so that no change falls between them.
        let mut news = self.attempts.watch_stored();
        let mut watches: JoinSet<()> = JoinSet::new();
        let mut watched: HashMap<AttemptId, AbortHandle> = HashMap::new();
        loop {
            news.borrow_and_update();
            let attempts = self.attempts.clone();
            let running = tokio::task::spawn_blocking(move || attempts.running_in_bot_terminals());
            match running.await {
                Ok(Ok(running)) => {
                    watched.retain(|attempt, watch| {
                        let runs = running.iter().any(|it| it.attempt == *attempt);
                        if !runs {
                            watch.abort();
                        }
                        runs && !watch.is_finished()
                    });
                    for attempt in running {
                        watched
                            .entry(attempt.attempt.clone())
                            .or_insert_with(|| watches.spawn(Arc::clone(&self).watch(attempt)));
                    }
                }
                Ok(Err(error)) => tracing::error!(%error, "Running Attempts cannot be read"),
                Err(error) => tracing::error!(%error, "Running Attempts cannot be read"),
            }
            while watches.try_join_next().is_some() {}
            if news.changed().await.is_err() {
                return;
            }
        }
    }

    /// Runs until the Attempt ends, which aborts it.
    async fn watch(self: Arc<Self>, it: RunningAttempt) {
        let mut delay = FIRST_RETRY;
        loop {
            let terminal = AttemptTerminal {
                bot_id: it.bot.to_string(),
                bot_name: String::new(),
                attempt_id: it.terminal.label().as_str().to_owned(),
            };
            if let Ok(statuses) = self.terminals.watch(terminal).await
                && self.follow(&it, statuses).await
            {
                delay = FIRST_RETRY;
            }
            // The terminal, its core or the Host daemon is away.
            sleep(delay).await;
            delay = (delay * 2).min(LAST_RETRY);
        }
    }

    /// Follows one stream until it ends. Says whether it showed anything.
    async fn follow(&self, it: &RunningAttempt, mut statuses: mpsc::Receiver<ChatStatus>) -> bool {
        let Patience {
            quiet_after,
            still_after,
            long_after,
            look_every,
        } = self.patience;
        let mut sight = Sight::new();
        let mut seen: Option<ChatStatus> = None;
        let mut quiet_at: Option<Instant> = None;
        let mut still_at: Option<Instant> = None;
        let mut clock = interval(look_every);
        clock.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                biased;
                status = statuses.recv() => {
                    let Some(status) = status else { return seen.is_some() };
                    sight.see(&status);
                    // One that never took up its first message has nothing to do either.
                    let idle = matches!(status.phase, Some(Phase::Idle(_) | Phase::NotStarted(_)));
                    quiet_at = idle.then(|| Instant::now() + quiet_after);
                    let began = works(&status) && !seen.as_ref().is_some_and(works);
                    if seen.as_ref().is_none_or(|seen| progressed(seen, &status)) {
                        let can_stall =
                            works(&status) || matches!(status.phase, Some(Phase::Unavailable(_)));
                        still_at = can_stall.then(|| Instant::now() + still_after);
                    }
                    seen = Some(status);
                    if began {
                        self.note(it, went_on).await;
                    }
                }
                () = until(sight.due()) => {
                    self.requests.settle(it, &mut sight).await;
                }
                () = until(quiet_at) => {
                    let resets_at = seen.as_ref().and_then(own_limit_resets_at);
                    let again = self
                        .note(it, move |attempts, it| went_quiet(attempts, it, resets_at))
                        .await;
                    quiet_at = again.then(|| Instant::now() + quiet_after);
                }
                () = until(still_at) => {
                    let again = self.note(it, stood_still).await;
                    still_at = again.then(|| Instant::now() + still_after);
                }
                // The first status tells whether the agent went on by itself meanwhile.
                _ = clock.tick(), if seen.is_some() => {
                    let for_a_person = seen
                        .as_ref()
                        .is_some_and(|seen| matches!(seen.phase, Some(Phase::Asking(_) | Phase::Panel(_))));
                    let told = self
                        .note(it, move |attempts, it| {
                            look_at_clock(attempts, it, long_after, for_a_person)
                        })
                        .await;
                    if told {
                        quiet_at = Some(Instant::now() + quiet_after);
                    }
                }
            }
        }
    }

    /// Runs `what`, which says whether to come back. An error comes back too, unless the Attempt went
    /// on meanwhile, as when the agent reported at the last moment.
    async fn note(
        &self,
        it: &RunningAttempt,
        what: impl FnOnce(&Attempts, &RunningAttempt) -> Result<bool, AttemptsError> + Send + 'static,
    ) -> bool {
        let (attempts, it) = (self.attempts.clone(), it.clone());
        let noted = tokio::task::spawn_blocking(move || what(&attempts, &it)).await;
        match noted {
            Ok(Ok(again)) => again,
            Ok(Err(AttemptsError::Refused(_))) => false,
            Ok(Err(error)) => {
                tracing::error!(%error, "What an agent does could not be noted");
                true
            }
            Err(error) => {
                tracing::error!(%error, "What an agent does could not be noted");
                true
            }
        }
    }
}

async fn until(at: Option<Instant>) {
    match at {
        Some(at) => sleep_until(at).await,
        None => std::future::pending().await,
    }
}

const fn works(status: &ChatStatus) -> bool {
    matches!(status.phase, Some(Phase::Working(_)))
}

/// Whether `now` shows more than new numbers of a limit, which another agent can cause.
fn progressed(before: &ChatStatus, now: &ChatStatus) -> bool {
    let without_limits = |status: &ChatStatus| ChatStatus {
        limits: None,
        ..status.clone()
    };
    without_limits(before) != without_limits(now)
}

/// When the agent can go on, if its own limit is used up. `None` when Sigo cannot tell: the numbers
/// may be those of another session, or of several groups of models, or have no reset time.
fn own_limit_resets_at(status: &ChatStatus) -> Option<i64> {
    let limits = status.limits.as_ref()?;
    let [group] = limits.groups.as_slice() else {
        return None;
    };
    if !limits.used_up || !limits.own {
        return None;
    }
    let full = group
        .windows
        .iter()
        .filter(|window| window.used_percent.is_some_and(|used| used >= 100));
    let resets: Vec<i64> = full.map(|window| window.resets_at).collect();
    if resets.iter().any(|at| *at <= 0) {
        return None;
    }
    resets.into_iter().max()
}

fn system(
    attempts: &Attempts,
    it: &RunningAttempt,
    id: String,
    event: SystemEvent,
) -> Result<(), AttemptsError> {
    attempts.apply(&it.task, EventId::new(id), AttemptInput::System(event))?;
    Ok(())
}

/// The agent does nothing. It waits for its limit when that is used up. Otherwise it is asked for its
/// report, and when that does not help the Bot is woken, once each in an Attempt.
fn went_quiet(
    attempts: &Attempts,
    it: &RunningAttempt,
    resets_at: Option<i64>,
) -> Result<bool, AttemptsError> {
    let (work, waits) = attempts.snapshot(|conn| {
        let (work, _) = attempts.read_in(conn, &it.task)?;
        Ok((work, Attempts::has_words_for(conn, &it.task, &it.attempt)?))
    })?;
    // The agent has nothing to do because Sigo has not typed it yet.
    if waits {
        return Ok(true);
    }
    let (attempt, name) = (it.attempt.clone(), it.attempt.as_str());
    let now_ms = attempts.now_ms();
    let status = work.attempt(&attempt).map(|it| &it.status);
    if let Some(resets_at_ms) = resets_at.filter(|at| *at > now_ms) {
        if status != Some(&AttemptStatus::WaitingForLimit { resets_at_ms }) {
            let reached = SystemEvent::LimitReached {
                attempt,
                resets_at_ms,
            };
            system(attempts, it, format!("limit:{name}:{now_ms}"), reached)?;
        }
        return Ok(false);
    }
    if matches!(status, Some(AttemptStatus::WaitingForLimit { .. })) {
        return Ok(false);
    }
    let asked = work.nudged.contains(&attempt);
    let time = if asked { 2 } else { 1 };
    let event = format!("quiet:{name}:{time}");
    if !work.applied.contains(&EventId::new(event.as_str())) {
        system(attempts, it, event, SystemEvent::WentQuiet { attempt })?;
    }
    Ok(!asked)
}

/// The agent works again. When it waited for its limit, a person had it go on.
fn went_on(attempts: &Attempts, it: &RunningAttempt) -> Result<bool, AttemptsError> {
    let (work, _) = attempts.read(&it.task)?;
    let waited = work
        .attempt(&it.attempt)
        .is_some_and(|it| matches!(it.status, AttemptStatus::WaitingForLimit { .. }));
    if waited {
        let id = format!("went-on:{}:{}", it.attempt.as_str(), attempts.now_ms());
        let attempt = it.attempt.clone();
        system(attempts, it, id, SystemEvent::WentOn { attempt })?;
    }
    Ok(false)
}

fn stood_still(attempts: &Attempts, it: &RunningAttempt) -> Result<bool, AttemptsError> {
    if is_woken(attempts, it)? {
        return Ok(true);
    }
    let id = format!("still:{}:{}", it.attempt.as_str(), attempts.now_ms());
    let attempt = it.attempt.clone();
    system(attempts, it, id, SystemEvent::StoodStill { attempt })?;
    Ok(false)
}

/// Has the agent go on when its limit has reset, which it says, and wakes the Bot for a long Attempt.
fn look_at_clock(
    attempts: &Attempts,
    it: &RunningAttempt,
    long_after: Duration,
    for_a_person: bool,
) -> Result<bool, AttemptsError> {
    let (work, records) = attempts.read(&it.task)?;
    let mut known = work.attempts.iter().zip(&records);
    let Some((state, record)) = known.find(|(state, _)| state.id == it.attempt) else {
        return Ok(false);
    };
    let (attempt, name) = (it.attempt.clone(), it.attempt.as_str());
    let now_ms = attempts.now_ms();
    match state.status {
        AttemptStatus::WaitingForLimit { resets_at_ms } if resets_at_ms <= now_ms => {
            let id = format!("limit-reset:{name}:{resets_at_ms}:{now_ms}");
            system(attempts, it, id, SystemEvent::LimitReset { attempt })?;
            Ok(true)
        }
        AttemptStatus::Running if !for_a_person => {
            let Some(started_at) = record.started_at_ms else {
                return Ok(false);
            };
            let worked = now_ms - started_at - record.limit_waited_ms;
            let long_after = i64::try_from(long_after.as_millis()).unwrap_or(i64::MAX);
            let times = worked / long_after.max(1);
            let id = format!("long:{name}:{times}");
            if times > 0
                && !work.applied.contains(&EventId::new(id.as_str()))
                && !is_woken(attempts, it)?
            {
                system(attempts, it, id, SystemEvent::RanLong { attempt })?;
            }
            Ok(false)
        }
        _ => Ok(false),
    }
}

/// Whether the Bot has yet to look at this agent. One look is enough for a paused or busy Bot.
fn is_woken(attempts: &Attempts, it: &RunningAttempt) -> Result<bool, AttemptsError> {
    attempts.snapshot(|conn| Attempts::has_wake_for(conn, &it.task, &it.attempt))
}

#[cfg(test)]
mod tests {
    use sigo_protocol::chat::v1::{ChatLimitGroup, ChatLimitWindow, ChatLimits, ChatWorking};

    use super::*;

    fn window(used: u32, resets_at: i64) -> ChatLimitWindow {
        ChatLimitWindow {
            used_percent: Some(used),
            resets_at,
            ..ChatLimitWindow::default()
        }
    }

    fn limits(windows: &[ChatLimitWindow]) -> ChatLimits {
        ChatLimits {
            groups: vec![ChatLimitGroup {
                windows: windows.to_vec(),
                ..ChatLimitGroup::default()
            }],
            used_up: true,
            own: true,
            ..ChatLimits::default()
        }
    }

    fn resets_at(limits: ChatLimits) -> Option<i64> {
        own_limit_resets_at(&ChatStatus {
            limits: Some(limits),
            ..ChatStatus::default()
        })
    }

    #[test]
    fn an_agent_waits_only_for_a_limit_that_is_known_to_be_its_own() {
        let full = limits(&[window(100, 5_000), window(40, 90_000)]);
        assert_eq!(resets_at(full.clone()), Some(5_000));
        let both = limits(&[window(100, 5_000), window(100, 90_000)]);
        assert_eq!(resets_at(both), Some(90_000), "the later one still holds");

        let group = full.groups[0].clone();
        let unknown = [
            ChatLimits {
                own: false,
                ..full.clone()
            },
            ChatLimits {
                used_up: false,
                ..full.clone()
            },
            ChatLimits {
                groups: vec![group.clone(), group],
                ..full
            },
            limits(&[window(100, 5_000), window(100, 0)]),
            limits(&[]),
        ];
        for limits in unknown {
            assert_eq!(resets_at(limits.clone()), None, "{limits:?}");
        }
        assert_eq!(own_limit_resets_at(&ChatStatus::default()), None);
    }

    #[test]
    fn new_numbers_of_a_limit_are_no_progress() {
        let working = |line: &str| ChatStatus {
            phase: Some(Phase::Working(ChatWorking {
                line: line.to_owned(),
                ..ChatWorking::default()
            })),
            ..ChatStatus::default()
        };
        let counted = ChatStatus {
            limits: Some(limits(&[window(41, 5_000)])),
            ..working("Running pnpm check")
        };
        assert!(!progressed(&working("Running pnpm check"), &counted));
        assert!(progressed(&working("Editing a file"), &counted));
    }
}
