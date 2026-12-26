//! Lending the terminal of a running agent to a Bot, and taking it back (ADR-0104).
//!
//! Only a person reaches the calls that change something. A Bot can offer terminals to choose from.

use std::sync::Arc;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sigo_protocol::bots::v1::{
    AgentPermissionMode, CannotLendReason, CheckLendableRequest, CheckLendableResponse,
    DismissLendProposalRequest, LendCandidate, LendProposal, LendProposalState,
    LendTerminalRequest, LendingBot, LentTerminalRef, LentWork, LocalTask, RemoteCandidate,
    RequirementsGiving, TakeBackTerminalRequest, TakeBackTerminalResponse, TerminalLoan,
};
use sigo_protocol::runtime::v1::{AgentTerminal, ExamineTerminalResponse, RuntimeTerminalLoan};
use sigo_rpc::{StatusCode, Trailer};
use sigo_tasks::{
    MAX_TITLE_CHARS, NewLocalTask, RequirementsVersion, TaskAuthor, TaskDescription, TaskTitle,
};
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::{BotId, CoreId, TaskId, TerminalId, TerminalRef};
use uuid::Uuid;

use crate::attempt_machine::{
    AttemptId, AttemptInput, AttemptRefused, CannotLend, LentTerminal, OwnerCommand, TaskOutcome,
};
use crate::attempts::{Attempts, AttemptsError, Giving, HeldLoan, Loan, NewLoan};
use crate::bots_service::{BotsServiceState, bot_not_found, internal_err, invalid_request};
use crate::foreman::{AttemptTerminalsPort, TerminalCallError, lent_ref};
use crate::local_tasks::{LocalTaskWork, of_task, operation_event, task_id, trailer};

const MAX_DEVICE_LABEL_CHARS: usize = 200;
/// Proposals that a conversation still shows.
const SHOWN_PROPOSALS: u32 = 50;
/// What a Task says when no Bot could write it down.
const PLAIN_DRAFT: &str = "Finish what you were asked to do in this conversation.";

/// The terminals a Bot offers on one card.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Offer {
    pub candidates: Vec<Offered>,
    /// Title and machine of the ones that no Bot here can look after.
    pub remote: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Offered {
    pub terminal: TerminalRef,
    pub title: String,
    pub agent: String,
    pub directory: String,
    pub mode: OfferedMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum OfferedMode {
    Asks,
    MayActWithoutAsking,
    DoesNotAsk,
    Unknown,
}

impl From<AgentPermissionMode> for OfferedMode {
    fn from(mode: AgentPermissionMode) -> Self {
        match mode {
            AgentPermissionMode::Asks => Self::Asks,
            AgentPermissionMode::MayActWithoutAsking => Self::MayActWithoutAsking,
            AgentPermissionMode::DoesNotAsk => Self::DoesNotAsk,
            AgentPermissionMode::Unknown | AgentPermissionMode::Unspecified => Self::Unknown,
        }
    }
}

impl From<OfferedMode> for AgentPermissionMode {
    fn from(mode: OfferedMode) -> Self {
        match mode {
            OfferedMode::Asks => Self::Asks,
            OfferedMode::MayActWithoutAsking => Self::MayActWithoutAsking,
            OfferedMode::DoesNotAsk => Self::DoesNotAsk,
            OfferedMode::Unknown => Self::Unknown,
        }
    }
}

/// Reads the address of a terminal that a client or a model named.
pub(crate) fn lent_terminal(named: Option<LentTerminalRef>) -> Option<LentTerminal> {
    let named = named?;
    Some(LentTerminal(TerminalRef {
        core_id: CoreId::try_from(named.core_id).ok()?,
        terminal_id: TerminalId::try_from(named.terminal_id).ok()?,
    }))
}

fn wanted(named: Option<LentTerminalRef>) -> Result<LentTerminal, Trailer> {
    lent_terminal(named).ok_or_else(|| invalid_request("Choose a terminal."))
}

/// Why the state machine refuses a loan for what the Host daemon saw.
const fn refused(reason: CannotLendReason) -> CannotLend {
    match reason {
        CannotLendReason::RemoteMachine | CannotLendReason::NoBotHere => {
            CannotLend::NotOnThisComputer
        }
        CannotLendReason::AlreadyLent => CannotLend::AlreadyLent,
        CannotLendReason::StartedByBot => CannotLend::StartedByBot,
        CannotLendReason::NoAgent => CannotLend::NoAgent,
        CannotLendReason::NoConversation
        | CannotLendReason::ConversationUnknown
        | CannotLendReason::AgentTooNew
        | CannotLendReason::Unspecified => CannotLend::ConversationUnresolved,
    }
}

fn unreachable_terminal(error: &TerminalCallError) -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        codes::CORE_UNAVAILABLE,
        format!("Sigo cannot look at this terminal now, so nothing was lent. {error}"),
    )
}

