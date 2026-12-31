//! Reads what agents ask in the terminals of their Attempts, and hands it to the Attempt state
//! machine.

use std::path::PathBuf;
use std::time::Duration;

use rusqlite::{Connection, Transaction};
use sigo_types::id::ChatRequestId;
use sigo_types::report_command::{ReportCommand, parse_report_line};
use tokio::time::Instant;

use super::RequestPolicy;
use super::record::{Asked, AskedKind, Record, Records};
use super::{Sorted, sort};
use crate::agent_status::{AgentPhase, AgentStatus, ShownRequestKind};
use crate::attempt_machine::{
    Attempt, AttemptInput, AttemptTerminal, EventId, Judge, RequestId, RequestStatus, SystemEvent,
    TaskOutcome,
};
use crate::attempts::guardrails::GuardrailRule;
use crate::attempts::{Attempts, AttemptsError, RunningAttempt};
use std::sync::Arc;

/// How long a terminal must show the same before Sigo acts on it. A screen is drawn in steps, and a
/// question is found in the transcript a moment after it shows.
pub(super) const SETTLED: Duration = Duration::from_millis(500);
/// The same for what often stands there only until the agent has drawn the rest.
const SCREEN_SETTLED: Duration = Duration::from_secs(2);
/// How long after a change of the Task a dialog that still stands there is compared with what is stored.
/// The terminal may show an answered one for a moment longer.
const COMPARED_AFTER: Duration = Duration::from_secs(3);
const STORE_AGAIN: Duration = Duration::from_secs(30);

/// Stores the Requests that the terminals of running Attempts show.
pub struct RequestIntake {
    pub attempts: Attempts,
    pub policy: Arc<dyn RequestPolicy>,
    /// The program and the state directory in the report command that Sigo hands out.
    pub report: (String, String),
}

/// What a terminal shows now.
#[derive(Debug, Clone)]
enum Shown {
    /// The agent works.
    Nothing,
    /// It has nothing to do, as after it stopped. What it asked in plain text still stands.
    Rests,
    /// It cannot be read now, which says nothing about its Requests.
    Unknown,
    Request {
        chat_id: ChatRequestId,
        asked: Asked,
        /// The whole command is one report command. `asked` does not show its token.
        report: Option<ReportCommand>,
    },
}

impl Shown {
    fn of(status: &AgentStatus) -> Self {
        match &status.phase {
            AgentPhase::NotStarted | AgentPhase::Idle { .. } => Self::Rests,
            AgentPhase::Working { .. } => Self::Nothing,
            AgentPhase::Asking(request) => Self::Request {
                chat_id: request.request.clone(),
                asked: Asked::of_request(request),
                report: parse_report_line(&request.command)
                    .filter(|_| request.kind == ShownRequestKind::Permission)
                    .map(|line| line.command),
            },
            AgentPhase::Panel(panel) => Self::Request {
                chat_id: panel.panel.clone(),
                asked: Asked::of_panel(panel),
                report: None,
            },
            AgentPhase::Unavailable { .. } | AgentPhase::Unknown => Self::Unknown,
        }
    }

    /// Whether this is what `other` shows. The text on a screen of the agent's own may move on.
    fn is_same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Nothing, Self::Nothing)
            | (Self::Rests, Self::Rests)
            | (Self::Unknown, Self::Unknown) => true,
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

/// The last thing that one terminal showed, and when it counts.
pub(crate) struct Sight {
    shown: Shown,
    due: Option<Instant>,
    /// It was taken in before, and `due` is for another comparison.
    is_known: bool,
}

impl Sight {
    pub(crate) const fn new() -> Self {
        Self {
            shown: Shown::Unknown,
            due: None,
            is_known: false,
        }
    }

    pub(crate) fn see(&mut self, status: &AgentStatus) {
        let now = Shown::of(status);
        if !now.is_same(&self.shown) {
            self.due = Some(Instant::now() + now.settles_in());
            self.shown = now;
            self.is_known = false;
        }
    }

