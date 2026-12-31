//! An agent's report on its Attempt, and the token that lets it make one.

use std::path::PathBuf;

use rusqlite::{Connection, OptionalExtension, params};
use sigo_types::id::{CliSessionId, TaskId};
use uuid::Uuid;

use super::{Attempts, AttemptsError};
use crate::attempt_machine::{
    AttemptEnd, AttemptId, AttemptInput, AttemptPlace, AttemptStatus, AttemptTerminal, EventId,
    EvidenceId, LossReason, SystemEvent,
};
use crate::evidence::{Baseline, Evidence};

const TOKEN_PREFIX: &str = "sgr_";

/// `text` without the secret part of report tokens, for what is stored or shown.
pub fn redact_report_tokens(text: &str) -> String {
    let mut parts = text.split(TOKEN_PREFIX);
    let mut redacted = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        redacted.push_str(TOKEN_PREFIX);
        redacted.push_str("...");
        redacted.push_str(part.trim_start_matches(|c: char| c.is_ascii_alphanumeric()));
    }
    redacted
}

/// Lets an agent report on one Attempt, once. The store keeps only its hash.
pub(crate) struct ReportToken(String);

impl ReportToken {
    pub(crate) fn new() -> Self {
        Self(format!("{TOKEN_PREFIX}{}", Uuid::new_v4().simple()))
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }

    /// Makes this the token of `attempt`. An earlier one stops working.
    pub(crate) fn give_to(&self, conn: &Connection, attempt: &AttemptId) -> rusqlite::Result<()> {
        give(conn, attempt, &self.hash())
    }

    pub(crate) fn hash(&self) -> String {
        hash(&self.0)
    }
}

fn give(conn: &Connection, attempt: &AttemptId, hash: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO attempt_report_tokens (attempt_id, token_hash) VALUES (?1, ?2)
         ON CONFLICT (attempt_id) DO UPDATE SET token_hash = excluded.token_hash",
        params![attempt.as_str(), hash],
    )?;
    Ok(())
}

/// The hashes of all tokens that `attempt` can be reported with now.
pub(super) fn valid_tokens(
    conn: &Connection,
    attempt: &AttemptId,
) -> rusqlite::Result<Vec<String>> {
    conn.prepare_cached(
        "SELECT token_hash FROM attempt_report_tokens WHERE attempt_id = ?1
         UNION ALL SELECT token_hash FROM attempt_offered_report_tokens WHERE attempt_id = ?1",
    )?
    .query_map([attempt.as_str()], |row| row.get(0))?
    .collect()
}

pub(super) fn hash(token: &str) -> String {
    sigo_platform::digest::sha256_hex(token.as_bytes())
}

pub struct ReportingTerminal {
    pub terminal: AttemptTerminal,
    /// The conversation that was lent with a Lent terminal.
    pub conversation: Option<CliSessionId>,
}

/// An Attempt whose agent reports now, with what its evidence is captured from.
pub struct Reporting {
    /// The items that the report has to answer. `None` on a Local Task, where a Bot judges them.
    pub checklist: Option<Vec<String>>,
    pub attempt: AttemptId,
    pub assignee: sigo_tasks::LocalAssignee,
    pub created_at_ms: i64,
    /// `None` for an agent outside of a terminal: Sigo has only its report and its directory.
    pub terminal: Option<ReportingTerminal>,
    pub directory: Option<PathBuf>,
    pub baseline: Option<Baseline>,
}

