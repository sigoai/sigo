//! The loans of terminals (ADR-0104): which terminal a person lent for which Task, and whether its
//! agent has the Task.
//!
//! That a terminal is lent is part of the Attempt state machine. The rows here add what only the
//! store knows, and one index over all Tasks that keeps a terminal with one Bot at a time.

use std::path::PathBuf;

use rusqlite::{Connection, ErrorCode, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_tasks::RequirementsVersion;
use sigo_types::id::{BotId, CliSessionId, TaskId};

use super::rows::{Rows, json, word};
use super::{Attempts, AttemptsError, PendingEffect};
use crate::attempt_machine::{
    AskedOf, Attempt, AttemptEffect, AttemptId, AttemptOrigin, AttemptRefused, AttemptTerminal,
    CannotLend, LentTerminal, RequestStatus, TaskWork,
};
use crate::evidence::Baseline;

/// Migration 10 of the `bots` namespace.
///
/// `terminal` holds JSON of the machine's type, and `offer` JSON of `lending::Offer`.
pub(crate) const LEND_TERMINALS: &str = "
CREATE TABLE bot_terminal_loans (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    terminal TEXT NOT NULL,
    title TEXT NOT NULL,
    directory TEXT NOT NULL,
    lent_on TEXT NOT NULL,
    lent_at INTEGER NOT NULL,
    drafted INTEGER NOT NULL CHECK (drafted IN (0, 1)),
    agent TEXT NOT NULL CHECK (agent IN ('busy', 'has_unsent_text', 'waits')),
    given_version INTEGER,
    given_at INTEGER,
    ended_at INTEGER,
    PRIMARY KEY (task_id, terminal)
);

CREATE UNIQUE INDEX bot_terminal_loans_held_idx
    ON bot_terminal_loans (terminal) WHERE ended_at IS NULL;

CREATE TABLE bot_lend_proposals (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    offer TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'lent', 'dismissed', 'replaced')),
    task_id TEXT,
    created_at INTEGER NOT NULL
);

CREATE INDEX bot_lend_proposals_bot_idx ON bot_lend_proposals (bot_id, created_at);
";

/// Whether the agent in a Lent terminal can be told something now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AgentIs {
    /// It works or asks, or nobody has looked yet.
    Busy,
    /// It waits for a message, and its message field holds text that Sigo must not replace.
    HasUnsentText,
    /// It waits for a message.
    Waits,
}

impl AgentIs {
    /// Whether Sigo may type now. A correction is worth it while the agent works.
    pub(crate) const fn lets_type(self, while_working: bool) -> bool {
        match self {
            Self::Waits => true,
            Self::Busy => while_working,
            Self::HasUnsentText => false,
        }
    }
}

/// Whether the agent has the Task as it reads now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Giving {
    /// Nobody has written the Task yet.
    Drafting,
    WaitsForAgent,
    WaitsForField,
    Given,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Loan {
    pub task: TaskId,
    pub bot: BotId,
    pub terminal: LentTerminal,
    /// The title of the terminal when it was lent.
    pub title: String,
    /// Where the agent worked then.
    pub directory: PathBuf,
    /// The device it was lent on. Empty when it did not say.
    pub lent_on: String,
    pub lent_at_ms: i64,
    pub drafted: bool,
    /// The conversation of the agent that was lent. A loan from before Sigo kept it has none, and
    /// nothing is typed for it.
    pub conversation: Option<CliSessionId>,
    pub agent: AgentIs,
    pub given: Option<(RequirementsVersion, i64)>,
    pub ended_at_ms: Option<i64>,
}

impl Loan {
    pub(crate) fn giving(&self, current: RequirementsVersion) -> Giving {
        if !self.drafted {
            return Giving::Drafting;
        }
        if self.given.is_some_and(|(version, _)| version == current) {
            return Giving::Given;
        }
        match self.agent {
            AgentIs::HasUnsentText => Giving::WaitsForField,
            AgentIs::Busy | AgentIs::Waits => Giving::WaitsForAgent,
        }
    }
}

pub(crate) struct NewLoan {
    pub task: TaskId,
    pub terminal: LentTerminal,
    pub title: String,
    pub directory: PathBuf,
    pub lent_on: String,
    pub drafted: bool,
    pub conversation: Option<CliSessionId>,
}

