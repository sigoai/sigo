//! Reads what agents ask in the terminals of their Attempts, and hands it to the Attempt state
//! machine.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use rusqlite::Transaction;
use sigo_protocol::bots::v1::BotGuardrailRule;
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{ChatRequestKind, ChatStatus};
use sigo_protocol::runtime::v1::AttemptTerminal;
use sigo_types::report_command::{ReportCommand, parse_report_line};
use tokio::sync::mpsc;
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::record::{Asked, AskedKind, Record, Records};
use super::{Sorted, sort};
use crate::attempt_machine::{
    AskedOf, AttemptId, AttemptInput, AttemptStatus, EventId, Judge, RequestId, RequestStatus,
    SystemEvent, TaskOutcome,
};
use crate::attempts::{Attempts, AttemptsError, RunningAttempt};
use crate::foreman::AttemptTerminalsPort;
use crate::presets::AutonomyLevel;
use crate::store::BotStore;
use crate::turns::TurnEngine;

/// How long a terminal must show the same before Sigo acts on it. A screen is drawn in steps, and a
/// question is found in the transcript a moment after it shows.
const SETTLED: Duration = Duration::from_millis(500);
/// The same for what often stands there only until the agent has drawn the rest.
const SCREEN_SETTLED: Duration = Duration::from_secs(2);
const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

/// Watches the terminal of every running Attempt.
pub(crate) struct RequestWatcher {
    pub(crate) attempts: Attempts,
    pub(crate) bots: BotStore,
    pub(crate) turns: TurnEngine,
    pub(crate) terminals: Arc<dyn AttemptTerminalsPort>,
    /// The program and the state directory in the report command that Sigo hands out.
    pub(crate) report: (String, String),
}

/// What a terminal shows now.
#[derive(Debug, Clone)]
enum Shown {
    /// The agent works or rests.
    Nothing,
    /// It cannot be read now, which says nothing about its Requests.
    Unknown,
    Request {
        chat_id: String,
        asked: Asked,
        /// The whole command is one report command. `asked` does not show its token.
        report: Option<ReportCommand>,
    },
}

impl Shown {
    fn of(status: &ChatStatus) -> Self {
        match &status.phase {
            Some(Phase::NotStarted(_) | Phase::Idle(_) | Phase::Working(_)) => Self::Nothing,
            Some(Phase::Asking(asking)) => match &asking.request {
                Some(request) => Self::Request {
                    chat_id: request.id.clone(),
                    asked: Asked::of_request(request),
                    report: parse_report_line(&request.command)
                        .filter(|_| request.kind() == ChatRequestKind::Permission)
                        .map(|line| line.command),
                },
                None => Self::Unknown,
            },
            Some(Phase::Panel(panel)) => Self::Request {
                chat_id: panel.id.clone(),
                asked: Asked::of_panel(panel),
                report: None,
            },
            Some(Phase::Unavailable(_)) | None => Self::Unknown,
        }
    }

    /// Whether this is what `other` shows. The text on a screen of the agent's own may move on.
    fn is_same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Nothing, Self::Nothing) | (Self::Unknown, Self::Unknown) => true,
            (
                Self::Request { chat_id, asked, .. },
                Self::Request {
                    chat_id: other_id,
                    asked: other_asked,
                    ..
                },
            ) => chat_id == other_id && is_same_request(asked, other_asked),
            _ => false,
        }
    }

    const fn settles_in(&self) -> Duration {
        match self {
            Self::Request { asked, .. }
                if matches!(asked.kind, AskedKind::List | AskedKind::Screen) =>
            {
                SCREEN_SETTLED
            }
            _ => SETTLED,
        }
    }
}

pub(super) fn is_same_request(asked: &Asked, other: &Asked) -> bool {
    asked == other || (asked.kind == AskedKind::Screen && other.kind == AskedKind::Screen)
}

