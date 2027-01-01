//! Finds **Bot terminals** in the local `herdr-core` by the label they were started with, and notices
//! the ones that ended (ADR-0104 "Recovery").
//!
//! Every unfinished Attempt whose terminal was started is looked at when Sigo starts, when its core is
//! reached again, and when core says that something ended. A terminal that does not run any more loses
//! its Attempt. A core that cannot be reached proves nothing: it is tried again until it answers, and
//! until then clients show that, also for a **Lent terminal**. Whether that one still lives, the
//! watcher learns from the Host daemon, which reads and types there.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::labels::{SIGO_BOT_ATTEMPT_LABEL, SIGO_BOT_EARLIER_ATTEMPT_LABEL};
use herdr_client::session::{CoreEventSubscription, CoreSession};
use herdr_client::types::{
    CoreErrorKind, EventsSubscribeParams, Terminal, TerminalListParams, TerminalState,
};
use rusqlite::{Connection, OptionalExtension};
use sigo_store::row_id;
use sigo_types::id::{CoreId, TaskId, TerminalId};
use sigo_types::sync::MutexExt;
use thiserror::Error;
use tokio::sync::watch;
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::sleep;
use tokio_util::sync::CancellationToken;

use super::{Attempts, AttemptsError, EarlierWork};
use crate::attempt_machine::{
    AttemptId, AttemptInput, AttemptStatus, AttemptTerminal, EventId, LentTerminal, SystemEvent,
};
use crate::core_sessions::{CORE_RPC_TIMEOUT, TerminalSessions};

const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

/// Where a Bot terminal was started. Stored before core is asked, so that a second hand-out of the
/// effect looks for the terminal in the right place.
pub(super) struct Launch {
    pub(super) core_id: CoreId,
    pub(super) directory: PathBuf,
    pub(super) earlier: Option<EarlierWork>,
}

