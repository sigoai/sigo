//! Follows the terminal of every running Attempt: it hands over what the agent asks, and notices an
//! agent that stops without a report (ADR-0104).
//!
//! An agent that waits for an answer, or on a screen of its own, is not quiet: it has something to
//! say. How long an agent may work is not decided here.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::chat::v1::ChatStatus;
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::runtime::v1::AttemptTerminal;
use tokio::sync::mpsc;
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{Instant, sleep, sleep_until};
use tokio_util::sync::CancellationToken;

use super::requests::{RequestIntake, Sight};
use super::terminals::AttemptTerminalsPort;
use crate::attempt_machine::{AttemptId, AttemptInput, EventId, SystemEvent};
use crate::attempts::{Attempts, AttemptsError, RunningAttempt};

/// An agent can end a turn just before it goes on by itself.
pub(crate) const QUIET_AFTER: Duration = Duration::from_secs(10);
const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

pub(crate) struct TerminalWatcher {
    pub(crate) attempts: Attempts,
    pub(crate) terminals: Arc<dyn AttemptTerminalsPort>,
    pub(crate) quiet_after: Duration,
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
        let mut sight = Sight::new();
        let mut quiet_at: Option<Instant> = None;
        let mut any = false;
        loop {
            tokio::select! {
                status = statuses.recv() => {
                    let Some(status) = status else { return any };
                    any = true;
                    sight.see(&status);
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

fn note(attempts: &Attempts, it: RunningAttempt) -> Result<bool, AttemptsError> {
    let RunningAttempt { task, attempt, .. } = it;
    let (work, waits) = attempts.snapshot(|conn| {
        let (work, _) = attempts.read_in(conn, &task)?;
        Ok((work, Attempts::has_words_for(conn, &task, &attempt)?))
    })?;
    // The agent has nothing to do because Sigo has not typed it yet.
    if waits {
        return Ok(true);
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