/// A loan as `Agents` shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HeldLoan {
    pub(crate) loan: Loan,
    /// An unfinished Attempt works there, so the Bot reads what the agent asks.
    pub(crate) bot_answers: bool,
    /// What the agent asks now waits for the person.
    pub(crate) asks_person: bool,
}

const LOANS: &str =
    "SELECT loan.task_id, work.assignee_bot, loan.terminal, loan.title, loan.directory,
        loan.lent_on, loan.lent_at, loan.drafted, loan.agent, loan.given_version, loan.given_at,
        loan.ended_at, loan.conversation_id
     FROM bot_terminal_loans loan JOIN task_tasks work ON work.id = loan.task_id";

struct LoanRow {
    task: String,
    bot: String,
    terminal: String,
    title: String,
    directory: String,
    lent_on: String,
    lent_at: i64,
    drafted: bool,
    agent: String,
    given_version: Option<u32>,
    given_at: Option<i64>,
    ended_at: Option<i64>,
    conversation: Option<String>,
}

impl LoanRow {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            task: row.get(0)?,
            bot: row.get(1)?,
            terminal: row.get(2)?,
            title: row.get(3)?,
            directory: row.get(4)?,
            lent_on: row.get(5)?,
            lent_at: row.get(6)?,
            drafted: row.get(7)?,
            agent: row.get(8)?,
            given_version: row.get(9)?,
            given_at: row.get(10)?,
            ended_at: row.get(11)?,
            conversation: row.get(12)?,
        })
    }

    fn parse(self) -> Result<Loan, AttemptsError> {
        let task =
            TaskId::try_from(self.task).map_err(|error| AttemptsError::Task(error.into()))?;
        let terminal: AttemptTerminal = serde_json::from_str(&self.terminal)
            .map_err(|error| AttemptsError::unreadable(&task, "terminal", error))?;
        let AttemptTerminal::Lent(terminal) = terminal else {
            return Err(AttemptsError::unreadable(
                &task,
                "terminal",
                "a loan of a Bot terminal",
            ));
        };
        Ok(Loan {
            bot: BotId::try_from(self.bot)
                .map_err(|error| AttemptsError::unreadable(&task, "assignee_bot", error))?,
            terminal,
            title: self.title,
            directory: self.directory.into(),
            lent_on: self.lent_on,
            lent_at_ms: self.lent_at,
            drafted: self.drafted,
            agent: serde_json::from_value(self.agent.into())
                .map_err(|error| AttemptsError::unreadable(&task, "agent", error))?,
            given: self
                .given_version
                .map(|version| (RequirementsVersion(version), self.given_at.unwrap_or(0))),
            ended_at_ms: self.ended_at,
            conversation: read_conversation(&task, self.conversation)?,
            task,
        })
    }
}

/// The stored conversation of a loan. Only a loan from before Sigo kept it has none.
pub(super) fn read_conversation(
    task: &TaskId,
    id: Option<String>,
) -> Result<Option<CliSessionId>, AttemptsError> {
    id.map(CliSessionId::try_from)
        .transpose()
        .map_err(|error| AttemptsError::unreadable(task, "conversation_id", error))
}

fn stored(terminal: &LentTerminal) -> Result<String, AttemptsError> {
    json(&AttemptTerminal::Lent(terminal.clone()))
}