    /// Something was stored about the Task. A Request can have ended while its dialog stays, and then
    /// nobody would be asked.
    pub(crate) fn compare_again(&mut self) {
        if self.is_known && matches!(self.shown, Shown::Request { .. }) {
            self.due = Some(Instant::now() + COMPARED_AFTER);
        }
    }

    /// When [`RequestIntake::settle`] has something to do.
    pub(crate) const fn due(&self) -> Option<Instant> {
        self.due
    }
}

impl RequestIntake {
    /// Takes in what the terminal has shown long enough.
    pub(crate) async fn settle(&self, it: &RunningAttempt, sight: &mut Sight) {
        sight.due = match self.take_in(it, &sight.shown).await {
            Ok(()) => {
                sight.is_known = true;
                None
            }
            Err(error) => {
                tracing::warn!(attempt = it.attempt.as_str(), %error, "A Request cannot be stored");
                Some(Instant::now() + STORE_AGAIN)
            }
        };
    }

    async fn take_in(&self, it: &RunningAttempt, shown: &Shown) -> Result<(), AttemptsError> {
        if matches!(shown, Shown::Unknown) {
            return Ok(());
        }
        let directory = {
            let (it, shown) = (it.clone(), shown.clone());
            let read = move |attempts: &Attempts, conn: &Connection| {
                if Step::next(attempts, conn, &it, &shown)?.is_none() {
                    return Ok(None);
                }
                Ok(Some(directory_of(conn, &it)?))
            };
            self.attempts.snapshot(read).await?
        };
        let Some(directory) = directory else {
            return Ok(());
        };
        let Some((supervisor, judge, rules)) = self.judge_of(it).await? else {
            return Ok(());
        };
        let sorted = match shown {
            Shown::Request { asked, .. } => {
                let asked = asked.clone();
                let policy = Arc::clone(&self.policy);
                // It looks into the repository of the agent, so it runs where files may be read.
                let sort = move |_: &Attempts, _: &Connection| {
                    Ok(sort(&asked, &rules, directory.as_deref(), |asked| {
                        policy.fits(asked)
                    }))
                };
                Some(self.attempts.snapshot(sort).await?)
            }
            Shown::Nothing | Shown::Rests | Shown::Unknown => None,
        };
        let sorter = Sorter {
            sorted,
            judge,
            report: self.report.clone(),
        };
        let (it, shown) = (it.clone(), shown.clone());
        self.attempts
            .transaction(move |attempts, tx, now_ms| {
                if attempts.supervisor(tx, &it.task)? != sigo_tasks::LocalAssignee::Bot(supervisor)
                {
                    return Ok(());
                }
                while let Some(step) = Step::next(attempts, tx, &it, &shown)? {
                    sorter.take(attempts, tx, &it, step, now_ms)?;
                }
                Ok(())
            })
            .await
    }

    /// Who answers what code leaves open, and the Guardrails of the Bot.
    pub(super) async fn judge_of(
        &self,
        it: &RunningAttempt,
    ) -> Result<Option<(sigo_types::id::BotId, Judge, Vec<GuardrailRule>)>, AttemptsError> {
        let sigo_tasks::LocalAssignee::Bot(supervisor) =
            self.attempts.supervisor_for(&it.task).await?
        else {
            return Ok(None);
        };
        let (judge, rules) = self.policy.policy(&supervisor).await?;
        Ok(Some((supervisor, judge, rules)))
    }
}

/// Where the agent works.
pub(super) fn directory_of(
    conn: &Connection,
    it: &RunningAttempt,
) -> Result<Option<PathBuf>, AttemptsError> {
    match it.terminal {
        AttemptTerminal::Bot(_) => Attempts::launch_directory(conn, &it.attempt),
        AttemptTerminal::Lent(_) => {
            Ok(Attempts::loan_for(conn, &it.task)?.map(|loan| loan.directory))
        }
    }
}