impl RequestWatcher {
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
                Ok(Err(error)) => tracing::error!(%error, "The running Attempts cannot be read"),
                Err(error) => tracing::error!(%error, "The running Attempts cannot be read"),
            }
            while watches.try_join_next().is_some() {}
            if news.changed().await.is_err() {
                return;
            }
        }
    }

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
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(LAST_RETRY);
        }
    }

    /// Takes in what the terminal shows until the stream ends. Says whether it showed anything.
    async fn follow(&self, it: &RunningAttempt, mut statuses: mpsc::Receiver<ChatStatus>) -> bool {
        let mut shown = Shown::Unknown;
        let mut due: Option<Instant> = None;
        let mut any = false;
        loop {
            tokio::select! {
                status = statuses.recv() => {
                    let Some(status) = status else { return any };
                    any = true;
                    let now = Shown::of(&status);
                    if !now.is_same(&shown) {
                        due = Some(Instant::now() + now.settles_in());
                        shown = now;
                    }
                }
                () = tokio::time::sleep_until(due.unwrap_or_else(Instant::now)), if due.is_some() => {
                    due = match self.take_in(it, &shown).await {
                        Ok(()) => None,
                        Err(error) => {
                            tracing::warn!(attempt = it.attempt.as_str(), %error, "A Request cannot be stored");
                            Some(Instant::now() + LAST_RETRY)
                        }
                    };
                }
            }
        }
    }

    async fn take_in(&self, it: &RunningAttempt, shown: &Shown) -> Result<(), AttemptsError> {
        if matches!(shown, Shown::Unknown) {
            return Ok(());
        }
        let (attempts, it, shown) = (self.attempts.clone(), it.clone(), shown.clone());
        let (bots, turns, report) = (self.bots.clone(), self.turns.clone(), self.report.clone());
        tokio::task::spawn_blocking(move || {
            if attempts.snapshot(|conn| Ok(Step::next(&attempts, conn, &it, &shown)?.is_none()))? {
                return Ok(());
            }
            let bot = bots.get_bot(it.bot.as_str())?;
            let (level, rules) = bot.map_or_else(Default::default, |bot| {
                (
                    AutonomyLevel::of_stored(&bot.autonomy_level),
                    bot.guardrails,
                )
            });
            let judge = if level == AutonomyLevel::AskEverything || !turns.can_judge(&it.bot) {
                Judge::Owner
            } else {
                Judge::Bot
            };
            let sorter = Sorter {
                rules,
                judge,
                report,
            };
            attempts.transaction(move |attempts, tx, now_ms| {
                while let Some(step) = Step::next(attempts, tx, &it, &shown)? {
                    sorter.take(attempts, tx, &it, step, now_ms)?;
                }
                Ok(())
            })
        })
        .await?
    }
}

/// One thing that is stored differently from what the terminal shows.
enum Step {
    /// The terminal no longer asks this.
    Gone(RequestId),
    /// It says something else than before.
    Changed(RequestId, Asked),
    New {
        chat_id: String,
        asked: Asked,
        report: Option<ReportCommand>,
        /// It was answered already, and still or again stands there.
        again: bool,
    },
}