impl Attempts {
    /// The Attempt that `token` lets an agent report on. Fails when it has ended.
    pub async fn reporting(&self, token: &str) -> Result<Reporting, AttemptsError> {
        let token = token.to_owned();
        self.snapshot(move |this, conn| {
            let (task, attempt) = attempt_of(conn, &token)?;
            let (work, records) = this.read_in(conn, &task)?;
            let at = work.attempts.iter().zip(records);
            let (state, record) = at
                .into_iter()
                .find(|(state, _)| state.id == attempt)
                .ok_or(AttemptsError::ReportTooLate)?;
            check_unfinished(conn, &attempt, &state.status)?;
            let (directory, first) = match &state.place {
                AttemptPlace::Terminal(AttemptTerminal::Bot(terminal)) => {
                    let label = terminal.label().clone();
                    (Self::launch_directory(conn, &label)?, Some(label))
                }
                AttemptPlace::Terminal(AttemptTerminal::Lent(_)) => {
                    Self::lent_place(conn, &task, &work, &attempt)?.unzip()
                }
                AttemptPlace::Outside { directory } => {
                    (Some(directory.clone()), Some(attempt.clone()))
                }
            };
            let baseline = match first {
                Some(first) => Self::baseline_in(conn, &first)?,
                None => None,
            };
            let terminal = state
                .terminal()
                .map(|terminal| {
                    Ok::<_, AttemptsError>(ReportingTerminal {
                        conversation: Self::lent_conversation(conn, &task, terminal)?,
                        terminal: terminal.clone(),
                    })
                })
                .transpose()?;
            Ok(Reporting {
                checklist: if super::workspace::keeps(conn, &task)? {
                    Some(this.requirements_in(conn, &task)?.description.items())
                } else {
                    None
                },
                attempt,
                assignee: this.supervisor(conn, &task)?,
                created_at_ms: record.created_at_ms,
                terminal,
                directory,
                baseline,
            })
        })
        .await
    }

    /// Ends the Attempt that `token` belongs to: delivered with `evidence`, or given up without.
    pub async fn report(
        &self,
        token: &str,
        summary: String,
        evidence: Option<Evidence>,
    ) -> Result<(), AttemptsError> {
        let token = token.to_owned();
        self.transaction(move |this, tx, now_ms| {
            let (task, attempt) = attempt_of(tx, &token)?;
            let (work, _) = this.read_in(tx, &task)?;
            let system = |id: String, event| {
                let input = AttemptInput::System(event);
                this.apply_in(tx, &task, EventId::new(id), input, now_ms)
            };
            let state = work.attempt(&attempt).ok_or(AttemptsError::ReportTooLate)?;
            check_unfinished(tx, &attempt, &state.status)?;
            // It was faster than Sigo's look at its terminal.
            if state.status == AttemptStatus::Queued {
                let id = format!("report-start:{}", attempt.as_str());
                let attempt = attempt.clone();
                system(id, SystemEvent::Started { attempt })?;
            }
            let id = format!("report:{}", attempt.as_str());
            let event = match evidence {
                Some(captured) => {
                    let evidence = EvidenceId::try_from(Uuid::new_v4().to_string())
                        .map_err(|error| AttemptsError::Task(error.into()))?;
                    this.task_port(tx, &task)?
                        .record_evidence(tx, &task, &evidence, &attempt, &captured, now_ms)?;
                    SystemEvent::ReportedDone { attempt, evidence }
                }
                None => SystemEvent::ReportedGaveUp { attempt, summary },
            };
            system(id, event)?;
            Ok(())
        })
        .await
    }

    /// Whether one of `messages` starts with `opening` and holds a report command that works for
    /// `attempt` now. The agent has that one, so the ones before it stop working.
    pub async fn has_been_told(
        &self,
        attempt: &AttemptId,
        opening: &str,
        messages: &[String],
    ) -> Result<bool, AttemptsError> {
        let attempt = attempt.clone();
        let known = attempt.clone();
        let valid = self
            .snapshot(move |_, conn| Ok(valid_tokens(conn, &known)?))
            .await?;
        let told = messages
            .iter()
            .filter(|message| message.trim_start().starts_with(opening))
            .flat_map(|message| message.split_whitespace())
            .filter(|word| word.starts_with(TOKEN_PREFIX))
            .map(hash)
            .find(|token| valid.contains(token));
        let Some(token) = told else {
            return Ok(false);
        };
        self.token_arrived(attempt, token).await?;
        Ok(true)
    }

