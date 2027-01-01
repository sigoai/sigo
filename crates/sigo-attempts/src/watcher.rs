//! Follows the terminal of every running Attempt: it hands over what the agent asks, and notices an
//! agent that stops without a report (ADR-0104).
//!
//! An agent that waits for an answer, or on a screen of its own, is not quiet: it has something to
//! say. One whose own **Agent limit** is used up waits, and goes on when the limit resets. The Bot
//! is woken for an agent that shows no progress or works very long. Nothing here stops an agent.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rusqlite::Connection;
use tokio::sync::mpsc;
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{Instant, MissedTickBehavior, interval, sleep, sleep_until, timeout};
use tokio_util::sync::CancellationToken;

use super::agent_status::{AgentConversation, AgentPhase, AgentStatus};
use super::intake::{NextStop, RequestIntake, Sight, next_stop};
use super::lender::agent_is;
use super::terminals::{AttemptTerminalsPort, BotsTerminal, TerminalCallError};
use crate::attempt_machine::{
    AttemptId, AttemptInput, AttemptStatus, AttemptTerminal, EventId, RequestStatus, SystemEvent,
    TaskWork,
};
use crate::attempts::{AgentIs, Attempts, AttemptsError, RunningAttempt};
use crate::evidence::snapshot;

/// How long Sigo waits before it or the Bot looks after an agent.
#[derive(Debug, Clone, Copy)]
pub struct Patience {
    /// How long an agent can do nothing before Sigo asks where its report is. It can end a turn just
    /// before it goes on by itself.
    pub quiet_after: Duration,
    /// After somebody was asked about an agent that stopped again, how long until the next time. It
    /// grows with each time that the owner did not answer, and the last one stays.
    pub stop_pauses: [Duration; 3],
    /// How long an agent can say that it works without anything changing. Time asleep does not count.
    pub still_after: Duration,
    /// The Bot looks each time an Attempt has worked this much longer, without waits for a limit.
    pub long_after: Duration,
    /// How long the agent of a Lent terminal can be away before the loan ends. After a restart of
    /// core, the agent of a kept terminal is started again and takes a moment to say so.
    pub away_after: Duration,
    /// How often the clock is compared with a limit's reset and the time worked. A timer would be
    /// late after the computer slept.
    pub look_every: Duration,
}

impl Default for Patience {
    fn default() -> Self {
        Self {
            quiet_after: Duration::from_secs(10),
            stop_pauses: [
                Duration::from_mins(10),
                Duration::from_mins(30),
                Duration::from_hours(2),
            ],
            still_after: Duration::from_mins(10),
            long_after: Duration::from_hours(2),
            away_after: Duration::from_mins(1),
            look_every: Duration::from_secs(30),
        }
    }
}

/// A large repository takes a while. Work without a snapshot can still be done and reported.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(60);
/// The transcript of a long session takes a moment to read.
const RECORD_TIMEOUT: Duration = Duration::from_secs(20);
const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

pub struct TerminalWatcher {
    pub attempts: Attempts,
    pub terminals: Arc<dyn AttemptTerminalsPort>,
    pub patience: Patience,
    pub requests: RequestIntake,
    pub state_dir: PathBuf,
}

