//! A person's terminal stays attached to an Attempt across changes of supervisor (ADR-0114).
//! The loan shown to clients is derived from the terminal's origin and the Task's assignee.

use std::path::PathBuf;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_tasks::LocalAssignee;
use sigo_tasks::RequirementsVersion;
use sigo_types::id::{CliSessionId, TaskId};

use super::rows::{Rows, json, word};
use super::{Attempts, AttemptsError, PendingEffect};
use crate::attempt_machine::{
    AskedOf, Attempt, AttemptEffect, AttemptId, AttemptOrigin, AttemptTerminal, LentTerminal,
    RequestStatus, TaskWork,
};
use crate::evidence::Baseline;

/// Whether the agent in a Lent terminal can be told something now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentIs {
    /// It works or asks, or nobody has looked yet.
    Busy,
    /// It waits for a message, and its message field holds text that Sigo must not replace.
    HasUnsentText,
    /// It waits for a message.
    Waits,
}

impl AgentIs {
    /// Whether Sigo may type now. A correction is worth it while the agent works.
    pub const fn lets_type(self, while_working: bool) -> bool {
        match self {
            Self::Waits => true,
            Self::Busy => while_working,
            Self::HasUnsentText => false,
        }
    }
}

/// Whether the agent has the Task as it reads now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Giving {
    /// Nobody has written the Task yet.
    Drafting,
    WaitsForAgent,
    WaitsForField,
    Given,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Loan {
    pub task: TaskId,
    pub terminal: LentTerminal,
    /// The title when the terminal was first attached.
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
    pub fn giving(&self, current: RequirementsVersion) -> Giving {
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

pub struct NewLoan {
    pub task: TaskId,
    pub terminal: LentTerminal,
    pub title: String,
    pub directory: PathBuf,
    pub lent_on: String,
    pub drafted: bool,
    pub conversation: Option<CliSessionId>,
}

/// A person's attached terminal and its current supervision.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeldLoan {
    pub loan: Loan,
    pub assignee: LocalAssignee,
    /// An unfinished Attempt works there, so the Bot reads what the agent asks.
    pub bot_answers: bool,
    /// What the agent asks now waits for the person.
    pub asks_person: bool,
}

const LOANS: &str = "SELECT loan.task_id, loan.terminal, loan.title, loan.directory,
        loan.device_label, loan.attached_at, loan.drafted, loan.agent, loan.given_version, loan.given_at,
        loan.released_at, loan.conversation_id
     FROM attempt_terminals loan";

struct LoanRow {
    task: String,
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
            terminal: row.get(1)?,
            title: row.get(2)?,
            directory: row.get(3)?,
            lent_on: row.get(4)?,
            lent_at: row.get(5)?,
            drafted: row.get(6)?,
            agent: row.get(7)?,
            given_version: row.get(8)?,
            given_at: row.get(9)?,
            ended_at: row.get(10)?,
            conversation: row.get(11)?,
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
    /// Records the existing terminal and conversation in the same transaction as its first Attempt.
    pub fn begin_loan(conn: &Connection, loan: &NewLoan, now_ms: i64) -> Result<(), AttemptsError> {
        let updated = conn.execute(
            "UPDATE attempt_terminals SET title = ?3, directory = ?4, device_label = ?5,
                attached_at = ?6, drafted = ?7, conversation_id = ?8, agent = 'busy',
                given_version = NULL, given_at = NULL, released_at = NULL
             WHERE task_id = ?1 AND terminal = ?2 AND hold = 'held'",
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
        )?;
        if updated != 1 {
            return Err(AttemptsError::NotFound);
        }
        Ok(())
    }

    /// A person's terminal still attached to work. Only the Task's current assignee
    /// determines whether this is a loan.
    pub fn terminal_at(
        &self,
        conn: &Connection,
        terminal: &LentTerminal,
    ) -> Result<Option<HeldLoan>, AttemptsError> {
        let record = conn
            .query_row(
                &format!(
                    "{LOANS} WHERE loan.terminal = ?1 AND loan.hold = 'held'
                AND loan.attached_at IS NOT NULL
                ORDER BY EXISTS (SELECT 1 FROM attempt_history history
                    WHERE history.task_id = loan.task_id AND history.terminal = loan.terminal
                    AND history.ended_at IS NULL) DESC, loan.attached_at DESC LIMIT 1"
                ),
                [stored(terminal)?],
                LoanRow::read,
            )
            .optional()?;
        record.map(|row| self.held(conn, row)).transpose()
    }

    fn held(&self, conn: &Connection, row: LoanRow) -> Result<HeldLoan, AttemptsError> {
        let loan = row.parse()?;
        let (work, _) = self.read_in(conn, &loan.task)?;
        let terminal = AttemptTerminal::Lent(loan.terminal.clone());
        let attempt = work
            .unfinished_attempt()
            .filter(|it| it.terminal == terminal);
        let assignee = self.supervisor(conn, &loan.task)?;
        Ok(HeldLoan {
            bot_answers: attempt.is_some() && matches!(assignee, LocalAssignee::Bot(_)),
            asks_person: attempt.is_some_and(|it| asks_person(&work, it)),
            assignee,
            loan,
        })
    }

    /// The last terminal a person attached to this Task, including its history.
    pub fn loan_for(conn: &Connection, task: &TaskId) -> Result<Option<Loan>, AttemptsError> {
        conn.query_row(
            &format!("{LOANS} WHERE loan.task_id = ?1 AND loan.attached_at IS NOT NULL ORDER BY loan.attached_at DESC LIMIT 1"),
            [task.as_str()],
            LoanRow::read,
        )
        .optional()?
        .map(LoanRow::parse)
        .transpose()
    }

    /// The conversation that was lent with `terminal` for `task`. Always `None` for a Bot terminal.
    pub fn lent_conversation(
        conn: &Connection,
        task: &TaskId,
        terminal: &AttemptTerminal,
    ) -> Result<Option<CliSessionId>, AttemptsError> {
        let id: Option<Option<String>> = conn
            .query_row(
                "SELECT conversation_id FROM attempt_terminals WHERE task_id = ?1 AND terminal = ?2",
                [task.as_str(), json(terminal)?.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        read_conversation(task, id.flatten())
    }

    /// The terminals supervised by Bots, oldest first.
    pub fn held_loans(&self, conn: &Connection) -> Result<Vec<HeldLoan>, AttemptsError> {
        let rows: Vec<LoanRow> = conn
            .prepare_cached(&format!(
                "{LOANS} WHERE loan.hold = 'held' AND loan.attached_at IS NOT NULL ORDER BY loan.attached_at"
            ))?
            .query_map([], LoanRow::read)?
            .collect::<Result<_, _>>()?;
        rows.into_iter()
            .map(|row| self.held(conn, row))
            .filter(|held| !matches!(held, Ok(held) if held.assignee == LocalAssignee::Person))
            .collect()
    }

    pub fn resume_draft(
        conn: &Connection,
        task: &TaskId,
        attempt: &AttemptId,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        Rows { conn, task }.add_effects(
            &[
                AttemptEffect::WakeSupervisor(crate::SupervisorWake::Lent(attempt.clone())),
                AttemptEffect::GiveRequirements {
                    attempt: attempt.clone(),
                },
            ],
            now_ms,
        )
    }

    /// The Task that a person's click `operation` was applied to already.
    pub fn task_of_operation(
        conn: &Connection,
        operation: &str,
    ) -> Result<Option<TaskId>, AttemptsError> {
        let task: Option<String> = conn
            .query_row(
                "SELECT task_id FROM attempt_inputs WHERE id = ?1",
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
    pub fn words_changed(
        &self,
        conn: &Connection,
        task: &TaskId,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        if LocalAssignee::Person == self.supervisor(conn, task)? {
            return Ok(());
        }
        let terminal: Option<String> = conn
            .query_row(
                "UPDATE attempt_terminals SET drafted = 1
                 WHERE task_id = ?1 AND hold = 'held' AND attached_at IS NOT NULL
                 AND terminal = (SELECT terminal FROM attempt_history WHERE task_id = ?1 AND ended_at IS NULL)
                 RETURNING terminal",
                [task.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        let Some(terminal) = terminal else {
            return Ok(());
        };
        let attempt: Option<String> = conn
            .query_row(
                "SELECT id FROM attempt_history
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
    pub async fn lent_agent(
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
    pub async fn note_agent(&self, task: &TaskId, agent: AgentIs) -> Result<(), AttemptsError> {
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
                "UPDATE attempt_terminals SET agent = ?2 WHERE task_id = ?1 AND hold = 'held' AND attached_at IS NOT NULL",
                params![task.as_str(), word(&agent)?],
            )?;
            Ok(())
        })
        .await
    }

    /// The agent of `attempt` has `version` of the Task, and its result is held against that one.
    /// Says whether the Task still reads so.
    pub async fn note_given(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        version: RequirementsVersion,
    ) -> Result<bool, AttemptsError> {
        let (id, task, attempt) = (effect.id, effect.task.clone(), attempt.clone());
        self.store(move |this, tx, now_ms| {
            tx.execute(
                "UPDATE attempt_terminals SET given_version = ?2, given_at = ?3
                 WHERE task_id = ?1 AND hold = 'held' AND attached_at IS NOT NULL",
                params![task.as_str(), version.0, now_ms],
            )?;
            tx.execute(
                "UPDATE attempt_history SET requirements_version = ?2 WHERE id = ?1",
                params![attempt.as_str(), version.0],
            )?;
            // Else a client could read the message as given and as still waiting.
            tx.execute(
                "DELETE FROM attempt_message_waits WHERE effect_id = ?1",
                [id],
            )?;
            Ok(this.requirements_in(tx, &task)?.version == version)
        })
        .await
    }

    /// Waits until nothing is being typed for `task` any more.
    pub async fn at_rest(&self, task: &TaskId) {
        let lane = self.lane(task);
        drop(lane.lock().await);
        drop(lane);
        self.forget_idle_lanes();
    }

    /// Where the agent of `attempt` works in a Lent terminal, and the Attempt that began the loan,
    /// whose baseline counts for all of them.
    pub fn lent_place(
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
    pub fn feedback_before_loan(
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
    pub async fn missing_lent_baseline(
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

    pub async fn store_lent_baseline(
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
    work.attempts.iter().take(place + 1).rev().find(|it| {
        matches!(it.origin, AttemptOrigin::Lent | AttemptOrigin::Started)
            && it.terminal == *terminal
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sigo_tasks::{LocalTasks, NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
    use sigo_types::id::{BotId, TerminalRef};
    use sigo_types::time::SystemClock;

    use super::*;
    use crate::attempt_machine::{AttemptInput, EventId, OwnerCommand};
    use crate::attempts::MessageWait;
    use sigo_store::SqliteStore;

    fn terminal(task: &TaskId) -> LentTerminal {
        LentTerminal(TerminalRef {
            core_id: "main".parse().unwrap(),
            terminal_id: task.as_str().parse().unwrap(),
        })
    }

    /// A store of its own with the Bot `bot_a`.
    async fn open() -> (PathBuf, SqliteStore, Attempts, LocalTasks) {
        let dir = std::env::temp_dir().join(format!("sigo-loans-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let store = SqliteStore::open(
            dir.join("bots.sqlite"),
            None,
            sigo_store::StoreConfig::default(),
        )
        .unwrap();
        let tasks = LocalTasks::open(&store).await.unwrap();
        store
            .write(|conn| Ok(conn.execute_batch(crate::SCHEMA)?))
            .unwrap();
        let sqlite = store.clone();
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
            .register(&task, move |conn, now| Ok(tasks.create(conn, &new, now)?))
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
        let sqlite = store.clone();
        let damaged = lend(&attempts, tasks, "t1").await;
        let sound = lend(&attempts, tasks, "t2").await;
        assert_eq!(attempts.running().await.unwrap().len(), 2);
        sqlite
            .write(|conn| {
                conn.execute_batch(
                    "UPDATE attempt_terminals SET conversation_id = '' WHERE task_id = 't1'",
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
        store.close_async().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A client could otherwise read a message as given and as still waiting.
    #[tokio::test]
    async fn an_attempt_keeps_the_conversation_its_agent_was_in_last() {
        let (dir, _store, attempts, tasks) = open().await;
        lend(&attempts, tasks, "t1").await;
        let attempt = attempts.running().await.unwrap().remove(0).attempt;
        let kept = async || {
            let of = attempt.clone();
            let read = attempts.snapshot(move |_, conn| Attempts::conversation_in(conn, &of));
            read.await.unwrap()
        };
        assert_eq!(kept().await, None);
        for id in ["c1", "c2"] {
            let open = crate::agent_status::AgentConversation {
                agent: "claude-code".to_owned(),
                id: id.parse().unwrap(),
            };
            attempts.note_conversation(&attempt, open).await.unwrap();
            assert_eq!(
                kept().await,
                Some(("claude-code".to_owned(), id.to_owned()))
            );
        }
        drop(attempts);
        std::fs::remove_dir_all(dir).unwrap();
    }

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
        store.close_async().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
