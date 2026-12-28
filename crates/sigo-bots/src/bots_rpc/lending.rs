//! Lending the terminal of a running agent to a Bot, and taking it back (ADR-0104).
//!
//! Only a person reaches the calls that change something.

use std::sync::Arc;

use rusqlite::{Connection, params};
use sigo_protocol::bots::v1::{
    AgentPermissionMode, CannotLendReason, CheckLendableRequest, CheckLendableResponse,
    DismissLendProposalRequest, LendCandidate, LendProposal, LendProposalState,
    LendTerminalRequest, LendingBot, LentTerminalRef, LentWork, LocalTask, RemoteCandidate,
    RequirementsGiving, TakeBackTerminalRequest, TakeBackTerminalResponse, TerminalLoan,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_tasks::RequirementsVersion;
use sigo_types::error::codes;
use sigo_types::id::{BotId, CoreId, TerminalId, TerminalRef};

use super::local_tasks::{operation_event, task_id};
use super::service;
use super::{invalid_request, trailer};
use crate::attempt_machine::{AttemptInput, LentTerminal, OwnerCommand, TaskOutcome};
use crate::attempts::{Attempts, AttemptsError, Giving, Loan};
use crate::bots_service::BotsServiceState;
use crate::error::BotError;
use crate::foreman::{AttemptTerminalsPort, LendObstacle, TerminalCallError};
use crate::lending::{Lend, Offer, PermissionMode};
use crate::local_tasks::LocalTaskWork;

const MAX_DEVICE_LABEL_CHARS: usize = 200;
/// Proposals that a conversation still shows.
const SHOWN_PROPOSALS: u32 = 50;

const fn shown_mode(mode: PermissionMode) -> AgentPermissionMode {
    match mode {
        PermissionMode::Asks => AgentPermissionMode::Asks,
        PermissionMode::MayActWithoutAsking => AgentPermissionMode::MayActWithoutAsking,
        PermissionMode::DoesNotAsk => AgentPermissionMode::DoesNotAsk,
        PermissionMode::Unknown => AgentPermissionMode::Unknown,
    }
}

const fn shown_reason(reason: LendObstacle) -> CannotLendReason {
    match reason {
        LendObstacle::RemoteMachine => CannotLendReason::RemoteMachine,
        LendObstacle::NoBotHere => CannotLendReason::NoBotHere,
        LendObstacle::AlreadyLent => CannotLendReason::AlreadyLent,
        LendObstacle::StartedByBot => CannotLendReason::StartedByBot,
        LendObstacle::NoAgent => CannotLendReason::NoAgent,
        LendObstacle::NoConversation => CannotLendReason::NoConversation,
        LendObstacle::ConversationUnknown => CannotLendReason::ConversationUnknown,
        LendObstacle::AgentTooNew => CannotLendReason::AgentTooNew,
    }
}

fn lent_ref(terminal: &TerminalRef) -> LentTerminalRef {
    LentTerminalRef {
        core_id: terminal.core_id.to_string(),
        terminal_id: terminal.terminal_id.to_string(),
    }
}

/// The terminal that a client named.
fn wanted(named: Option<LentTerminalRef>) -> Result<LentTerminal, Trailer> {
    let read = || {
        let named = named?;
        Some(LentTerminal(TerminalRef {
            core_id: CoreId::try_from(named.core_id).ok()?,
            terminal_id: TerminalId::try_from(named.terminal_id).ok()?,
        }))
    };
    read().ok_or_else(|| invalid_request("Choose a terminal."))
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
        let asked = terminal.clone();
        let read = self
            .local_tasks()?
            .attempts
            .snapshot(move |attempts, conn| {
                Ok((
                    attempts
                        .terminal_at(conn, &asked)?
                        .and_then(|held| match held.assignee {
                            sigo_tasks::LocalAssignee::Bot(bot) => Some((held.loan, bot)),
                            sigo_tasks::LocalAssignee::Person => None,
                        }),
                    LocalTaskWork::last_lent_to(conn)?,
                ))
            });
        let (loan, last) = read.await.map_err(trailer)?;
        let seen = self
            .agent_terminals()?
            .examine(terminal.0.clone())
            .await
            .map_err(|error| unreachable_terminal(&error))?;
        let bots = self.summaries().await.map_err(BotError::from);
        let mut bots = bots.map_err(service::trailer)?;
        bots.sort_by_key(|bot| last.as_ref() != Some(&bot.id));
        let reason = match (&loan, seen.obstacle) {
            (Some(_), _) => Some(LendObstacle::AlreadyLent),
            (None, Some(reason)) => Some(reason),
            (None, None) if bots.is_empty() => Some(LendObstacle::NoBotHere),
            (None, None) => None,
        };
        let loan = loan.map(|(loan, id)| TerminalLoan {
            terminal: Some(lent_ref(&loan.terminal.0)),
            assignee: Some(sigo_protocol::terminals::v1::LocalTaskAssignee::bot(
                id.to_string(),
                bots.iter()
                    .find(|bot| bot.id == id)
                    .map_or_else(String::new, |bot| bot.name.clone()),
            )),
            task_id: loan.task.to_string(),
            since: loan.lent_at_ms,
            lent_on: loan.lent_on,
        });
        let mut lending = Vec::with_capacity(bots.len());
        for bot in bots {
            lending.push(LendingBot {
                model_ready: self.turns.can_judge(&bot.id).await,
                bot_id: bot.id.into_inner(),
                name: bot.name,
                avatar: Some(bot.avatar.into()),
            });
        }
        Ok(CheckLendableResponse {
            reason: reason.map(|reason| shown_reason(reason).into()),
            agent_name: seen.agent_name,
            machine_name: seen.machine_name,
            permission_mode: shown_mode(seen.permission_mode).into(),
            bots: lending,
            loan,
        })
    }

    pub(crate) async fn lend(&self, request: LendTerminalRequest) -> Result<LocalTask, Trailer> {
        let terminal = wanted(request.terminal.clone())?;
        let bot = BotId::try_from(request.bot_id.clone())
            .map_err(|_| service::trailer(BotError::NotFound))?;
        let event = operation_event(&request.operation_id)?;
        let work = self.local_tasks()?.clone();
        // A repeated click finds the loan it made, whatever the terminal does now.
        let (known, id) = (work.clone(), event.clone());
        let done = work.attempts.snapshot(move |_, conn| {
            Attempts::task_of_operation(conn, id.as_str())?
                .map(|task| known.show(conn, &task))
                .transpose()
        });
        if let Some(task) = done.await.map_err(trailer)? {
            return Ok(task);
        }
        let seen = self
            .agent_terminals()?
            .examine(terminal.0.clone())
            .await
            .map_err(|error| unreachable_terminal(&error))?;
        let known = self.core.bot_store.get_bot(&bot).await;
        if known
            .map_err(|error| service::trailer(error.into()))?
            .is_none()
        {
            return Err(service::trailer(BotError::NotFound));
        }
        let task = request.task_id.map(task_id).transpose()?;
        let lend = Lend {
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
        work.lend(lend, LocalTaskWork::show).await.map_err(trailer)
    }

    /// Assigns the Task to its owner and waits for in-flight terminal input to finish.
    pub(crate) async fn take_back(
        &self,
        request: TakeBackTerminalRequest,
    ) -> Result<TakeBackTerminalResponse, Trailer> {
        let terminal = wanted(request.terminal)?;
        let event = operation_event(&request.operation_id)?;
        let work = self.local_tasks()?.clone();
        let attempts = work.attempts.clone();
        let taken = attempts.transaction(move |attempts, tx, now_ms| {
            if let Some(task) = Attempts::task_of_operation(tx, event.as_str())? {
                return work.show(tx, &task).map(|shown| Some((task, shown)));
            }
            let Some(held) = attempts.terminal_at(tx, &terminal)? else {
                return Ok(None);
            };
            if held.assignee == sigo_tasks::LocalAssignee::Person {
                return Ok(None);
            }
            let loan = held.loan;
            let back = AttemptInput::Owner(OwnerCommand::Assign {
                assignee: sigo_tasks::LocalAssignee::Person,
            });
            attempts.apply_in(tx, &loan.task, event, back, now_ms)?;
            work.show(tx, &loan.task)
                .map(|shown| Some((loan.task, shown)))
        });
        let Some((task, shown)) = taken.await.map_err(trailer)? else {
            return Ok(TakeBackTerminalResponse { task: None });
        };
        self.local_tasks()?.attempts.at_rest(&task).await;
        Ok(TakeBackTerminalResponse { task: Some(shown) })
    }
}

impl LocalTaskWork {
    pub(crate) async fn dismiss_proposal(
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
            .await
            .map_err(trailer)
    }
}

/// The proposals that the conversation of `bot` shows, oldest first.
pub(super) fn proposals_in(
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
                        terminal: Some(lent_ref(&it.terminal)),
                        title: it.title,
                        agent_name: it.agent,
                        directory: it.directory,
                        permission_mode: shown_mode(it.mode).into(),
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

/// What a client shows of the last loan of a Task.
pub(super) fn show_loan(
    loan: Loan,
    current: RequirementsVersion,
    outcome: TaskOutcome,
    assignee: &sigo_tasks::LocalAssignee,
) -> LentWork {
    LentWork {
        giving: match loan.giving(current) {
            Giving::Drafting => RequirementsGiving::Drafting,
            Giving::WaitsForAgent => RequirementsGiving::WaitsForAgent,
            Giving::WaitsForField => RequirementsGiving::WaitsForField,
            Giving::Given => RequirementsGiving::Given,
        }
        .into(),
        terminal: Some(lent_ref(&loan.terminal.0)),
        in_use: matches!(assignee, sigo_tasks::LocalAssignee::Bot(_))
            && loan.ended_at_ms.is_none()
            && outcome == TaskOutcome::Open,
        terminal_title: loan.title,
        lent_at: loan.lent_at_ms,
        lent_on: loan.lent_on,
        given_at: loan.given.map(|(_, at)| at),
    }
}