    /// Makes a new token for a message to the agent of `attempt`. The one it has works until
    /// [`Self::token_arrived`], because the message may never get there.
    pub(crate) async fn offer_token(
        &self,
        attempt: &AttemptId,
    ) -> Result<ReportToken, AttemptsError> {
        let attempt = attempt.clone();
        self.store(move |_, tx, _| {
            let token = ReportToken::new();
            tx.execute(
                "INSERT INTO attempt_offered_report_tokens (token_hash, attempt_id) VALUES (?1, ?2)",
                params![token.hash(), attempt.as_str()],
            )?;
            Ok(token)
        })
        .await
    }

    /// The message with this token never reached the agent.
    pub(crate) async fn withdraw_token(&self, token: &ReportToken) -> Result<(), AttemptsError> {
        let hash = token.hash();
        self.store(move |_, tx, _| {
            tx.execute(
                "DELETE FROM attempt_offered_report_tokens WHERE token_hash = ?1",
                [hash],
            )?;
            Ok(())
        })
        .await
    }

    /// The agent has the message with the token of this hash, so every other one stops working.
    pub(crate) async fn token_arrived(
        &self,
        attempt: AttemptId,
        hash: String,
    ) -> Result<(), AttemptsError> {
        self.store(move |_, tx, _| {
            tx.execute(
                "DELETE FROM attempt_offered_report_tokens WHERE attempt_id = ?1",
                [attempt.as_str()],
            )?;
            give(tx, &attempt, &hash)?;
            Ok(())
        })
        .await
    }
}

fn attempt_of(conn: &Connection, token: &str) -> Result<(TaskId, AttemptId), AttemptsError> {
    let (task, attempt): (String, String) = conn
        .query_row(
            "SELECT attempt.task_id, attempt.id
             FROM (SELECT attempt_id, token_hash FROM attempt_report_tokens
                   UNION ALL
                   SELECT attempt_id, token_hash FROM attempt_offered_report_tokens) token
             JOIN attempt_history attempt ON attempt.id = token.attempt_id
             WHERE token.token_hash = ?1",
            [hash(token)],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(AttemptsError::ReportUnknown)?;
    let task = TaskId::try_from(task).map_err(|error| AttemptsError::Task(error.into()))?;
    let attempt = AttemptId::try_from(attempt)
        .map_err(|error| AttemptsError::unreadable(&task, "attempt", error))?;
    Ok((task, attempt))
}

fn check_unfinished(
    conn: &Connection,
    attempt: &AttemptId,
    status: &AttemptStatus,
) -> Result<(), AttemptsError> {
    match status {
        AttemptStatus::Queued | AttemptStatus::Running | AttemptStatus::WaitingForLimit { .. } => {
            Ok(())
        }
        AttemptStatus::Ended(AttemptEnd::Delivered(_) | AttemptEnd::GaveUp { .. }) => {
            Err(AttemptsError::AlreadyReported)
        }
        AttemptStatus::Ended(AttemptEnd::Canceled) => {
            let reason: Option<String> = conn.query_row(
                "SELECT cancellation_reason FROM attempt_workspace_requirements r
                 JOIN attempt_history a ON a.task_id = r.task_id AND a.requirements_version = r.version
                 WHERE a.id = ?1", [attempt.as_str()], |row| row.get(0),
            ).optional()?.flatten();
            if let Some(reason) = reason {
                return Err(AttemptsError::Task(
                    sigo_types::error::DomainError::new(
                        sigo_types::error::ErrorKind::FailedPrecondition,
                        sigo_types::error::codes::ATTEMPT_REPORT_CLOSED,
                        format!("This work was canceled. {reason}"),
                    )
                    .with_detail(
                        "next",
                        "Stop working on this Task and do not report it again.",
                    ),
                ));
            }
            Err(AttemptsError::ReportTooLate)
        }
        AttemptStatus::Ended(AttemptEnd::Lost(LossReason::TakenOver)) => {
            Err(AttemptsError::ReportTakenOver)
        }
        AttemptStatus::Ended(AttemptEnd::Lost(_)) => Err(AttemptsError::ReportTooLate),
    }
}