/// Why it is not known what became of a terminal. Another look can tell.
#[derive(Debug, Error)]
pub(super) enum Unknown {
    #[error("the core of the terminal cannot be reached")]
    NoCore,
    #[error("herdr-core did not answer")]
    NoAnswer,
    #[error("the terminal does not end")]
    StillRuns,
    #[error(transparent)]
    Core(#[from] CoreError),
    #[error(transparent)]
    Store(#[from] AttemptsError),
}

impl Attempts {
    pub(super) async fn launch_of(
        &self,
        attempt: &AttemptId,
    ) -> Result<Option<Launch>, AttemptsError> {
        let attempt = attempt.clone();
        self.snapshot(move |_, conn| {
            let earlier = Self::earlier_work_in(conn, &attempt)?;
            Ok(conn
                .query_row(
                    "SELECT core_id, directory FROM attempt_launches WHERE attempt_id = ?1",
                    [attempt.as_str()],
                    |row| {
                        Ok(Launch {
                            core_id: row_id(row, 0)?,
                            directory: row.get::<_, String>(1)?.into(),
                            earlier,
                        })
                    },
                )
                .optional()?)
        })
        .await
    }

    /// Every unfinished Attempt that has a terminal, by the ID of its core.
    async fn in_terminals(&self) -> Result<HashMap<CoreId, Vec<Held>>, AttemptsError> {
        self.snapshot(|this, conn| {
            let mut by_core: HashMap<CoreId, Vec<Held>> = HashMap::new();
            for task in unfinished_tasks(conn)? {
                let (work, _) = this.read_in(conn, &task)?;
                let Some(attempt) = work.unfinished_attempt() else {
                    continue;
                };
                let terminal = match attempt.terminal() {
                    // Nothing tells that this agent is gone.
                    None => continue,
                    Some(AttemptTerminal::Bot(terminal)) => terminal,
                    Some(AttemptTerminal::Lent(LentTerminal(place))) => {
                        let core_id = place.core_id.clone();
                        let terminal = if super::workspace::keeps(conn, &task)? {
                            HeldTerminal::Workspace(place.terminal_id.clone())
                        } else {
                            HeldTerminal::Lent
                        };
                        by_core.entry(core_id).or_default().push(Held {
                            task,
                            attempt: attempt.id.clone(),
                            terminal,
                        });
                        continue;
                    }
                };
                // The launcher starts this one, and sees itself what comes of it.
                if attempt.status == AttemptStatus::Queued && !attempt.goes_on() {
                    continue;
                }
                let Some(core_id) = core_of(conn, terminal.label())? else {
                    continue;
                };
                by_core.entry(core_id).or_default().push(Held {
                    task,
                    attempt: attempt.id.clone(),
                    terminal: HeldTerminal::Bot(terminal.label().clone()),
                });
            }
            Ok(by_core)
        })
        .await
    }

    /// Notes whether the core that `attempt` needs can be reached. It is not stored: it says something
    /// about now.
    pub(super) fn note_core(&self, attempt: &AttemptId, reached: bool) {
        let mut waiting = self.waiting_for_core.lock_unpoisoned();
        let changed = if reached {
            waiting.remove(attempt)
        } else {
            waiting.insert(attempt.clone())
        };
        drop(waiting);
        if changed {
            self.stored.send_replace(());
        }
    }

    /// Whether `attempt` cannot go on, or be looked at, because its core cannot be reached.
    pub fn waits_for_core(&self, attempt: &AttemptId) -> bool {
        self.waiting_for_core.lock_unpoisoned().contains(attempt)
    }
}

/// An unfinished Attempt that has a terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Held {
    task: TaskId,
    attempt: AttemptId,
    terminal: HeldTerminal,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum HeldTerminal {
    Bot(AttemptId),
    /// The agent watcher follows a Local Task's conversation.
    Lent,
    /// Workspace work follows the person's terminal even if its agent exits.
    Workspace(TerminalId),
}

fn unfinished_tasks(conn: &Connection) -> Result<Vec<TaskId>, AttemptsError> {
    let ids: Vec<String> = conn
        .prepare_cached("SELECT DISTINCT task_id FROM attempt_history WHERE ended_at IS NULL")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    super::parse_tasks(ids)
}

fn core_of(conn: &Connection, label: &AttemptId) -> Result<Option<CoreId>, AttemptsError> {
    Ok(conn
        .query_row(
            "SELECT core_id FROM attempt_launches WHERE attempt_id = ?1",
            [label.as_str()],
            |row| row_id(row, 0),
        )
        .optional()?)
}

/// The terminals started for `attempt`, also finished ones.
pub(super) async fn find_terminals(
    core: &CoreSession,
    attempt: &AttemptId,
) -> Result<Vec<Terminal>, Unknown> {
    let mut terminals = Vec::new();
    for label in [SIGO_BOT_ATTEMPT_LABEL, SIGO_BOT_EARLIER_ATTEMPT_LABEL] {
        let label = (label.to_owned(), attempt.as_str().to_owned());
        let list = core.terminal_list(TerminalListParams {
            all: Some(true),
            labels: Some(BTreeMap::from([label])),
        });
        match tokio::time::timeout(CORE_RPC_TIMEOUT, list).await {
            Ok(Ok(found)) => terminals.extend(found.terminals),
            Ok(Err(error)) => return Err(error.into()),
            Err(_) => return Err(Unknown::NoAnswer),
        }
    }
    Ok(terminals)
}

pub(super) fn runs(terminal: &Terminal) -> bool {
    terminal.state != TerminalState::Finished
}

/// Ends the Attempts whose Bot terminals ended.
pub struct TerminalGuard {
    pub attempts: Attempts,
    pub cores: Arc<dyn TerminalSessions>,
}

impl TerminalGuard {
    /// Runs until `stop`.
    pub async fn run(self, stop: CancellationToken) {
        tokio::select! {
            biased;
            () = stop.cancelled() => {}
            () = Arc::new(self).guard_all() => {}
        }
    }

    async fn guard_all(self: Arc<Self>) {
        // Before the first look, so that no change falls between them.
        let mut news = self.attempts.watch_stored();
        let mut guards: JoinSet<()> = JoinSet::new();
        let mut guarded: HashMap<CoreId, (watch::Sender<Vec<Held>>, AbortHandle)> = HashMap::new();
        loop {
            news.borrow_and_update();
            match self.attempts.in_terminals().await {
                Ok(by_core) => {
                    guarded.retain(|core, (_, guard)| {
                        let needed = by_core.contains_key(core);
                        if !needed {
                            guard.abort();
                        }
                        needed && !guard.is_finished()
                    });
                    for (core, held) in by_core {
                        if let Some((known, _)) = guarded.get(&core) {
                            known.send_if_modified(|known| {
                                let changed = *known != held;
                                *known = held;
                                changed
                            });
                        } else {
                            let (known, holds) = watch::channel(held);
                            let guard = Arc::clone(&self).guard(core.clone(), holds);
                            guarded.insert(core, (known, guards.spawn(guard)));
                        }
                    }
                }
                Err(error) => tracing::error!(%error, "Unfinished Attempts cannot be read"),
            }
            while guards.try_join_next().is_some() {}
            if news.changed().await.is_err() {
                return;
            }
        }
    }

    /// Looks after the terminals on one core until no Attempt needs it, which aborts this.
    async fn guard(self: Arc<Self>, core_id: CoreId, mut held: watch::Receiver<Vec<Held>>) {
        let mut delay = FIRST_RETRY;
        loop {
            let (all_known, events) = match self.look(&core_id, &mut held).await {
                Ok(looked) => looked,
                Err(why) => {
                    tracing::warn!(%core_id, %why, "The terminals of Attempts cannot be looked at");
                    for it in held.borrow().iter() {
                        self.attempts.note_core(&it.attempt, false);
                    }
                    sleep(delay).await;
                    delay = (delay * 2).min(LAST_RETRY);
                    continue;
                }
            };
            delay = FIRST_RETRY;
            tokio::select! {
                () = until_something_ends(events) => {}
                changed = held.changed() => {
                    if changed.is_err() {
                        return;
                    }
                }
                () = sleep(FIRST_RETRY), if !all_known => {}
            }
        }
    }

    /// Ends every Attempt whose terminal does not run any more. Says whether that is known of all of
    /// them, and returns what core tells from before the look on.
    async fn look(
        &self,
        core_id: &CoreId,
        held: &mut watch::Receiver<Vec<Held>>,
    ) -> Result<(bool, CoreEventSubscription), Unknown> {
        let core = self.cores.with_id(core_id).await.ok_or(Unknown::NoCore)?;
        let events = core
            .subscribe_events(EventsSubscribeParams::default(), Some(CORE_RPC_TIMEOUT))
            .await?;
        let mut all_known = true;
        let held = held.borrow_and_update().clone();
        for it in held {
            let gone = match &it.terminal {
                HeldTerminal::Lent => false,
                HeldTerminal::Bot(label) => !find_terminals(&core, label).await?.iter().any(runs),
                HeldTerminal::Workspace(terminal) => {
                    let found = tokio::time::timeout(
                        CORE_RPC_TIMEOUT,
                        core.terminal_get(terminal.as_str()),
                    )
                    .await
                    .map_err(|_| Unknown::NoAnswer)?;
                    match found {
                        Ok(terminal) => terminal.state == TerminalState::Finished,
                        Err(CoreError::Rpc(error)) if error.kind == CoreErrorKind::NotFound => true,
                        Err(error) => return Err(error.into()),
                    }
                }
            };
            self.attempts.note_core(&it.attempt, true);
            if !gone {
                continue;
            }
            all_known &= self.attempts.lose(&it.task, &it.attempt).await;
        }
        Ok((all_known, events))
    }
}

/// Returns when a terminal ended, when some events were missed, or when core went away.
async fn until_something_ends(mut events: CoreEventSubscription) {
    while let Some(Ok(event)) = events.next_event().await {
        match event {
            CoreEventNotification::Event {
                event_type:
                    CoreEventType::Finished { .. } | CoreEventType::Removed | CoreEventType::Lost,
                ..
            }
            | CoreEventNotification::Missed { .. } => return,
            _ => {}
        }
    }
}

/// While it lives, the agent of an Attempt is handing in its report.
pub struct ReportUnderWay {
    attempts: Attempts,
    attempt: AttemptId,
}

impl Attempts {
    /// Keeps `attempt` from being lost until its report is stored, also when the agent ends meanwhile.
    pub fn hold_for_report(&self, attempt: &AttemptId) -> ReportUnderWay {
        let mut reports = self.reports.lock_unpoisoned();
        *reports.entry(attempt.clone()).or_default() += 1;
        drop(reports);
        ReportUnderWay {
            attempts: self.clone(),
            attempt: attempt.clone(),
        }
    }

    /// Ends `attempt` because its terminal is gone, or because its agent left a Lent one. Says whether
    /// that is settled. What the agent hands in at its end counts: the report ends the Attempt.
    pub async fn lose(&self, task: &TaskId, attempt: &AttemptId) -> bool {
        if self.is_reported_on(attempt) {
            return false;
        }
        let event = EventId::new(format!("gone:{}", attempt.as_str()));
        let gone = SystemEvent::TerminalLost {
            attempt: attempt.clone(),
        };
        match self.apply(task, event, AttemptInput::System(gone)).await {
            // Refused: it ended in another way meanwhile.
            Ok(_) | Err(AttemptsError::Refused(_)) => true,
            Err(error) => {
                tracing::error!(%error, "A lost terminal could not be noted");
                false
            }
        }
    }

    fn is_reported_on(&self, attempt: &AttemptId) -> bool {
        self.reports.lock_unpoisoned().contains_key(attempt)
    }
}

impl Drop for ReportUnderWay {
    fn drop(&mut self) {
        let mut reports = self.attempts.reports.lock_unpoisoned();
        if let Some(count) = reports.get_mut(&self.attempt) {
            *count -= 1;
            if *count == 0 {
                reports.remove(&self.attempt);
            }
        }
    }
}