impl TerminalWatcher {
    /// Runs until `stop`.
    pub async fn run(self, stop: CancellationToken) {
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
            match self.attempts.watched_agents().await {
                Ok(running) => {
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
        tokio::join!(self.record_start(&it), self.keep_watching(&it));
    }

    async fn keep_watching(&self, it: &RunningAttempt) {
        let mut delay = FIRST_RETRY;
        loop {
            let assignee = match self.attempts.supervisor_for(&it.task).await {
                Ok(assignee) => assignee,
                Err(AttemptsError::NotFound) => return,
                Err(error) => {
                    tracing::warn!(%error, "Cannot read the Task assignee yet");
                    sleep(delay).await;
                    delay = (delay * 2).min(LAST_RETRY);
                    continue;
                }
            };
            let terminal =
                BotsTerminal::for_assignee(&assignee, "", &it.terminal, it.conversation.clone());
            match self.terminals.watch(terminal).await {
                Ok(statuses) => {
                    if self.follow(it, statuses, &assignee).await {
                        delay = FIRST_RETRY;
                    }
                }
                // Its address names it for good, so it does not come back.
                Err(TerminalCallError::Gone) if is_lent(it) => {
                    self.attempts.lose(&it.task, &it.attempt).await;
                }
                Err(_) => {}
            }
            // The terminal, its core or the Host daemon is away.
            sleep(delay).await;
            delay = (delay * 2).min(LAST_RETRY);
        }
    }

    /// Records what is in the directory of a Lent terminal, so that the Review shows the changes since.
    /// The launcher does this for a Bot terminal.
    async fn record_start(&self, it: &RunningAttempt) {
        if !is_lent(it) {
            return;
        }
        let missing = self.attempts.missing_lent_baseline(&it.task, &it.attempt);
        let Ok(Some((directory, attempt))) = missing.await else {
            return;
        };
        let name = format!("attempts/{}/start", attempt.as_str());
        let baseline = snapshot(&self.state_dir, &directory, &name, SNAPSHOT_TIMEOUT).await;
        let stored = self.attempts.store_lent_baseline(&attempt, baseline);
        if let Err(error) = stored.await {
            tracing::warn!(%error, "The start of a lent Attempt was not recorded");
        }
    }

    async fn note_conversation(&self, it: &RunningAttempt, open: &AgentConversation) -> bool {
        match self
            .attempts
            .note_conversation(&it.attempt, open.clone())
            .await
        {
            Ok(()) => true,
            Err(error) => {
                tracing::error!(%error, "The conversation of an Attempt could not be noted");
                false
            }
        }
    }

    /// Stores whether a lent agent can take its Task now. What waits for that is tried again then.
    async fn note_agent(&self, it: &RunningAttempt, agent: AgentIs) -> bool {
        match self.attempts.note_agent(&it.task, agent).await {
            Ok(()) => true,
            Err(error) => {
                tracing::error!(%error, "What a lent agent does could not be noted");
                false
            }
        }
    }

    /// Follows one stream until it ends. Says whether it showed anything.
    async fn follow(
        &self,
        it: &RunningAttempt,
        mut statuses: mpsc::Receiver<AgentStatus>,
        assignee: &sigo_tasks::LocalAssignee,
    ) -> bool {
        let personal = *assignee == sigo_tasks::LocalAssignee::Person;
        let Patience {
            quiet_after,
            still_after,
            long_after,
            away_after,
            look_every,
            ..
        } = self.patience;
        let mut sight = Sight::new();
        let mut stored = self.attempts.watch_stored();
        let mut seen: Option<AgentStatus> = None;
        let mut quiet_at: Option<Instant> = None;
        let mut still_at: Option<Instant> = None;
        let mut away_at: Option<Instant> = None;
        let mut noted: Option<AgentIs> = None;
        let mut conversation: Option<AgentConversation> = None;
        let mut clock_runs = false;
        let mut clock = interval(look_every);
        clock.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                biased;
                status = statuses.recv() => {
                    let Some(status) = status else { return seen.is_some() };
                    if let Some(open) = &status.conversation
                        && conversation.as_ref() != Some(open)
                        && self.note_conversation(it, open).await
                    {
                        conversation = Some(open.clone());
                    }
                    if !personal {
                        sight.see(&status);
                    }
                    let agent = agent_is(&status);
                    if !personal && is_lent(it) && noted != Some(agent) && self.note_agent(it, agent).await {
                        noted = Some(agent);
                    }
                    away_at = (is_lent(it) && has_no_agent(&status))
                        .then(|| away_at.unwrap_or_else(|| Instant::now() + away_after));
                    if personal {
                        seen = Some(status);
                        continue;
                    }
                    quiet_at = rests(&status).then(|| Instant::now() + quiet_after);
                    let began = works(&status) && !seen.as_ref().is_some_and(works);
                    if seen.as_ref().is_none_or(|seen| progressed(seen, &status)) {
                        let can_stall =
                            works(&status) || matches!(status.phase, AgentPhase::Unavailable { .. });
                        still_at = can_stall.then(|| Instant::now() + still_after);
                    }
                    seen = Some(status);
                    if began {
                        self.note(it, went_on).await;
                    }
                    clock_runs = self.needs_clock(it, seen.as_ref()).await;
                }
                Ok(()) = stored.changed() => {
                    if self.attempts.supervisor_for(&it.task).await.as_ref().ok() != Some(assignee) {
                        return seen.is_some();
                    }
                    if personal {
                        continue;
                    }
                    sight.compare_again();
                    // Somebody may have answered, and the agent still rests.
                    if quiet_at.is_none() && seen.as_ref().is_some_and(rests) {
                        quiet_at = Some(Instant::now() + quiet_after);
                    }
                }
                () = until(sight.due()) => {
                    self.requests.settle(it, &mut sight).await;
                }
                // An agent was lent, so the loan is over. Nothing may be typed there: a shell would run
                // it, and the next agent is another one. The terminal stays as it is.
                () = until(away_at) => {
                    self.attempts.lose(&it.task, &it.attempt).await;
                    away_at = Some(Instant::now() + away_after);
                }
                () = until(quiet_at) => {
                    let resets_at = seen.as_ref().and_then(own_limit_resets_at);
                    let can_type = !is_lent(it)
                        || seen.as_ref().is_some_and(|seen| agent_is(seen) == AgentIs::Waits);
                    let again = self.look_at_quiet(it, resets_at, can_type).await;
                    quiet_at = again.map(|after| Instant::now() + after);
                    clock_runs = self.needs_clock(it, seen.as_ref()).await;
                }
                () = until(still_at) => {
                    let again = self.note(it, stood_still).await;
                    still_at = again.then(|| Instant::now() + still_after);
                }
                // The first status tells whether the agent went on by itself meanwhile.
                _ = clock.tick(), if clock_runs => {
                    let does_not_work = seen.as_ref().is_some_and(|seen| {
                        rests(seen) || matches!(seen.phase, AgentPhase::Asking(_) | AgentPhase::Panel(_))
                    });
                    let told = self
                        .note(it, move |attempts, conn, it| {
                            look_at_clock(attempts, conn, it, long_after, does_not_work)
                        })
                        .await;
                    if told {
                        quiet_at = Some(Instant::now() + quiet_after);
                    }
                    clock_runs = self.needs_clock(it, seen.as_ref()).await;
                }
            }
        }
    }

