//! Lending the terminal of a running agent to a Bot (ADR-0104).
//!
//! Only a person lends. A Bot can offer terminals to choose from.

use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use sigo_tasks::{MAX_TITLE_CHARS, NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::{AttachmentId, BotId, TaskId, TerminalRef, TurnId};
use uuid::Uuid;

use crate::attempt_machine::{
    AttemptInput, AttemptRefused, CannotLend, EventId, LentTerminal, OwnerCommand,
};
use crate::attempts::{Attempts, AttemptsError, HeldLoan, NewLoan, new_attempt_id};
use crate::bots_service::BotsServiceState;
use crate::foreman::{AgentTerminal, LendObstacle, TerminalFacts};
use crate::local_tasks::{LocalTaskWork, of_task};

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
    pub mode: PermissionMode,
}

/// What a Bot writes as the Task of a loan, in `turn`.
pub(crate) struct Draft {
    pub title: TaskTitle,
    pub description: TaskDescription,
    pub turn: TurnId,
    pub attachments: Vec<AttachmentId>,
}

pub use sigo_attempts::agent_status::PermissionMode;

/// A Lent terminal, as `Agents` shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShownLoan {
    pub terminal: TerminalRef,
    pub bot_id: BotId,
    pub bot_name: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub task_id: TaskId,
    /// Unix milliseconds.
    pub since: i64,
    pub bot_answers: bool,
    pub asks_person: bool,
}

impl BotsServiceState {
    /// The Lent terminals for the Host daemon, which shows them in `Agents`.
    pub async fn terminal_loans(&self) -> Result<Vec<ShownLoan>, DomainError> {
        let Ok(work) = self.local_tasks() else {
            return Ok(Vec::new());
        };
        let held = work.attempts.snapshot(Attempts::held_loans).await?;
        let mut loans = Vec::with_capacity(held.len());
        for HeldLoan {
            assignee,
            loan,
            bot_answers,
            asks_person,
        } in held
        {
            let sigo_tasks::LocalAssignee::Bot(id) = assignee else {
                continue;
            };
            let bot = self.core.bot_store.get_bot(&id).await;
            let Some(bot) = bot.map_err(AttemptsError::from)? else {
                continue;
            };
            loans.push(ShownLoan {
                terminal: loan.terminal.0,
                bot_id: bot.id,
                bot_name: bot.name,
                avatar_seed: bot.avatar.seed,
                avatar_tone: bot.avatar.tone,
                task_id: loan.task,
                since: loan.lent_at_ms,
                bot_answers,
                asks_person,
            });
        }
        Ok(loans)
    }
}

/// One click on `Lend`, with what the Host daemon saw just before.
pub(crate) struct Lend {
    pub terminal: LentTerminal,
    pub bot: BotId,
    pub task: Option<TaskId>,
    pub seen: TerminalFacts,
    pub proposal: Option<String>,
    pub lent_on: String,
    pub event: EventId,
}

