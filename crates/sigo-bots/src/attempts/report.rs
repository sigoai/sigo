//! An agent's report on its Attempt, and the token that lets it make one.

use rusqlite::{Connection, OptionalExtension, params};
use sigo_types::id::TaskId;
use sigo_types::report_command::ReportOutcome;
use uuid::Uuid;

use super::{Attempts, AttemptsError};
use crate::attempt_machine::{
    AttemptEnd, AttemptId, AttemptInput, AttemptStatus, EventId, EvidenceId, SystemEvent,
};

const TOKEN_PREFIX: &str = "sgr_";

/// `text` without the secret part of report tokens, for what is stored or shown.
pub(crate) fn redact_report_tokens(text: &str) -> String {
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
pub(super) struct ReportToken(String);

impl ReportToken {
    pub(super) fn new() -> Self {
        Self(format!("{TOKEN_PREFIX}{}", Uuid::new_v4().simple()))
    }

    pub(super) fn as_str(&self) -> &str {
        &self.0
    }

    /// Makes this the token of `attempt`. An earlier one stops working.
    pub(super) fn give_to(&self, conn: &Connection, attempt: &AttemptId) -> rusqlite::Result<()> {
        conn.execute(
            "INSERT INTO bot_attempt_report_tokens (attempt_id, token_hash) VALUES (?1, ?2)
             ON CONFLICT (attempt_id) DO UPDATE SET token_hash = excluded.token_hash",
            params![attempt.as_str(), hash(&self.0)],
        )?;
        Ok(())
    }
}

pub(super) fn hash(token: &str) -> String {
    sigo_host_core::sha256_hex(token.as_bytes())
}

impl Attempts {
    /// Ends the Attempt that `token` belongs to with what its agent says. The Bot judges it later.
    pub(crate) fn report(
        &self,
        token: &str,
        outcome: ReportOutcome,
        summary: String,
    ) -> Result<(), AttemptsError> {
        let token = hash(token);
        self.transaction(move |this, tx, now_ms| {
            let (task, attempt): (String, String) = tx
                .query_row(
                    "SELECT attempt.task_id, attempt.id
                     FROM bot_attempt_report_tokens token
                     JOIN bot_attempts attempt ON attempt.id = token.attempt_id
                     WHERE token.token_hash = ?1",
                    [token],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?
                .ok_or(AttemptsError::ReportUnknown)?;
            let task = TaskId::try_from(task).map_err(|error| AttemptsError::Task(error.into()))?;
            let attempt = AttemptId::new(attempt);
            let (work, _) = this.read_in(tx, &task)?;
            let system = |id: String, event| {
                this.apply_in(
                    tx,
                    &task,
                    EventId::new(id),
                    AttemptInput::System(event),
                    now_ms,
                )
            };
            match work.attempt(&attempt).map(|attempt| &attempt.status) {
                Some(AttemptStatus::Running) => {}
                // It was faster than Sigo's look at its terminal.
                Some(AttemptStatus::Queued) => {
                    system(
                        format!("report-start:{}", attempt.as_str()),
                        SystemEvent::Started {
                            attempt: attempt.clone(),
                        },
                    )?;
                }
                Some(AttemptStatus::Ended(
                    AttemptEnd::Delivered(_) | AttemptEnd::GaveUp { .. },
                )) => return Err(AttemptsError::AlreadyReported),
                Some(AttemptStatus::Ended(AttemptEnd::Lost(_) | AttemptEnd::Canceled)) | None => {
                    return Err(AttemptsError::ReportTooLate);
                }
            }
            let event = match outcome {
                ReportOutcome::Done => {
                    let evidence = EvidenceId::new(Uuid::new_v4().to_string());
                    tx.execute(
                        "INSERT INTO bot_delivery_evidence (id, attempt_id, summary, captured_at)
                         VALUES (?1, ?2, ?3, ?4)",
                        params![evidence.as_str(), attempt.as_str(), summary, now_ms],
                    )?;
                    SystemEvent::ReportedDone {
                        attempt: attempt.clone(),
                        evidence,
                    }
                }
                ReportOutcome::GaveUp => SystemEvent::ReportedGaveUp {
                    attempt: attempt.clone(),
                    summary,
                },
            };
            system(format!("report:{}", attempt.as_str()), event)?;
            Ok(())
        })
    }

    /// What the agent said it did in the Attempt that ended with `evidence`. Untrusted text.
    pub fn delivered_summary(&self, evidence: &EvidenceId) -> Result<String, AttemptsError> {
        self.snapshot(|conn| Self::summary_in(conn, evidence))
    }

    pub(crate) fn summary_in(
        conn: &Connection,
        evidence: &EvidenceId,
    ) -> Result<String, AttemptsError> {
        Ok(conn.query_row(
            "SELECT summary FROM bot_delivery_evidence WHERE id = ?1",
            [evidence.as_str()],
            |row| row.get(0),
        )?)
    }
}
