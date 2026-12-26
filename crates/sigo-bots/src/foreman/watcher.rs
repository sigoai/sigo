//! Watches the agents of running Attempts and notices one that stops without a report (ADR-0104).
//!
//! An agent that waits for an answer, or on a screen of its own, is not quiet: it has something to
//! say. How long an agent may work is not decided here.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::runtime::v1::AttemptTerminal;
use sigo_types::id::TaskId;
use tokio::task::{AbortHandle, JoinSet};
use tokio_util::sync::CancellationToken;

use super::terminals::AttemptTerminalsPort;
use crate::attempt_machine::{
    AttemptId, AttemptInput, AttemptStatus, AttemptTerminal as WorksIn, EventId, SystemEvent,
    TaskOutcome,
};
use crate::attempts::{Attempts, AttemptsError};
use crate::store::BotStore;

/// An agent can end a turn just before it goes on by itself.
pub(crate) const QUIET_AFTER: Duration = Duration::from_secs(10);
const LOOK_AGAIN: Duration = Duration::from_secs(5);

#[derive(Clone)]
pub(crate) struct QuietWatcher {
    pub(crate) attempts: Attempts,
    pub(crate) bots: BotStore,
    pub(crate) terminals: Arc<dyn AttemptTerminalsPort>,
    pub(crate) quiet_after: Duration,
}

/// A running Attempt in a Bot terminal.
#[derive(Clone)]
struct Watched {
    task: TaskId,
    attempt: AttemptId,
    terminal: AttemptTerminal,
}

impl QuietWatcher {
    /// Runs until `stop`.
    pub(crate) async fn run(self, stop: CancellationToken) {
        tokio::select! {
            biased;
            () = stop.cancelled() => {}
            () = self.watch_all() => {}
        }
    }

    async fn watch_all(&self) {
        // Before the first look, so that no change falls between them.
        let mut news = self.attempts.watch_stored();
        let mut watches = JoinSet::new();
        let mut watched: HashMap<AttemptId, AbortHandle> = HashMap::new();
        loop {
            news.borrow_and_update();
            let this = self.clone();
            match tokio::task::spawn_blocking(move || this.running()).await {
                Ok(Ok(running)) => {
                    let now: HashSet<_> = running.iter().map(|it| it.attempt.clone()).collect();
                    watched.retain(|attempt, watch| {
                        let runs = now.contains(attempt);
                        if !runs {
                            watch.abort();
                        }
                        runs
                    });
                    for attempt in running {
                        let id = attempt.attempt.clone();
                        watched
                            .entry(id)
                            .or_insert_with(|| watches.spawn(self.clone().watch(attempt)));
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

    fn running(&self) -> Result<Vec<Watched>, AttemptsError> {
        let found = self.attempts.snapshot(|conn| {
            let mut found = Vec::new();
            for task in Attempts::open_tasks(conn)? {
                let (work, _) = self.attempts.read_in(conn, &task)?;
                if work.outcome == TaskOutcome::Open
                    && let Some(attempt) = work.unfinished_attempt()
                    && attempt.status == AttemptStatus::Running
                    && let WorksIn::Bot(terminal) = &attempt.terminal
                {
                    let bot = Attempts::bot_of(conn, &task)?;
                    found.push((task, attempt.id.clone(), bot, terminal.label().clone()));
                }
            }
            Ok(found)
        })?;
        found
            .into_iter()
            .map(|(task, attempt, bot, label)| {
                let known = self.bots.get_bot(bot.as_str())?;
                Ok(Watched {
                    task,
                    attempt,
                    terminal: AttemptTerminal {
                        bot_id: bot.to_string(),
                        bot_name: known.map_or_else(String::new, |bot| bot.name),
                        attempt_id: label.as_str().to_owned(),
                    },
                })
            })
            .collect()
    }

    /// Runs until the Attempt ends, which aborts it.
    async fn watch(self, watched: Watched) {
        loop {
            if let Ok(mut statuses) = self.terminals.watch(watched.terminal.clone()).await {
                let mut idle = false;
                loop {
                    let next = tokio::select! {
                        next = statuses.recv() => next,
                        () = tokio::time::sleep(self.quiet_after), if idle => {
                            idle = self.went_quiet(&watched).await;
                            continue;
                        }
                    };
                    let Some(status) = next else { break };
                    // One that never took up its first message has nothing to do either.
                    idle = matches!(status.phase, Some(Phase::Idle(_) | Phase::NotStarted(_)));
                }
            }
            // The terminal, its core or the Host daemon is away.
            tokio::time::sleep(LOOK_AGAIN).await;
        }
    }

    /// Returns whether to come back while the agent stays quiet: it is asked for its report, and
    /// when that does not help the Bot is woken, once each in an Attempt.
    async fn went_quiet(&self, watched: &Watched) -> bool {
        let (attempts, watched) = (self.attempts.clone(), watched.clone());
        let noted = tokio::task::spawn_blocking(move || note(&attempts, watched)).await;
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

fn note(attempts: &Attempts, watched: Watched) -> Result<bool, AttemptsError> {
    let Watched { task, attempt, .. } = watched;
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