impl LocalTaskWork {
    /// Makes the loan, and returns what `show` reads of its Task.
    pub(crate) async fn lend<T: Send + 'static>(
        &self,
        lend: Lend,
        show: impl FnOnce(&Self, &Connection, &TaskId) -> Result<T, AttemptsError> + Send + 'static,
    ) -> Result<T, AttemptsError> {
        let work = self.clone();
        let make = move |attempts: &Attempts, tx: &Transaction<'_>, now_ms: i64| {
            // Before anything is written: a refusal must not leave a Task behind.
            let lendable = lend
                .seen
                .obstacle
                .map_or(Ok(()), |obstacle| Err(obstacle.refusal()));
            lendable.map_err(AttemptRefused::from)?;
            if let Some(task) = Attempts::task_of_operation(tx, lend.event.as_str())? {
                return show(&work, tx, &task);
            }
            if let Some(held) = attempts.terminal_at(tx, &lend.terminal)? {
                if matches!(held.assignee, sigo_tasks::LocalAssignee::Bot(_)) {
                    return Err(AttemptRefused::from(CannotLend::AlreadyLent).into());
                }
                let existing = held.loan;
                let (state, _) = attempts.read_in(tx, &existing.task)?;
                let attempt = state
                    .unfinished_attempt()
                    .filter(|it| {
                        it.terminal() == Some(&crate::AttemptTerminal::Lent(lend.terminal.clone()))
                    })
                    .ok_or(AttemptsError::TerminalBusy)?;
                if lend.task.as_ref().is_some_and(|id| *id != existing.task)
                    || existing.conversation != lend.seen.conversation
                    || existing.conversation.is_none()
                {
                    return Err(AttemptsError::TerminalBusy);
                }
                let command = OwnerCommand::Assign {
                    assignee: sigo_tasks::LocalAssignee::Bot(lend.bot.clone()),
                };
                attempts.apply_in(
                    tx,
                    &existing.task,
                    lend.event,
                    AttemptInput::Owner(command),
                    now_ms,
                )?;
                if !existing.drafted {
                    Attempts::resume_draft(tx, &existing.task, &attempt.id, now_ms)?;
                }
                return show(&work, tx, &existing.task);
            }
            let (task, needs_draft) = match lend.task {
                Some(task) => {
                    if LocalTaskWork::bot_of(tx, &task)? != lend.bot {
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
            let command = AttemptInput::Owner(OwnerCommand::Lend {
                attempt: new_attempt_id(),
                terminal: lend.terminal.clone(),
                lendable,
                needs_draft,
            });
            attempts.apply_in(tx, &task, lend.event, command, now_ms)?;
            Attempts::begin_loan(
                tx,
                &NewLoan {
                    task: task.clone(),
                    terminal: lend.terminal.clone(),
                    title: lend.seen.title,
                    directory: lend.seen.directory.into(),
                    lent_on: lend.lent_on,
                    drafted: !needs_draft,
                    conversation: lend.seen.conversation,
                },
                now_ms,
            )?;
            if let Some(proposal) = lend.proposal {
                tx.execute(
                    "UPDATE bot_lend_proposals SET state = 'lent', task_id = ?3
                     WHERE id = ?1 AND bot_id = ?2 AND state = 'open'",
                    params![proposal, lend.bot.as_str(), task.as_str()],
                )?;
            }
            show(&work, tx, &task)
        };
        self.attempts.transaction(make).await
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
        LocalTaskWork::take_on_in(conn, bot, &id, now_ms)?;
        Ok(id)
    }

    /// Stores what the Bot wrote as the Task of a loan. `None` takes the plain words that the Task
    /// began with. Says whether the draft was still wanted: the owner may have been faster.
    pub(crate) async fn write_draft(
        &self,
        task: &TaskId,
        words: Option<Draft>,
    ) -> Result<bool, AttemptsError> {
        let (tasks, task) = (self.tasks, task.clone());
        let write = move |attempts: &Attempts, tx: &Transaction<'_>, now_ms: i64| {
            let wanted = matches!(
                attempts.supervisor(tx, &task)?,
                sigo_tasks::LocalAssignee::Bot(_)
            ) && Attempts::loan_for(tx, &task)?
                .is_some_and(|loan| !loan.drafted && loan.ended_at_ms.is_none());
            if !wanted {
                return Ok(false);
            }
            if let Some(Draft {
                title,
                description,
                turn,
                attachments,
            }) = words
            {
                let version = attempts.requirements_in(tx, &task)?.version;
                tasks
                    .edit(tx, &task, version, &title, &description, now_ms)
                    .map_err(of_task)?;
                crate::foreman::name_attachments_in(tx, &task, &turn, &attachments)?;
            }
            attempts.words_changed(tx, &task, now_ms)?;
            Ok(true)
        };
        self.attempts.transaction(write).await
    }

    /// Shows `offer` to the owner instead of an earlier one that is still open.
    pub(crate) async fn propose(
        &self,
        bot: &BotId,
        call: &str,
        offer: &Offer,
    ) -> Result<(), AttemptsError> {
        let (bot, id) = (bot.clone(), format!("proposal:{call}"));
        let offer = serde_json::to_string(offer)
            .map_err(|error| AttemptsError::Store(std::io::Error::other(error).into()))?;
        let store = move |_: &Attempts, tx: &Transaction<'_>, now_ms: i64| {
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
        };
        self.attempts.transaction(store).await
    }

    /// The terminals that a Bot can offer, each with why it cannot when it cannot.
    pub(crate) async fn offerable(
        &self,
        agents: Vec<AgentTerminal>,
    ) -> Result<Vec<Found>, AttemptsError> {
        let held: Vec<LentTerminal> = self
            .attempts
            .snapshot(|attempts, conn| {
                let held = attempts.held_loans(conn)?;
                Ok(held
                    .into_iter()
                    .filter(|it| matches!(it.assignee, sigo_tasks::LocalAssignee::Bot(_)))
                    .map(|it| it.loan.terminal)
                    .collect())
            })
            .await?;
        Ok(agents
            .into_iter()
            .map(|agent| {
                let terminal = LentTerminal(agent.terminal);
                Found {
                    reason: if held.contains(&terminal) {
                        Some(LendObstacle::AlreadyLent)
                    } else {
                        agent.facts.obstacle
                    },
                    terminal,
                    facts: agent.facts,
                }
            })
            .collect())
    }
}

/// A terminal with an agent, as a Bot looks for one to offer.
pub(crate) struct Found {
    pub terminal: LentTerminal,
    pub facts: TerminalFacts,
    pub reason: Option<LendObstacle>,
}

impl Found {
    pub(crate) fn why_not(&self) -> Option<CannotLend> {
        self.reason.map(LendObstacle::refusal)
    }

    pub(crate) fn is_remote(&self) -> bool {
        self.reason == Some(LendObstacle::RemoteMachine)
    }

    pub(crate) fn offered(&self) -> Offered {
        Offered {
            terminal: self.terminal.0.clone(),
            title: self.facts.title.clone(),
            agent: self.facts.agent_name.clone(),
            directory: self.facts.directory.clone(),
            mode: self.facts.permission_mode,
        }
    }
}
