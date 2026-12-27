//! Messages that wait for a person: Sigo types only into a message field that it sees empty, so it
//! says why an agent does not hear from it.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sigo_types::id::TaskId;

use super::rows::{Rows, word};
use super::{AgentIs, Attempts, AttemptsError, PendingEffect};
use crate::attempt_machine::{AttemptEffect, AttemptId, AttemptTerminal};

/// Migration 14 of the `bots` namespace.
///
/// A row is there while the message of `effect_id` could not be typed, since `since`. `is_shown` is
/// set once the owner has to know.
pub(crate) const NOTE_MESSAGE_WAITS: &str = "
CREATE TABLE bot_message_waits (
    effect_id INTEGER PRIMARY KEY REFERENCES bot_attempt_effects(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('unsent_text', 'field_not_readable')),
    since INTEGER NOT NULL,
    is_shown INTEGER NOT NULL CHECK (is_shown IN (0, 1))
);
";

/// An agent that starts or draws itself again has no field for a moment. Longer than this it does not
/// get one by itself.
const UNREADABLE_FOR_MS: i64 = 60_000;

/// What a message waits for. Only a person can change it, in the terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum MessageWait {
    /// The message field holds text that somebody did not send.
    UnsentText,
    /// Sigo cannot tell whether the message field is empty.
    FieldNotReadable,
}

impl Attempts {
    /// Stores why the message of `effect` was not typed just now, or that nothing is in its way.
    pub(crate) async fn note_message_wait(
        &self,
        effect: &PendingEffect,
        wait: Option<MessageWait>,
    ) -> Result<(), AttemptsError> {
        let (id, task) = (effect.id, effect.task.clone());
        let now_ms = self.now_ms();
        let known = self
            .snapshot(move |_, conn| stored_wait(&Rows { conn, task: &task }, id))
            .await?;
        let Some(wait) = wait else {
            if known.is_some() {
                self.store(move |_, tx, _| {
                    tx.execute("DELETE FROM bot_message_waits WHERE effect_id = ?1", [id])?;
                    Ok(())
                })
                .await?;
            }
            return Ok(());
        };
        let known = known.filter(|known| known.reason == wait);
        let since = known.as_ref().map_or(now_ms, |known| known.since);
        let is_shown = wait == MessageWait::UnsentText || now_ms - since >= UNREADABLE_FOR_MS;
        if known.is_some_and(|known| known.is_shown == is_shown) {
            return Ok(());
        }
        self.store(move |_, tx, _| {
            // The message may have become pointless meanwhile.
            tx.execute(
                "INSERT INTO bot_message_waits (effect_id, reason, since, is_shown)
                 SELECT id, ?2, ?3, ?4 FROM bot_attempt_effects WHERE id = ?1
                 ON CONFLICT (effect_id) DO UPDATE SET
                    reason = excluded.reason, since = excluded.since, is_shown = excluded.is_shown",
                params![id, word(&wait)?, since, is_shown],
            )?;
            Ok(())
        })
        .await
    }

    /// Why the agent of `attempt` does not have a message of Sigo, when only a person can change that.
    pub(crate) fn message_wait_in(
        conn: &Connection,
        task: &TaskId,
        attempt: &AttemptId,
        terminal: &AttemptTerminal,
    ) -> Result<Option<MessageWait>, AttemptsError> {
        // Nothing is tried in a Lent terminal while its agent is known to take no message.
        let lent = match terminal {
            AttemptTerminal::Lent(_) => Self::loan_for(conn, task)?
                .filter(|loan| loan.drafted && loan.ended_at_ms.is_none())
                .map(|loan| loan.agent),
            AttemptTerminal::Bot(_) => None,
        };
        let rows = Rows { conn, task };
        for (id, effect) in rows.effects()? {
            let is_correction = match &effect {
                AttemptEffect::SendCorrection { attempt: told, .. } if told == attempt => true,
                AttemptEffect::GiveRequirements { attempt: told }
                | AttemptEffect::SendFeedback { attempt: told, .. }
                | AttemptEffect::Nudge { attempt: told }
                | AttemptEffect::Continue { attempt: told, .. }
                    if told == attempt =>
                {
                    false
                }
                _ => continue,
            };
            match lent {
                Some(AgentIs::HasUnsentText) => return Ok(Some(MessageWait::UnsentText)),
                Some(AgentIs::Busy) if !is_correction => continue,
                _ => {}
            }
            if let Some(known) = stored_wait(&rows, id)?.filter(|known| known.is_shown) {
                return Ok(Some(known.reason));
            }
        }
        Ok(None)
    }
}

struct StoredWait {
    reason: MessageWait,
    since: i64,
    is_shown: bool,
}

fn stored_wait(rows: &Rows<'_>, effect: i64) -> Result<Option<StoredWait>, AttemptsError> {
    let row: Option<(String, i64, bool)> = rows
        .conn
        .query_row(
            "SELECT reason, since, is_shown FROM bot_message_waits WHERE effect_id = ?1",
            [effect],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    row.map(|(reason, since, is_shown)| {
        Ok(StoredWait {
            reason: rows.word("reason", reason)?,
            since,
            is_shown,
        })
    })
    .transpose()
}