impl Attempts {
    /// Stores the loan that the same transaction begins in the state machine. A terminal that is
    /// lent anywhere is refused.
    pub(crate) fn begin_loan(
        conn: &Connection,
        loan: &NewLoan,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        conn.execute(
            "INSERT INTO bot_terminal_loans (task_id, terminal, title, directory, lent_on, lent_at,
                drafted, conversation_id, agent)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'busy')
             ON CONFLICT (task_id, terminal) DO UPDATE SET title = excluded.title,
                directory = excluded.directory, lent_on = excluded.lent_on,
                lent_at = excluded.lent_at, drafted = excluded.drafted,
                conversation_id = excluded.conversation_id, agent = 'busy',
                given_version = NULL, given_at = NULL, ended_at = NULL
             WHERE ended_at IS NOT NULL",
            params![
                loan.task.as_str(),
                stored(&loan.terminal)?,
                loan.title,
                loan.directory.to_string_lossy(),
                loan.lent_on,
                now_ms,
                loan.drafted,
                loan.conversation.as_ref().map(CliSessionId::as_str)
            ],
        )
        .map_err(|error| -> AttemptsError {
            match &error {
                rusqlite::Error::SqliteFailure(failure, _)
                    if failure.code == ErrorCode::ConstraintViolation
                        && failure.extended_code.get()
                            == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE =>
                {
                    AttemptRefused::from(CannotLend::AlreadyLent).into()
                }
                _ => error.into(),
            }
        })?;
        Ok(())
    }

    /// The loan of `terminal` that has not ended.
    pub(crate) fn loan_of(
        conn: &Connection,
        terminal: &LentTerminal,
    ) -> Result<Option<Loan>, AttemptsError> {
        conn.query_row(
            &format!("{LOANS} WHERE loan.terminal = ?1 AND loan.ended_at IS NULL"),
            [stored(terminal)?],
            LoanRow::read,
        )
        .optional()?
        .map(LoanRow::parse)
        .transpose()
    }

    /// The last loan for `task`, also after it ended.
    pub(crate) fn loan_for(
        conn: &Connection,
        task: &TaskId,
    ) -> Result<Option<Loan>, AttemptsError> {
        conn.query_row(
            &format!("{LOANS} WHERE loan.task_id = ?1 ORDER BY loan.lent_at DESC LIMIT 1"),
            [task.as_str()],
            LoanRow::read,
        )
        .optional()?
        .map(LoanRow::parse)
        .transpose()
    }

    /// The conversation that was lent with `terminal` for `task`. Always `None` for a Bot terminal.
    pub(crate) fn lent_conversation(
        conn: &Connection,
        task: &TaskId,
        terminal: &AttemptTerminal,
    ) -> Result<Option<CliSessionId>, AttemptsError> {
        let id: Option<Option<String>> = conn
            .query_row(
                "SELECT conversation_id FROM bot_attempts WHERE task_id = ?1 AND terminal = ?2 AND conversation_id IS NOT NULL
                  UNION ALL SELECT conversation_id FROM bot_terminal_loans WHERE task_id = ?1 AND terminal = ?2
                  LIMIT 1",
                [task.as_str(), json(terminal)?.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        read_conversation(task, id.flatten())
    }

    /// Every loan that has not ended, oldest first.
    pub(crate) fn held_loans(&self, conn: &Connection) -> Result<Vec<HeldLoan>, AttemptsError> {
        let rows: Vec<LoanRow> = conn
            .prepare_cached(&format!(
                "{LOANS} WHERE loan.ended_at IS NULL AND work.assignee_bot IS NOT NULL ORDER BY loan.lent_at"
            ))?
            .query_map([], LoanRow::read)?
            .collect::<Result<_, _>>()?;
        rows.into_iter()
            .map(|row| {
                let loan = row.parse()?;
                let (work, _) = self.read_in(conn, &loan.task)?;
                let terminal = AttemptTerminal::Lent(loan.terminal.clone());
                let attempt = work
                    .unfinished_attempt()
                    .filter(|attempt| attempt.terminal == terminal);
                Ok(HeldLoan {
                    bot_answers: attempt.is_some(),
                    asks_person: attempt.is_some_and(|attempt| asks_person(&work, attempt)),
                    loan,
                })
            })
            .collect()
    }

    /// The Bot that a terminal was lent to last.
    pub(crate) fn last_lent_to(conn: &Connection) -> Result<Option<BotId>, AttemptsError> {
        Ok(conn
            .query_row(
                "SELECT work.assignee_bot FROM bot_terminal_loans loan JOIN task_tasks work ON work.id = loan.task_id
                 ORDER BY lent_at DESC LIMIT 1",
                [],
                |row| sigo_store::row_id(row, 0),
            )
            .optional()?)
    }

    /// The Task that a person's click `operation` was applied to already.
    pub(crate) fn task_of_operation(
        conn: &Connection,
        operation: &str,
    ) -> Result<Option<TaskId>, AttemptsError> {
        let task: Option<String> = conn
            .query_row(
                "SELECT task_id FROM bot_attempt_inputs WHERE id = ?1",
                [operation],
                |row| row.get(0),
            )
            .optional()?;
        task.map(TaskId::try_from)
            .transpose()
            .map_err(|error| AttemptsError::Task(error.into()))
    }

    /// The words of `task` changed: they count as its draft, and an agent that works on it in a Lent
    /// terminal gets them when it next waits for a message.
    pub(crate) fn words_changed(
        conn: &Connection,
        task: &TaskId,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        let terminal: Option<String> = conn
            .query_row(
                "UPDATE bot_terminal_loans SET drafted = 1
                 WHERE task_id = ?1 AND ended_at IS NULL RETURNING terminal",
                [task.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        let Some(terminal) = terminal else {
            return Ok(());
        };
        let attempt: Option<String> = conn
            .query_row(
                "SELECT id FROM bot_attempts
                 WHERE task_id = ?1 AND terminal = ?2 AND ended_at IS NULL",
                [task.as_str(), terminal.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        let Some(attempt) = attempt else {
            return Ok(());
        };
        let give = AttemptEffect::GiveRequirements {
            attempt: AttemptId::try_from(attempt)
                .map_err(|error| AttemptsError::unreadable(task, "attempt", error))?,
        };
        let rows = Rows { conn, task };
        if rows.effects()?.iter().all(|(_, pending)| *pending != give) {
            rows.add_effects(&[give], now_ms)?;
        }
        Ok(())
    }

    /// What was last seen of the agent of `attempt`, if it works in a Lent terminal.
    pub(crate) async fn lent_agent(
        &self,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<Option<AgentIs>, AttemptsError> {
        let (task, attempt) = (task.clone(), attempt.clone());
        self.snapshot(move |this, conn| {
            let (work, _) = this.read_in(conn, &task)?;
            let lent = work
                .attempt(&attempt)
                .is_some_and(|it| matches!(it.terminal, AttemptTerminal::Lent(_)));
            if !lent {
                return Ok(None);
            }
            Ok(Self::loan_for(conn, &task)?.map(|loan| loan.agent))
        })
        .await
    }

    /// Notes what the agent in the Lent terminal of `task` does. Pending words are tried again when
    /// that changed, so nothing has to ask in between.
    pub(crate) async fn note_agent(
        &self,
        task: &TaskId,
        agent: AgentIs,
    ) -> Result<(), AttemptsError> {
        let task = task.clone();
        let known = {
            let task = task.clone();
            self.snapshot(move |_, conn| Self::loan_for(conn, &task))
                .await?
        };
        if known.is_none_or(|loan| loan.ended_at_ms.is_some() || loan.agent == agent) {
            return Ok(());
        }
        self.transaction(move |_, tx, _| {
            tx.execute(
                "UPDATE bot_terminal_loans SET agent = ?2 WHERE task_id = ?1 AND ended_at IS NULL",
                params![task.as_str(), word(&agent)?],
            )?;
            Ok(())
        })
        .await
    }

    /// The agent of `attempt` has `version` of the Task, and its result is held against that one.
    /// Says whether the Task still reads so.
    pub(crate) async fn note_given(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        version: RequirementsVersion,
    ) -> Result<bool, AttemptsError> {
        let (id, task, attempt) = (effect.id, effect.task.clone(), attempt.clone());
        self.store(move |this, tx, now_ms| {
            tx.execute(
                "UPDATE bot_terminal_loans SET given_version = ?2, given_at = ?3
                 WHERE task_id = ?1 AND ended_at IS NULL",
                params![task.as_str(), version.0, now_ms],
            )?;
            tx.execute(
                "UPDATE bot_attempts SET requirements_version = ?2 WHERE id = ?1",
                params![attempt.as_str(), version.0],
            )?;
            // Else a client could read the message as given and as still waiting.
            tx.execute("DELETE FROM bot_message_waits WHERE effect_id = ?1", [id])?;
            Ok(this.tasks.requirements(tx, &task)?.version == version)
        })
        .await
    }

    /// Waits until nothing is being typed for `task` any more.
    pub(crate) async fn at_rest(&self, task: &TaskId) {
        let lane = self.lane(task);
        drop(lane.lock().await);
        drop(lane);
        self.forget_idle_lanes();
    }

    /// Where the agent of `attempt` works in a Lent terminal, and the Attempt that began the loan,
    /// whose baseline counts for all of them.
    pub(crate) fn lent_place(
        conn: &Connection,
        task: &TaskId,
        work: &TaskWork,
        attempt: &AttemptId,
    ) -> Result<Option<(PathBuf, AttemptId)>, AttemptsError> {
        let Some(first) = began_loan(work, attempt) else {
            return Ok(None);
        };
        let AttemptTerminal::Lent(terminal) = &first.terminal else {
            return Ok(None);
        };
        let loan = Self::loan_for(conn, task)?.filter(|loan| loan.terminal == *terminal);
        Ok(loan
            .filter(|loan| !loan.directory.as_os_str().is_empty())
            .map(|loan| (loan.directory, first.id.clone())))
    }

    /// What agents were asked to change before the loan that `attempt` works in began. This agent did
    /// not hear it, or only while it was lent before.
    pub(crate) fn feedback_before_loan(
        conn: &Connection,
        work: &TaskWork,
        attempt: &AttemptId,
    ) -> Result<Vec<String>, AttemptsError> {
        let Some(first) = began_loan(work, attempt) else {
            return Ok(Vec::new());
        };
        let earlier = work.attempts.iter().take_while(|it| it.id != first.id);
        Self::feedback_of(conn, earlier)
    }

    /// The directory whose state still has to be captured for the start of `attempt`.
    pub(crate) async fn missing_lent_baseline(
        &self,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<Option<(PathBuf, AttemptId)>, AttemptsError> {
        let (task, attempt) = (task.clone(), attempt.clone());
        self.snapshot(move |this, conn| {
            let (work, _) = this.read_in(conn, &task)?;
            let place = Self::lent_place(conn, &task, &work, &attempt)?;
            // Later Attempts of the loan go on from the first, whose moment has passed.
            Ok(match place {
                Some((directory, first))
                    if first == attempt && Self::baseline_in(conn, &first)?.is_none() =>
                {
                    Some((directory, first))
                }
                _ => None,
            })
        })
        .await
    }

    pub(crate) async fn store_lent_baseline(
        &self,
        attempt: &AttemptId,
        baseline: Baseline,
    ) -> Result<(), AttemptsError> {
        let attempt = attempt.clone();
        self.store(move |_, tx, _| Self::set_baseline(tx, &attempt, &baseline))
            .await
    }
}

fn asks_person(work: &TaskWork, attempt: &Attempt) -> bool {
    work.requests.iter().any(|request| {
        request.attempt == attempt.id
            && request.asked_of != AskedOf::Supervisor
            && request.status == RequestStatus::Open
    })
}

/// The Attempt that began the loan `attempt` works in.
fn began_loan<'a>(work: &'a TaskWork, attempt: &AttemptId) -> Option<&'a Attempt> {
    let place = work.attempts.iter().position(|it| it.id == *attempt)?;
    let terminal = &work.attempts.get(place)?.terminal;
    work.attempts
        .iter()
        .take(place + 1)
        .rev()
        .find(|it| it.origin == AttemptOrigin::Lent && it.terminal == *terminal)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sigo_tasks::{LocalTasks, NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
    use sigo_types::id::TerminalRef;
    use sigo_types::time::SystemClock;

    use super::*;
    use crate::BotsStore;
    use crate::attempt_machine::{AttemptInput, EventId, OwnerCommand};
    use crate::attempts::MessageWait;

    fn terminal(task: &TaskId) -> LentTerminal {
        LentTerminal(TerminalRef {
            core_id: "main".parse().unwrap(),
            terminal_id: task.as_str().parse().unwrap(),
        })
    }

    /// A store of its own with the Bot `bot_a`.
    async fn open() -> (PathBuf, BotsStore, Attempts, LocalTasks) {
        let dir = std::env::temp_dir().join(format!("sigo-loans-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let store = BotsStore::open_in_state_dir(&dir).await.unwrap();
        let tasks = LocalTasks::open(store.sqlite()).await.unwrap();
        let sqlite = store.sqlite().clone();
        sqlite
            .write(|conn| {
                conn.execute_batch(
                    "INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed,
                        avatar_tone, responsibility, runtime, agent_driver, status, created_at,
                        updated_at, last_activity_at, soul_updated_at,
                        soul_updated_by, memory_updated_at, memory_updated_by)
                     VALUES ('bot_a', 'env', 'Ada', 'custom', 1, 1, '', 'local', 'pi', 'active',
                        1, 1, 1, 1, 'user', 1, 'user')",
                )?;
                Ok(())
            })
            .unwrap();
        let attempts = Attempts::new(sqlite, Arc::new(tasks), Arc::new(SystemClock));
        (dir, store, attempts, tasks)
    }

    /// Lends a terminal for a new Task `id`.
    async fn lend(attempts: &Attempts, tasks: LocalTasks, id: &str) -> TaskId {
        let (bot, task): (BotId, TaskId) = ("bot_a".parse().unwrap(), id.parse().unwrap());
        let new = NewLocalTask {
            id: task.clone(),
            title: TaskTitle::try_from("Fix it").unwrap(),
            description: TaskDescription::default(),
            created_by: TaskAuthor::Bot(bot.clone()),
        };
        attempts
            .take_on(&bot, &task, move |conn, now| {
                Ok(tasks.create(conn, &new, now)?)
            })
            .await
            .unwrap();
        let command = OwnerCommand::Lend {
            attempt: AttemptId::try_from(format!("attempt-{id}")).unwrap(),
            terminal: terminal(&task),
            lendable: Ok(()),
            needs_draft: false,
        };
        let input = AttemptInput::Owner(command);
        let event = EventId::new("lend");
        attempts.apply(&task, event, input).await.unwrap();
        let loan = NewLoan {
            task: task.clone(),
            terminal: terminal(&task),
            title: "claude".to_owned(),
            directory: "/repo".into(),
            lent_on: String::new(),
            drafted: true,
            conversation: Some("conversation-1".parse().unwrap()),
        };
        attempts
            .transaction(move |_, tx, now| Attempts::begin_loan(tx, &loan, now))
            .await
            .unwrap();
        task
    }

    /// Without a conversation a loan is one from before Sigo kept it, which a damaged one is not.
    #[tokio::test]
    async fn a_damaged_conversation_is_an_error_for_its_own_task_alone() {
        let (dir, store, attempts, tasks) = open().await;
        let sqlite = store.sqlite().clone();
        let damaged = lend(&attempts, tasks, "t1").await;
        let sound = lend(&attempts, tasks, "t2").await;
        assert_eq!(attempts.running().await.unwrap().len(), 2);
        sqlite
            .write(|conn| {
                conn.execute_batch(
                    "UPDATE bot_terminal_loans SET conversation_id = '' WHERE task_id = 't1'",
                )?;
                Ok(())
            })
            .unwrap();

        let task = damaged.clone();
        let read = attempts.snapshot(move |_, conn| {
            let at = AttemptTerminal::Lent(terminal(&task));
            Ok((
                Attempts::loan_for(conn, &task),
                Attempts::lent_conversation(conn, &task, &at),
            ))
        });
        let (loan, conversation) = read.await.unwrap();
        for error in [loan.unwrap_err(), conversation.unwrap_err()] {
            assert!(
                matches!(&error, AttemptsError::Unreadable { task, what: "conversation_id", .. }
                    if *task == damaged),
                "{error:?}"
            );
        }
        let running = attempts.running().await.unwrap();
        assert_eq!(running.len(), 1, "{running:?}");
        assert_eq!(running[0].task, sound);
        assert_eq!(
            running[0].conversation,
            Some("conversation-1".parse().unwrap())
        );
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A client could otherwise read a message as given and as still waiting.
    #[tokio::test]
    async fn a_given_message_waits_no_longer_in_the_same_transaction() {
        let (dir, store, attempts, tasks) = open().await;
        let task = lend(&attempts, tasks, "t1").await;
        let of = task.clone();
        let read = attempts.snapshot(move |this, conn| this.pending_effects(conn, &of));
        let effect = read.await.unwrap().pop().unwrap();
        let AttemptEffect::GiveRequirements { attempt } = effect.effect.clone() else {
            panic!("{effect:?}");
        };
        let waits = async || {
            let (task, attempt) = (task.clone(), attempt.clone());
            let read = attempts.snapshot(move |_, conn| {
                let at = AttemptTerminal::Lent(terminal(&task));
                Attempts::message_wait_in(conn, &task, &attempt, &at)
            });
            read.await.unwrap()
        };
        attempts.note_agent(&task, AgentIs::Waits).await.unwrap();
        let wait = Some(MessageWait::UnsentText);
        attempts.note_message_wait(&effect, wait).await.unwrap();
        assert_eq!(waits().await, wait);

        let given = attempts.note_given(&effect, &attempt, RequirementsVersion(1));
        assert!(given.await.unwrap());
        assert_eq!(waits().await, None);
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