impl BotsServiceState {
    fn agent_terminals(&self) -> Result<Arc<dyn AttemptTerminalsPort>, Trailer> {
        self.evidence_capture()?.terminals.clone().ok_or_else(|| {
            unreachable_terminal(&TerminalCallError::Unavailable("not connected".to_owned()))
        })
    }

    pub(crate) async fn check_lendable(
        &self,
        request: CheckLendableRequest,
    ) -> Result<CheckLendableResponse, Trailer> {
        let terminal = wanted(request.terminal)?;
        let (work, asked) = (self.local_tasks()?.clone(), terminal.clone());
        let (loan, last) = tokio::task::spawn_blocking(move || {
            work.attempts.snapshot(|conn| {
                Ok((
                    Attempts::loan_of(conn, &asked)?,
                    Attempts::last_lent_to(conn)?,
                ))
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(trailer)?;
        let seen = self
            .agent_terminals()?
            .examine(lent_ref(&terminal))
            .await
            .map_err(|error| unreachable_terminal(&error))?;
        let mut bots = self.core.bot_store.list_bots().map_err(internal_err)?;
        bots.sort_by_key(|bot| last.as_ref() != Some(&bot.id));
        let reason = match (&loan, seen.reason) {
            (Some(_), _) => Some(CannotLendReason::AlreadyLent.into()),
            (None, Some(reason)) => Some(reason),
            (None, None) if bots.is_empty() => Some(CannotLendReason::NoBotHere.into()),
            (None, None) => None,
        };
        let loan = loan.map(|loan| TerminalLoan {
            terminal: Some(lent_ref(&loan.terminal)),
            bot_name: bots
                .iter()
                .find(|bot| bot.id == loan.bot.as_str())
                .map_or_else(String::new, |bot| bot.name.clone()),
            bot_id: loan.bot.to_string(),
            task_id: loan.task.to_string(),
            since: loan.lent_at_ms,
            lent_on: loan.lent_on,
        });
        Ok(CheckLendableResponse {
            reason,
            agent_name: seen.agent_name,
            machine_name: seen.machine_name,
            permission_mode: seen.permission_mode,
            bots: bots
                .into_iter()
                .map(|bot| LendingBot {
                    model_ready: BotId::try_from(bot.id.clone())
                        .is_ok_and(|id| self.turns.can_judge(&id)),
                    bot_id: bot.id,
                    name: bot.name,
                    avatar: bot.avatar,
                })
                .collect(),
            loan,
        })
    }

    pub(crate) async fn lend(&self, request: LendTerminalRequest) -> Result<LocalTask, Trailer> {
        let terminal = wanted(request.terminal.clone())?;
        let bot = BotId::try_from(request.bot_id.clone()).map_err(|_| bot_not_found())?;
        let event = operation_event(&request.operation_id)?;
        let work = self.local_tasks()?.clone();
        // A repeated click finds the loan it made, whatever the terminal does now.
        let (known, id) = (work.clone(), event.clone());
        let done = tokio::task::spawn_blocking(move || {
            known.attempts.snapshot(|conn| {
                Attempts::task_of_operation(conn, id.as_str())?
                    .map(|task| known.show(conn, &task))
                    .transpose()
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(trailer)?;
        if let Some(task) = done {
            return Ok(task);
        }
        let seen = self
            .agent_terminals()?
            .examine(lent_ref(&terminal))
            .await
            .map_err(|error| unreachable_terminal(&error))?;
        if self
            .core
            .bot_store
            .get_bot(bot.as_str())
            .map_err(internal_err)?
            .is_none()
        {
            return Err(bot_not_found());
        }
        let task = request.task_id.map(task_id).transpose()?;
        let lend = Lend {
            lendable: seen
                .reason
                .map_or(Ok(()), |reason| Err(refused(reason_of(reason)))),
            terminal,
            bot,
            task,
            seen,
            proposal: request.proposal_id,
            lent_on: request
                .device_label
                .trim()
                .chars()
                .take(MAX_DEVICE_LABEL_CHARS)
                .collect(),
            event,
        };
        tokio::task::spawn_blocking(move || work.lend(lend))
            .await
            .map_err(internal_err)?
            .map_err(trailer)
    }

    /// Ends the loan. When this returns, nothing is being typed there any more.
    pub(crate) async fn take_back(
        &self,
        request: TakeBackTerminalRequest,
    ) -> Result<TakeBackTerminalResponse, Trailer> {
        let terminal = wanted(request.terminal)?;
        let event = operation_event(&request.operation_id)?;
        let work = self.local_tasks()?.clone();
        let attempts = work.attempts.clone();
        let taken = tokio::task::spawn_blocking(move || {
            attempts.transaction(move |attempts, tx, now_ms| {
                if let Some(task) = Attempts::task_of_operation(tx, event.as_str())? {
                    return work.show(tx, &task).map(|shown| Some((task, shown)));
                }
                let Some(loan) = Attempts::loan_of(tx, &terminal)? else {
                    return Ok(None);
                };
                let back = AttemptInput::Owner(OwnerCommand::TakeBack { terminal });
                attempts.apply_in(tx, &loan.task, event, back, now_ms)?;
                work.show(tx, &loan.task)
                    .map(|shown| Some((loan.task, shown)))
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(trailer)?;
        let Some((task, shown)) = taken else {
            return Ok(TakeBackTerminalResponse { task: None });
        };
        self.local_tasks()?.attempts.at_rest(&task).await;
        Ok(TakeBackTerminalResponse { task: Some(shown) })
    }

    /// The Lent terminals for the Host daemon, which shows them in `Agents`.
    pub fn terminal_loans(&self) -> Result<Vec<RuntimeTerminalLoan>, DomainError> {
        let Ok(work) = self.local_tasks() else {
            return Ok(Vec::new());
        };
        let held = work
            .attempts
            .snapshot(|conn| work.attempts.held_loans(conn))?;
        let mut loans = Vec::with_capacity(held.len());
        for HeldLoan {
            loan,
            bot_answers,
            asks_person,
        } in held
        {
            let bot = self
                .core
                .bot_store
                .get_bot(loan.bot.as_str())
                .map_err(AttemptsError::from)?;
            let Some(bot) = bot else { continue };
            let avatar = bot.avatar.unwrap_or_default();
            loans.push(RuntimeTerminalLoan {
                core_id: loan.terminal.0.core_id.to_string(),
                terminal_id: loan.terminal.0.terminal_id.to_string(),
                bot_id: bot.id,
                bot_name: bot.name,
                avatar_seed: avatar.seed,
                avatar_tone: avatar.tone,
                task_id: loan.task.to_string(),
                since: loan.lent_at_ms,
                bot_answers,
                asks_person,
            });
        }
        Ok(loans)
    }
}

fn reason_of(reason: i32) -> CannotLendReason {
    CannotLendReason::try_from(reason).unwrap_or(CannotLendReason::Unspecified)
}

/// One click on `Lend`, with what the Host daemon saw just before.
struct Lend {
    terminal: LentTerminal,
    bot: BotId,
    task: Option<TaskId>,
    seen: ExamineTerminalResponse,
    lendable: Result<(), CannotLend>,
    proposal: Option<String>,
    lent_on: String,
    event: crate::attempt_machine::EventId,
}

impl LocalTaskWork {
    fn lend(&self, lend: Lend) -> Result<LocalTask, AttemptsError> {
        let work = self.clone();
        self.attempts.transaction(move |attempts, tx, now_ms| {
            // Before anything is written: a refusal must not leave a Task behind.
            lend.lendable.map_err(AttemptRefused::from)?;
            let (task, needs_draft) = match lend.task {
                Some(task) => {
                    if Attempts::bot_of(tx, &task)? != lend.bot {
                        return Err(AttemptsError::NotFound);
                    }
                    let before = Attempts::loan_for(tx, &task)?;
                    (task, before.is_some_and(|loan| !loan.drafted))
                }
                None => (
                    work.create_for_loan(tx, &lend.bot, &lend.seen.title, now_ms)?,
                    true,
                ),
            };
            Attempts::begin_loan(
                tx,
                &NewLoan {
                    task: task.clone(),
                    terminal: lend.terminal.clone(),
                    title: lend.seen.title,
                    directory: lend.seen.directory.into(),
                    lent_on: lend.lent_on,
                    drafted: !needs_draft,
                },
                now_ms,
            )?;
            let command = AttemptInput::Owner(OwnerCommand::Lend {
                attempt: AttemptId::new(Uuid::new_v4().to_string()),
                terminal: lend.terminal,
                lendable: lend.lendable,
                needs_draft,
            });
            attempts.apply_in(tx, &task, lend.event, command, now_ms)?;
            if let Some(proposal) = lend.proposal {
                tx.execute(
                    "UPDATE bot_lend_proposals SET state = 'lent', task_id = ?3
                     WHERE id = ?1 AND bot_id = ?2 AND state = 'open'",
                    params![proposal, lend.bot.as_str(), task.as_str()],
                )?;
            }
            work.show(tx, &task)
        })
    }

    /// A Task whose words are still to be written.
    fn create_for_loan(
        &self,
        conn: &Connection,
        bot: &BotId,
        terminal: &str,
        now_ms: i64,
    ) -> Result<TaskId, AttemptsError> {
        let id = TaskId::try_from(Uuid::new_v4().to_string())
            .map_err(|error| AttemptsError::Task(error.into()))?;
        let named: String = match terminal.trim() {
            "" => "Look after a terminal".to_owned(),
            title => format!("Look after {title}"),
        };
        let line: String = named
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(MAX_TITLE_CHARS)
            .collect();
        let unusable = |error: sigo_tasks::TaskTextError| {
            AttemptsError::Task(DomainError::new(
                ErrorKind::InvalidArgument,
                codes::INVALID_REQUEST,
                error.to_string(),
            ))
        };
        let new = NewLocalTask {
            id: id.clone(),
            title: TaskTitle::try_from(line.as_str()).map_err(unusable)?,
            description: TaskDescription::try_from(PLAIN_DRAFT).map_err(unusable)?,
            created_by: TaskAuthor::Bot(bot.clone()),
        };
        self.tasks.create(conn, &new, now_ms).map_err(of_task)?;
        Attempts::take_on_in(conn, bot, &id, now_ms)?;
        Ok(id)
    }

    /// Stores what the Bot wrote as the Task of a loan. `None` takes the plain words that the Task
    /// began with. Says whether the draft was still wanted: the owner may have been faster.
    pub(crate) fn write_draft(
        &self,
        task: &TaskId,
        words: Option<(TaskTitle, TaskDescription)>,
    ) -> Result<bool, AttemptsError> {
        let (tasks, task) = (self.tasks, task.clone());
        self.attempts.transaction(move |attempts, tx, now_ms| {
            let wanted = Attempts::loan_for(tx, &task)?
                .is_some_and(|loan| !loan.drafted && loan.ended_at_ms.is_none());
            if !wanted {
                return Ok(false);
            }
            if let Some((title, description)) = words {
                let version = attempts.requirements_in(tx, &task)?.version;
                tasks
                    .edit(tx, &task, version, &title, &description, now_ms)
                    .map_err(of_task)?;
            }
            Attempts::words_changed(tx, &task, now_ms)?;
            Ok(true)
        })
    }

    pub(crate) fn dismiss_proposal(
        &self,
        request: &DismissLendProposalRequest,
    ) -> Result<(), Trailer> {
        let (bot, id) = (request.bot_id.clone(), request.proposal_id.clone());
        self.attempts
            .transaction(move |_, tx, _| {
                tx.execute(
                    "UPDATE bot_lend_proposals SET state = 'dismissed'
                     WHERE id = ?1 AND bot_id = ?2 AND state = 'open'",
                    params![id, bot],
                )?;
                Ok(())
            })
            .map_err(trailer)
    }

    /// Shows `offer` to the owner instead of an earlier one that is still open.
    pub(crate) fn propose(
        &self,
        bot: &BotId,
        call: &str,
        offer: &Offer,
    ) -> Result<(), AttemptsError> {
        let (bot, id) = (bot.clone(), format!("proposal:{call}"));
        let offer = serde_json::to_string(offer)
            .map_err(|error| AttemptsError::Store(std::io::Error::other(error).into()))?;
        self.attempts.transaction(move |_, tx, now_ms| {
            tx.execute(
                "UPDATE bot_lend_proposals SET state = 'replaced'
                 WHERE bot_id = ?1 AND state = 'open' AND id != ?2",
                params![bot.as_str(), id],
            )?;
            tx.execute(
                "INSERT INTO bot_lend_proposals (id, bot_id, offer, state, created_at)
                 VALUES (?1, ?2, ?3, 'open', ?4) ON CONFLICT (id) DO NOTHING",
                params![id, bot.as_str(), offer, now_ms],
            )?;
            Ok(())
        })
    }

    /// The proposals that the conversation of `bot` shows, oldest first.
    pub(crate) fn proposals_in(
        conn: &Connection,
        bot: &BotId,
    ) -> Result<Vec<LendProposal>, AttemptsError> {
        let rows: Vec<(String, String, String, Option<String>, i64)> = conn
            .prepare_cached(
                "SELECT id, offer, state, task_id, created_at FROM bot_lend_proposals
                 WHERE bot_id = ?1 AND state IN ('open', 'lent')
                 ORDER BY created_at DESC LIMIT ?2",
            )?
            .query_map(params![bot.as_str(), SHOWN_PROPOSALS], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })?
            .collect::<Result<_, _>>()?;
        rows.into_iter()
            .rev()
            .map(|(id, offer, state, task, created_at)| {
                let offer: Offer = serde_json::from_str(&offer)
                    .map_err(|error| AttemptsError::Store(std::io::Error::other(error).into()))?;
                Ok(LendProposal {
                    id,
                    bot_id: bot.to_string(),
                    state: if state == "lent" {
                        LendProposalState::Lent
                    } else {
                        LendProposalState::Open
                    }
                    .into(),
                    candidates: offer
                        .candidates
                        .into_iter()
                        .map(|it| LendCandidate {
                            terminal: Some(lent_ref(&LentTerminal(it.terminal))),
                            title: it.title,
                            agent_name: it.agent,
                            directory: it.directory,
                            permission_mode: AgentPermissionMode::from(it.mode).into(),
                        })
                        .collect(),
                    remote: offer
                        .remote
                        .into_iter()
                        .map(|(title, machine_name)| RemoteCandidate {
                            title,
                            machine_name,
                        })
                        .collect(),
                    task_id: task.unwrap_or_default(),
                    created_at,
                })
            })
            .collect()
    }

    /// The terminals that `bot` can offer, each with why it cannot when it cannot.
    pub(crate) fn offerable(
        &self,
        agents: Vec<AgentTerminal>,
    ) -> Result<Vec<Found>, AttemptsError> {
        let held: Vec<LentTerminal> = self.attempts.snapshot(|conn| {
            let held = self.attempts.held_loans(conn)?;
            Ok(held.into_iter().map(|it| it.loan.terminal).collect())
        })?;
        Ok(agents
            .into_iter()
            .filter_map(|agent| {
                let terminal = lent_terminal(agent.terminal)?;
                let facts = agent.facts?;
                let reason = if held.contains(&terminal) {
                    Some(CannotLendReason::AlreadyLent)
                } else {
                    facts.reason.map(reason_of)
                };
                Some(Found {
                    terminal,
                    facts,
                    reason,
                })
            })
            .collect())
    }
}

/// A terminal with an agent, as a Bot looks for one to offer.
pub(crate) struct Found {
    pub terminal: LentTerminal,
    pub facts: ExamineTerminalResponse,
    pub reason: Option<CannotLendReason>,
}

impl Found {
    pub(crate) fn why_not(&self) -> Option<CannotLend> {
        self.reason.map(refused)
    }

    pub(crate) fn is_remote(&self) -> bool {
        self.reason == Some(CannotLendReason::RemoteMachine)
    }

    pub(crate) fn offered(&self) -> Offered {
        Offered {
            terminal: self.terminal.0.clone(),
            title: self.facts.title.clone(),
            agent: self.facts.agent_name.clone(),
            directory: self.facts.directory.clone(),
            mode: self.facts.permission_mode().into(),
        }
    }
}

/// What a client shows of the last loan of a Task.
pub(crate) fn show_loan(
    loan: Loan,
    current: RequirementsVersion,
    outcome: TaskOutcome,
) -> LentWork {
    LentWork {
        giving: match loan.giving(current) {
            Giving::Drafting => RequirementsGiving::Drafting,
            Giving::WaitsForAgent => RequirementsGiving::WaitsForAgent,
            Giving::WaitsForField => RequirementsGiving::WaitsForField,
            Giving::Given => RequirementsGiving::Given,
        }
        .into(),
        terminal: Some(lent_ref(&loan.terminal)),
        in_use: loan.ended_at_ms.is_none() && outcome == TaskOutcome::Open,
        terminal_title: loan.title,
        lent_at: loan.lent_at_ms,
        lent_on: loan.lent_on,
        given_at: loan.given.map(|(_, at)| at),
    }
}
