//! Follows the terminal of every running Attempt: it hands over what the agent asks, and notices an
//! agent that stops without a report (ADR-0104).
//!
//! An agent that waits for an answer, or on a screen of its own, is not quiet: it has something to
//! say. How long an agent may work is not decided here.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::chat::v1::ChatStatus;
use sigo_protocol::chat::v1::chat_status::Phase;
use tokio::sync::mpsc;
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{Instant, sleep, sleep_until};
use tokio_util::sync::CancellationToken;

use super::lender::agent_is;
use super::requests::{RequestIntake, Sight};
use super::terminals::{AttemptTerminalsPort, TerminalCallError, reach};
use crate::attempt_machine::{
    AttemptId, AttemptInput, AttemptTerminal as WorksIn, EventId, SystemEvent,
};
use crate::attempts::{AgentIs, Attempts, AttemptsError, RunningAttempt};
use crate::evidence::snapshot;

/// An agent can end a turn just before it goes on by itself.
pub(crate) const QUIET_AFTER: Duration = Duration::from_secs(10);
/// A large repository takes a while. Work without a snapshot can still be done and reported.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(60);
const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

pub(crate) struct TerminalWatcher {
    pub(crate) attempts: Attempts,
    pub(crate) terminals: Arc<dyn AttemptTerminalsPort>,
    pub(crate) quiet_after: Duration,
    pub(crate) requests: RequestIntake,
    pub(crate) state_dir: PathBuf,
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
            let running = tokio::task::spawn_blocking(move || attempts.running());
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
        tokio::join!(self.record_start(&it), self.keep_watching(&it));
    }

    async fn keep_watching(&self, it: &RunningAttempt) {
        let mut delay = FIRST_RETRY;
        loop {
            let terminal = reach(&it.bot, "", &it.terminal);
            match self.terminals.watch(terminal).await {
                Ok(statuses) => {
                    if self.follow(it, statuses).await {
                        delay = FIRST_RETRY;
                    }
                }
                // Its address names it for good, so it does not come back.
                Err(TerminalCallError::Gone) if is_lent(it) => self.lost(it).await,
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
        let (attempts, task, attempt) =
            (self.attempts.clone(), it.task.clone(), it.attempt.clone());
        let missing =
            tokio::task::spawn_blocking(move || attempts.missing_lent_baseline(&task, &attempt));
        let Ok(Ok(Some((directory, attempt)))) = missing.await else {
            return;
        };
        let name = format!("attempts/{}/start", attempt.as_str());
        let baseline = snapshot(&self.state_dir, &directory, &name, SNAPSHOT_TIMEOUT).await;
        let attempts = self.attempts.clone();
        let stored =
            tokio::task::spawn_blocking(move || attempts.store_lent_baseline(&attempt, baseline));
        if let Ok(Err(error)) = stored.await {
            tracing::warn!(%error, "The start of a lent Attempt was not recorded");
        }
    }

    /// Ends an Attempt whose Lent terminal ended.
    async fn lost(&self, it: &RunningAttempt) {
        let (attempts, task, attempt) =
            (self.attempts.clone(), it.task.clone(), it.attempt.clone());
        let event = EventId::new(format!("gone:{}", attempt.as_str()));
        let lost = AttemptInput::System(SystemEvent::TerminalLost { attempt });
        match tokio::task::spawn_blocking(move || attempts.apply(&task, event, lost)).await {
            Ok(Ok(_) | Err(AttemptsError::Refused(_))) => {}
            Ok(Err(error)) => tracing::error!(%error, "A lost terminal could not be noted"),
            Err(error) => tracing::error!(%error, "A lost terminal could not be noted"),
        }
    }

    /// Stores whether a lent agent can take its Task now. What waits for that is tried again then.
    async fn note_agent(&self, it: &RunningAttempt, agent: AgentIs) -> bool {
        let (attempts, task) = (self.attempts.clone(), it.task.clone());
        match tokio::task::spawn_blocking(move || attempts.note_agent(&task, agent)).await {
            Ok(Ok(())) => true,
            Ok(Err(error)) => {
                tracing::error!(%error, "What a lent agent does could not be noted");
                false
            }
            Err(error) => {
                tracing::error!(%error, "What a lent agent does could not be noted");
                false
            }
        }
    }

    /// Follows one stream until it ends. Says whether it showed anything.
    async fn follow(&self, it: &RunningAttempt, mut statuses: mpsc::Receiver<ChatStatus>) -> bool {
        let mut sight = Sight::new();
        let mut quiet_at: Option<Instant> = None;
        let mut any = false;
        let mut noted: Option<AgentIs> = None;
        loop {
            tokio::select! {
                status = statuses.recv() => {
                    let Some(status) = status else { return any };
                    any = true;
                    sight.see(&status);
                    let agent = agent_is(&status);
                    if is_lent(it) && noted != Some(agent) && self.note_agent(it, agent).await {
                        noted = Some(agent);
                    }
                    // One that never took up its first message has nothing to do either.
                    let idle = matches!(status.phase, Some(Phase::Idle(_) | Phase::NotStarted(_)));
                    quiet_at = idle.then(|| Instant::now() + self.quiet_after);
                }
                () = until(sight.due()) => {
                    self.requests.settle(it, &mut sight).await;
                }
                () = until(quiet_at) => {
                    let again = self.went_quiet(it).await;
                    quiet_at = again.then(|| Instant::now() + self.quiet_after);
                }
            }
        }
    }

    /// Returns whether to come back while the agent stays quiet: it is asked for its report, and
    /// when that does not help the Bot is woken, once each in an Attempt.
    async fn went_quiet(&self, it: &RunningAttempt) -> bool {
        let (attempts, it) = (self.attempts.clone(), it.clone());
        let noted = tokio::task::spawn_blocking(move || note(&attempts, it)).await;
        match noted {
            Ok(Ok(again)) => again,
            // The agent reported at the last moment.
            Ok(Err(AttemptsError::Refused(_))) => false,
            Ok(Err(error)) => {
                tracing::error!(%error, "A quiet agent could not be noted");
                true
            }
            Err(error) => {
                tracing::error!(%error, "A quiet agent could not be noted");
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
    matches!(it.terminal, WorksIn::Lent(_))
}

fn note(attempts: &Attempts, it: RunningAttempt) -> Result<bool, AttemptsError> {
    let lent = is_lent(&it);
    let RunningAttempt { task, attempt, .. } = it;
    let (work, waits) = attempts.snapshot(|conn| {
        let (work, _) = attempts.read_in(conn, &task)?;
        Ok((work, Attempts::has_words_for(conn, &task, &attempt)?))
    })?;
    // The agent has nothing to do because Sigo has not typed it yet. A lent one may rest for hours
    // until its Task is written or its message field is free. That changes its status, so no timer
    // runs until then.
    if waits {
        return Ok(!lent);
    }
    let asked = work.nudged.contains(&attempt);
    let time = if asked { 2 } else { 1 };
    let event = EventId::new(format!("quiet:{}:{time}", attempt.as_str()));
    if !work.applied.contains(&event) {
        let quiet = AttemptInput::System(SystemEvent::WentQuiet { attempt });
        attempts.apply(&task, event, quiet)?;
    }
    Ok(!asked)
}