    /// Looks after an agent that rests, and says when to do so again.
    async fn look_at_quiet(
        &self,
        it: &RunningAttempt,
        resets_at: Option<i64>,
        can_type: bool,
    ) -> Option<Duration> {
        let Patience {
            quiet_after,
            stop_pauses,
            look_every,
            ..
        } = self.patience;
        let known = it.clone();
        let stop = self.attempts.snapshot(move |attempts, conn| {
            stopped_again(attempts, conn, &known, resets_at, &stop_pauses)
        });
        match stop.await {
            Ok(None) => {
                let ask = move |attempts: &Attempts, conn: &Connection, it: &RunningAttempt| {
                    went_quiet(attempts, conn, it, resets_at, can_type)
                };
                self.note(it, ask).await.then_some(quiet_after)
            }
            Ok(Some(NextStop::AfterAnswer)) => None,
            Ok(Some(NextStop::InMs(0))) => {
                let said = self.last_words(it).await;
                match self.requests.stopped(it, said.as_deref()).await {
                    Ok(()) => None,
                    Err(error) => {
                        tracing::error!(%error, "An agent that stopped could not be noted");
                        Some(look_every)
                    }
                }
            }
            // A timer would be late after the computer slept.
            Ok(Some(NextStop::InMs(pause))) => {
                Some(look_every.min(Duration::from_millis(pause.unsigned_abs())))
            }
            Err(error) => {
                tracing::error!(%error, "What an agent does could not be read");
                Some(look_every)
            }
        }
    }