/// One thing that is stored differently from what the terminal shows.
enum Step {
    /// The terminal no longer asks this, or not in these words. An answer names a Request, so other
    /// words are another one: nobody answers what they did not read, and the Guardrails see it anew.
    Gone(RequestId),
    New {
        chat_id: ChatRequestId,
        asked: Asked,
        report: Option<ReportCommand>,
        /// It was answered already, and still or again stands there, or it said something else before.
        again: bool,
    },
}

impl Step {
    fn next(
        attempts: &Attempts,
        conn: &Connection,
        it: &RunningAttempt,
        shown: &Shown,
    ) -> Result<Option<Self>, AttemptsError> {
        let (work, _) = attempts.read_in(conn, &it.task)?;
        let runs = work.outcome == TaskOutcome::Open
            && work.attempt(&it.attempt).is_some_and(Attempt::has_agent);
        if !runs {
            return Ok(None);
        }
        let records = Records {
            conn,
            task: &it.task,
        }
        .all()?;
        let rests = matches!(shown, Shown::Rests);
        let shown = match shown {
            Shown::Request {
                chat_id,
                asked,
                report,
            } => Some((chat_id, asked, report)),
            Shown::Nothing | Shown::Rests | Shown::Unknown => None,
        };
        // What is being sent now may leave the screen before the sender knows that it arrived.
        let left = work.requests.iter().find(|request| {
            request.attempt == it.attempt
                && request.status == RequestStatus::Open
                && !records.iter().any(|record| {
                    record.request == request.id
                        && if record.asked.kind == AskedKind::Stopped {
                            rests
                        } else {
                            shown.is_some_and(|(chat_id, asked, _)| {
                                record.chat_id.as_ref() == Some(chat_id)
                                    && is_same_request(&record.asked, asked)
                            })
                        }
                })
        });
        if let Some(left) = left {
            return Ok(Some(Self::Gone(left.id.clone())));
        }
        let Some((chat_id, asked, report)) = shown else {
            return Ok(None);
        };
        let known = records
            .iter()
            .rev()
            .find(|it| it.chat_id.as_ref() == Some(chat_id));
        let Some(known) = known else {
            return Ok(Some(Self::New {
                chat_id: chat_id.clone(),
                asked: asked.clone(),
                report: report.clone(),
                again: false,
            }));
        };
        let waits = match work.request(&known.request) {
            // Who sends the answer compares it with what is shown, as for the report command.
            Some(request) if request.status == RequestStatus::Sending => return Ok(None),
            Some(request) => request.status == RequestStatus::Open,
            // The report command, which is no Request of the machine.
            None => Attempts::lets_report_through(conn, &it.task, &known.request)?,
        };
        Ok((!waits).then(|| Self::New {
            chat_id: chat_id.clone(),
            asked: asked.clone(),
            report: None,
            // A handover invalidates the old decision. Classify the live prompt
            // from scratch under the new Bot, with a fresh request ID.
            again: !work.request(&known.request).is_some_and(|it| {
                it.asked_of == crate::AskedOf::Supervisor && it.status == RequestStatus::Expired
            }),
        }))
    }
}

/// Decides in a fixed order who answers a Request.
struct Sorter {
    /// What code alone says about the Request that is shown.
    sorted: Option<Sorted>,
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
            Step::New {
                chat_id,
                asked,
                report,
                again,
            } => {
                let request = if again
                    || asked.kind == AskedKind::Screen
                    || records.find(&RequestId::first(&chat_id))?.is_some()
                {
                    RequestId::again(&chat_id, now_ms)
                } else {
                    RequestId::first(&chat_id)
                };
                let sorted = if Attempts::is_report_of(tx, it, report.as_ref(), &self.report)? {
                    Sorted::report()
                } else {
                    self.sorted.clone().unwrap_or(Sorted::UNREADABLE)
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
                        chat_id: Some(chat_id),
                        asked,
                        guardrail: sorted.guardrail,
                        answer: None,
                        answered_at: None,
                        correction: None,
                        corrected_at: None,
                        asked_at: now_ms,
                        reason: None,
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
