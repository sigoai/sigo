//! How many agents of Bots work on this computer at once (ADR-0104).
//!
//! An Attempt in a Bot terminal needs a place before Sigo starts its agent or has it go on, and
//! keeps it until it ends. A terminal that the owner lent runs anyway, so it takes none.

use rusqlite::{Connection, OptionalExtension, Transaction};
use sigo_types::id::TaskId;

use super::{Attempts, AttemptsError, PendingEffect};
use crate::attempt_machine::{
    Attempt, AttemptEffect, AttemptId, AttemptInput, EventId, SystemEvent,
};

pub(crate) const MAX_PLACES: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    Has,
    Free,
    Full,
}

impl Attempts {
    /// Whether `effect` can be carried out as far as places go. It takes one when one is free and it
    /// is the turn of the Attempt: the oldest goes first.
    pub(super) async fn has_place(&self, effect: &PendingEffect) -> Result<bool, AttemptsError> {
        let takes = match &effect.effect {
            AttemptEffect::StartTerminal { .. } | AttemptEffect::SendFeedback { .. } => true,
            // Alone it would set an agent to work that waits for its feedback.
            AttemptEffect::SendCorrection { .. } => false,
            // For an agent that has its place, or for none.
            AttemptEffect::GiveRequirements { .. }
            | AttemptEffect::Nudge { .. }
            | AttemptEffect::Continue { .. }
            | AttemptEffect::AllowReport { .. }
            | AttemptEffect::SendReply { .. }
            | AttemptEffect::SendGuardrailDecision { .. }
            | AttemptEffect::KeepResult { .. }
            | AttemptEffect::StopTerminal(_)
            | AttemptEffect::ReturnTerminal(_)
            | AttemptEffect::AfterSupervisorTurn { .. }
            | AttemptEffect::WakeSupervisor(_)
            | AttemptEffect::AskOwner(_) => return Ok(true),
        };
        let Some(attempt) = effect.effect.attempt().cloned() else {
            return Ok(true);
        };
        let task = effect.task.clone();
        let asked = attempt.clone();
        match self.snapshot(move |_, conn| place_of(conn, &asked)).await? {
            Place::Has => Ok(true),
            Place::Free if takes => {
                self.store(move |this, tx, now_ms| this.take_place(tx, &task, &attempt, now_ms))
                    .await
            }
            Place::Free | Place::Full => Ok(false),
        }
    }

    /// Whether other agents keep the Attempt from starting. A queued one that is not kept back is
    /// being started, and its agent may be there already.
    pub(crate) fn waits_for_place(
        conn: &Connection,
        attempt: &AttemptId,
    ) -> Result<bool, AttemptsError> {
        Ok(place_of(conn, attempt)? == Place::Full)
    }

    fn take_place(
        &self,
        tx: &Transaction<'_>,
        task: &TaskId,
        attempt: &AttemptId,
        now_ms: i64,
    ) -> Result<bool, AttemptsError> {
        // Another Task may have taken it since the look.
        let place = place_of(tx, attempt)?;
        if place != Place::Free {
            return Ok(place == Place::Has);
        }
        tx.execute(
            "UPDATE bot_attempts SET placed = 1 WHERE id = ?1",
            [attempt.as_str()],
        )?;
        let (work, _) = self.read_in(tx, task)?;
        // Its agent is there already, so nothing has to start.
        if work.attempt(attempt).is_some_and(Attempt::goes_on) {
            let event = EventId::new(format!("place:{}", attempt.as_str()));
            let attempt = attempt.clone();
            let started = AttemptInput::System(SystemEvent::Started { attempt });
            self.apply_in(tx, task, event, started, now_ms)?;
        }
        Ok(true)
    }
}

fn place_of(conn: &Connection, attempt: &AttemptId) -> Result<Place, AttemptsError> {
    let waits: bool = conn
        .query_row(
            "SELECT placed = 0 AND status = 'queued' FROM bot_attempts WHERE id = ?1",
            [attempt.as_str()],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(false);
    if !waits {
        return Ok(Place::Has);
    }
    let before: u32 = conn.query_row(
        r#"SELECT COUNT(*) FROM bot_attempts other JOIN bot_attempts this ON this.id = ?1
           WHERE other.id != this.id AND other.ended_at IS NULL
             AND other.terminal LIKE '{"bot":%'
             AND (other.placed = 1 OR other.status = 'running'
                  OR (other.created_at, other.rowid) < (this.created_at, this.rowid))"#,
        [attempt.as_str()],
        |row| row.get(0),
    )?;
    Ok(if before < MAX_PLACES {
        Place::Free
    } else {
        Place::Full
    })
}