    /// What the agent said last. `None` when that cannot be read.
    async fn last_words(&self, it: &RunningAttempt) -> Option<String> {
        let bot = self.attempts.supervisor_for(&it.task).await.ok()?;
        let terminal = BotsTerminal::for_assignee(&bot, "", &it.terminal, it.conversation.clone());
        let (task, attempt) = (it.task.clone(), it.attempt.clone());
        let since = self.attempts.snapshot(move |attempts, conn| {
            let (work, records) = attempts.read_in(conn, &task)?;
            let mut known = work.attempts.iter().zip(&records);
            let known = known.find(|(state, _)| state.id == attempt);
            Ok(known.and_then(|(_, record)| record.started_at_ms))
        });
        let since_ms = since.await.ok().flatten()?;
        let record = timeout(RECORD_TIMEOUT, self.terminals.record(terminal, since_ms));
        Some(record.await.ok()?.ok()?.last_words)
    }

    /// Whether time alone can change something. A lent agent may rest for days, so nothing runs for it
    /// then.
    async fn needs_clock(&self, it: &RunningAttempt, seen: Option<&AgentStatus>) -> bool {
        !is_lent(it) || seen.is_some_and(works) || self.note(it, waits_for_limit).await
    }

    /// Runs `what`, which says whether to come back. An error comes back too, unless the Attempt went
    /// on meanwhile, as when the agent reported at the last moment.
    async fn note(
        &self,
        it: &RunningAttempt,
        what: impl FnOnce(&Attempts, &Connection, &RunningAttempt) -> Result<Noted, AttemptsError>
        + Send
        + 'static,
    ) -> bool {
        let known = it.clone();
        let look = self
            .attempts
            .snapshot(move |attempts, conn| what(attempts, conn, &known));
        let noted = async {
            let Noted { again, event } = look.await?;
            if let Some((id, event)) = event {
                let input = AttemptInput::System(event);
                self.attempts
                    .apply(&it.task, EventId::new(id), input)
                    .await?;
            }
            Ok(again)
        };
        match noted.await {
            Ok(again) => again,
            Err(AttemptsError::Refused(_)) => false,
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

fn is_lent(it: &RunningAttempt) -> bool {
    matches!(it.terminal, AttemptTerminal::Lent(_))
}

/// The terminal lives, but only a shell, something that Sigo does not know, or another conversation
/// than the lent one runs there.
fn has_no_agent(status: &AgentStatus) -> bool {
    matches!(status.phase, AgentPhase::Unavailable { no_agent: true, .. })
}

/// One that never took up its first message has nothing to do either.
const fn rests(status: &AgentStatus) -> bool {
    matches!(
        status.phase,
        AgentPhase::Idle { .. } | AgentPhase::NotStarted
    )
}

const fn works(status: &AgentStatus) -> bool {
    matches!(status.phase, AgentPhase::Working { .. })
}

/// Whether `now` shows more than new numbers of a limit, which another agent can cause.
fn progressed(before: &AgentStatus, now: &AgentStatus) -> bool {
    before.everything_else != now.everything_else
}

/// When the agent can go on, if its own limit is used up. `None` when Sigo cannot tell: the numbers
/// may be those of another session, or of several groups of models, or have no reset time.
fn own_limit_resets_at(status: &AgentStatus) -> Option<i64> {
    let limits = status.limits.as_ref()?;
    let [group] = limits.groups.as_slice() else {
        return None;
    };
    if !limits.used_up || !limits.own {
        return None;
    }
    let full = group
        .iter()
        .filter(|window| window.used_percent.is_some_and(|used| used >= 100));
    let resets: Vec<i64> = full.map(|window| window.resets_at).collect();
    if resets.iter().any(|at| *at <= 0) {
        return None;
    }
    resets.into_iter().max()
}

/// What came of a look at an Attempt.
struct Noted {
    /// Whether to come back.
    again: bool,
    event: Option<(String, SystemEvent)>,
}

impl Noted {
    const fn only(again: bool) -> Self {
        Self { again, event: None }
    }
}

/// When somebody has to look after an agent that was asked for its report already and rests again.
/// `None` while something else explains that it rests.
fn stopped_again(
    attempts: &Attempts,
    conn: &Connection,
    it: &RunningAttempt,
    resets_at: Option<i64>,
    pauses: &[Duration],
) -> Result<Option<NextStop>, AttemptsError> {
    let (work, _) = attempts.read_in(conn, &it.task)?;
    let now_ms = attempts.now_ms();
    let runs = work
        .attempt(&it.attempt)
        .is_some_and(|it| it.status == AttemptStatus::Running);
    if !runs
        || !work.nudged.contains(&it.attempt)
        || resets_at.is_some_and(|at| at > now_ms)
        || Attempts::has_words_for(conn, &it.task, &it.attempt)?
    {
        return Ok(None);
    }
    next_stop(conn, it, &work, pauses, now_ms).map(Some)
}

/// The agent does nothing. It waits for its limit when that is used up. Otherwise it is asked for its
/// report, once in an Attempt.
fn went_quiet(
    attempts: &Attempts,
    conn: &Connection,
    it: &RunningAttempt,
    resets_at: Option<i64>,
    can_type: bool,
) -> Result<Noted, AttemptsError> {
    let (work, _) = attempts.read_in(conn, &it.task)?;
    // The agent has nothing to do because Sigo has not typed it yet. Unsent words of the owner can
    // stay for hours. When they go the status changes, so no timer runs until then.
    if Attempts::has_words_for(conn, &it.task, &it.attempt)? {
        return Ok(Noted::only(can_type));
    }
    let (attempt, name) = (it.attempt.clone(), it.attempt.as_str());
    let now_ms = attempts.now_ms();
    let status = work.attempt(&attempt).map(|it| &it.status);
    if let Some(resets_at_ms) = resets_at.filter(|at| *at > now_ms) {
        let known = status == Some(&AttemptStatus::WaitingForLimit { resets_at_ms });
        return Ok(Noted {
            again: false,
            event: (!known).then(|| {
                let reached = SystemEvent::LimitReached {
                    attempt,
                    resets_at_ms,
                };
                (format!("limit:{name}:{now_ms}"), reached)
            }),
        });
    }
    if matches!(status, Some(AttemptStatus::WaitingForLimit { .. })) {
        return Ok(Noted::only(false));
    }
    let is_new = !work.nudged.contains(&attempt);
    Ok(Noted {
        again: true,
        event: is_new.then(|| {
            (
                format!("quiet:{name}:1"),
                SystemEvent::WentQuiet { attempt },
            )
        }),
    })
}

fn is_waiting(work: &TaskWork, attempt: &AttemptId) -> bool {
    work.attempt(attempt)
        .is_some_and(|it| matches!(it.status, AttemptStatus::WaitingForLimit { .. }))
}

fn waits_for_limit(
    attempts: &Attempts,
    conn: &Connection,
    it: &RunningAttempt,
) -> Result<Noted, AttemptsError> {
    let (work, _) = attempts.read_in(conn, &it.task)?;
    Ok(Noted::only(is_waiting(&work, &it.attempt)))
}

/// The agent works again. When it waited for its limit, a person had it go on.
fn went_on(
    attempts: &Attempts,
    conn: &Connection,
    it: &RunningAttempt,
) -> Result<Noted, AttemptsError> {
    let (work, _) = attempts.read_in(conn, &it.task)?;
    Ok(Noted {
        again: false,
        event: is_waiting(&work, &it.attempt).then(|| {
            let id = format!("went-on:{}:{}", it.attempt.as_str(), attempts.now_ms());
            let attempt = it.attempt.clone();
            (id, SystemEvent::WentOn { attempt })
        }),
    })
}

fn stood_still(
    attempts: &Attempts,
    conn: &Connection,
    it: &RunningAttempt,
) -> Result<Noted, AttemptsError> {
    if Attempts::has_wake_for(conn, &it.task, &it.attempt)? {
        return Ok(Noted::only(true));
    }
    let id = format!("still:{}:{}", it.attempt.as_str(), attempts.now_ms());
    let attempt = it.attempt.clone();
    Ok(Noted {
        again: false,
        event: Some((id, SystemEvent::StoodStill { attempt })),
    })
}

/// Has the agent go on when its limit has reset, which it says, and wakes the Bot for a long Attempt.
fn look_at_clock(
    attempts: &Attempts,
    conn: &Connection,
    it: &RunningAttempt,
    long_after: Duration,
    does_not_work: bool,
) -> Result<Noted, AttemptsError> {
    let (work, records) = attempts.read_in(conn, &it.task)?;
    let mut known = work.attempts.iter().zip(&records);
    let Some((state, record)) = known.find(|(state, _)| state.id == it.attempt) else {
        return Ok(Noted::only(false));
    };
    let (attempt, name) = (it.attempt.clone(), it.attempt.as_str());
    let now_ms = attempts.now_ms();
    match state.status {
        AttemptStatus::WaitingForLimit { resets_at_ms } if resets_at_ms <= now_ms => {
            let id = format!("limit-reset:{name}:{resets_at_ms}:{now_ms}");
            Ok(Noted {
                again: true,
                event: Some((id, SystemEvent::LimitReset { attempt })),
            })
        }
        AttemptStatus::Running if !does_not_work => {
            let Some(started_at) = record.started_at_ms else {
                return Ok(Noted::only(false));
            };
            let worked = now_ms - started_at - record.limit_waited_ms;
            let long_after = i64::try_from(long_after.as_millis()).unwrap_or(i64::MAX);
            let times = worked / long_after.max(1);
            let id = format!("long:{name}:{times}");
            // One look is enough for a paused or busy Bot.
            let has_open_request = work
                .requests
                .iter()
                .any(|it| it.attempt == attempt && it.status == RequestStatus::Open);
            let is_new = times > 0
                && !has_open_request
                && !work.applied.contains(&EventId::new(id.as_str()))
                && !Attempts::has_wake_for(conn, &it.task, &it.attempt)?;
            Ok(Noted {
                again: false,
                event: is_new.then_some((id, SystemEvent::RanLong { attempt })),
            })
        }
        _ => Ok(Noted::only(false)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_status::{AgentLimits, LimitWindow};

    const fn window(used: u32, resets_at: i64) -> LimitWindow {
        LimitWindow {
            used_percent: Some(used),
            resets_at,
        }
    }

    fn limits(windows: &[LimitWindow]) -> AgentLimits {
        AgentLimits {
            groups: vec![windows.to_vec()],
            used_up: true,
            own: true,
            ..AgentLimits::default()
        }
    }

    fn resets_at(limits: AgentLimits) -> Option<i64> {
        own_limit_resets_at(&AgentStatus {
            limits: Some(limits),
            ..AgentStatus::default()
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
            AgentLimits {
                own: false,
                ..full.clone()
            },
            AgentLimits {
                used_up: false,
                ..full.clone()
            },
            AgentLimits {
                groups: vec![group.clone(), group],
                ..full
            },
            limits(&[window(100, 5_000), window(100, 0)]),
            limits(&[]),
        ];
        for limits in unknown {
            assert_eq!(resets_at(limits.clone()), None, "{limits:?}");
        }
        assert_eq!(own_limit_resets_at(&AgentStatus::default()), None);
    }

    #[test]
    fn new_numbers_of_a_limit_are_no_progress() {
        let working = |line: &str| AgentStatus {
            everything_else: line.as_bytes().to_vec(),
            ..AgentStatus::default()
        };
        let counted = AgentStatus {
            limits: Some(limits(&[window(41, 5_000)])),
            ..working("Running pnpm check")
        };
        assert!(!progressed(&working("Running pnpm check"), &counted));
        assert!(progressed(&working("Editing a file"), &counted));
    }
}