impl Step {
    fn next(
        attempts: &Attempts,
        conn: &rusqlite::Connection,
        it: &RunningAttempt,
        shown: &Shown,
    ) -> Result<Option<Self>, AttemptsError> {
        let (work, _) = attempts.read_in(conn, &it.task)?;
        let runs = work.outcome == TaskOutcome::Open
            && work
                .attempt(&it.attempt)
                .is_some_and(|attempt| attempt.status == AttemptStatus::Running);
        if !runs {
            return Ok(None);
        }
        let records = Records {
            conn,
            task: &it.task,
        }
        .all()?;
        let shown = match shown {
            Shown::Request {
                chat_id,
                asked,
                report,
            } => Some((chat_id, asked, report)),
            Shown::Nothing | Shown::Unknown => None,
        };
        // What is being sent now may leave the screen before the sender knows that it arrived.
        let left = work.requests.iter().find(|request| {
            request.attempt == it.attempt
                && request.status == RequestStatus::Open
                && !records.iter().any(|record| {
                    record.request == request.id
                        && shown.is_some_and(|(chat_id, ..)| *chat_id == record.chat_id)
                })
        });
        if let Some(left) = left {
            return Ok(Some(Self::Gone(left.id.clone())));
        }
        let Some((chat_id, asked, report)) = shown else {
            return Ok(None);
        };
        let known = records.iter().rev().find(|it| it.chat_id == *chat_id);
        let Some(known) = known else {
            return Ok(Some(Self::New {
                chat_id: chat_id.clone(),
                asked: asked.clone(),
                report: report.clone(),
                again: false,
            }));
        };
        let waits = match work.request(&known.request) {
            // Who sends the answer compares it with what is shown.
            Some(request) if request.status == RequestStatus::Sending => return Ok(None),
            Some(request) => request.status == RequestStatus::Open,
            // The report command, which is no Request of the machine.
            None => Attempts::lets_report_through(conn, &it.task, &known.request)?,
        };
        Ok(if !waits {
            Some(Self::New {
                chat_id: chat_id.clone(),
                asked: asked.clone(),
                report: None,
                again: true,
            })
        } else if is_same_request(&known.asked, asked) {
            None
        } else {
            Some(Self::Changed(known.request.clone(), asked.clone()))
        })
    }
}

/// Decides in a fixed order who answers a Request.
struct Sorter {
    rules: Vec<BotGuardrailRule>,
    judge: Judge,
    report: (String, String),
}

impl Sorter {
    fn take(
        &self,
        attempts: &Attempts,
        tx: &Transaction<'_>,
        it: &RunningAttempt,
        step: Step,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        let records = Records {
            conn: tx,
            task: &it.task,
        };
        let system = |id: String, event| {
            let (id, input) = (EventId::new(id), AttemptInput::System(event));
            attempts.apply_in(tx, &it.task, id, input, now_ms)
        };
        match step {
            Step::Gone(request) => {
                let event = format!("gone:{}", request.as_str());
                system(event, SystemEvent::RequestGone { request })?;
            }
            Step::Changed(request, asked) => {
                records.change(&request, &asked)?;
                let (work, _) = attempts.read_in(tx, &it.task)?;
                // The Bot is judging what it said before.
                if work
                    .request(&request)
                    .is_some_and(|it| it.asked_of == AskedOf::Bot)
                {
                    let event = format!("changed:{}", request.as_str());
                    system(event, SystemEvent::NotJudged { request })?;
                }
            }
            Step::New {
                chat_id,
                asked,
                report,
                again,
            } => {
                let request = if again || asked.kind == AskedKind::Screen {
                    RequestId::new(format!("{chat_id}@{now_ms}"))
                } else {
                    RequestId::new(chat_id.clone())
                };
                let sorted = if Attempts::is_report_of(tx, it, report.as_ref(), &self.report)? {
                    Sorted::report()
                } else {
                    sort(&asked, &self.rules)
                };
                // What was answered before and is still there is beyond the Bot.
                let judge = if again || !sorted.for_bot {
                    Judge::Owner
                } else {
                    self.judge
                };
                records.add(
                    &it.attempt,
                    &Record {
                        request: request.clone(),
                        chat_id,
                        asked,
                        guardrail: sorted.guardrail,
                        answer: None,
                        answered_at: None,
                        correction: None,
                        asked_at: now_ms,
                    },
                )?;
                let event = format!("asked:{}", request.as_str());
                system(
                    event,
                    SystemEvent::Asked {
                        attempt: it.attempt.clone(),
                        request,
                        class: sorted.class,
                        judge,
                    },
                )?;
            }
        }
        Ok(())
    }
}
