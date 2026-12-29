//! Hit history for the encrypted Bot transfer. Only waiting hits can still be admitted.
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId, OperationId, RoutineHitId, RoutineId, TurnId};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedHit {
    pub id: RoutineHitId,
    operation_id: OperationId,
    pub routine_id: RoutineId,
    pub bot_id: BotId,
    pub turn_id: TurnId,
    pub conversation_id: ConversationId,
    name: String,
    instructions: String,
    pub trigger_kind: String,
    trigger_summary: String,
    trigger_input: String,
    manual: bool,
    scheduled_for: i64,
    created_at: i64,
    pub tainted: bool,
    push_suppressed_reason: Option<String>,
    pub status: String,
    report: Option<String>,
    finished_at: Option<i64>,
    failure_reason: Option<String>,
    next_step: Option<String>,
    pub webhook_verified: bool,
    entity_key: Option<String>,
}

impl MovedHit {
    pub fn matches_report(&self, text: &str) -> bool {
        self.report.as_ref() == Some(&crate::store::report_preview(text))
    }

    pub fn read_all(conn: &Connection, bot: &BotId) -> Result<Vec<Self>, StoreError> {
        let mut stmt = conn.prepare("SELECT id, operation_id, routine_id, bot_id, turn_id, conversation_id,
            name, instructions, trigger_kind, trigger_summary, trigger_input, manual, scheduled_for, created_at,
            tainted, push_suppressed_reason, status, report, finished_at, failure_reason, next_step,
            webhook_verified, entity_key FROM routine_hits WHERE bot_id = ?1 ORDER BY rowid")?;
        let rows = stmt.query_map([bot.as_str()], |row| {
            Ok(Self {
                id: row_id(row, 0)?,
                operation_id: row_id(row, 1)?,
                routine_id: row_id(row, 2)?,
                bot_id: row_id(row, 3)?,
                turn_id: row_id(row, 4)?,
                conversation_id: row_id(row, 5)?,
                name: row.get(6)?,
                instructions: row.get(7)?,
                trigger_kind: row.get(8)?,
                trigger_summary: row.get(9)?,
                trigger_input: row.get(10)?,
                manual: row.get(11)?,
                scheduled_for: row.get(12)?,
                created_at: row.get(13)?,
                tainted: row.get(14)?,
                push_suppressed_reason: row.get(15)?,
                status: row.get(16)?,
                report: row.get(17)?,
                finished_at: row.get(18)?,
                failure_reason: row.get(19)?,
                next_step: row.get(20)?,
                webhook_verified: row.get(21)?,
                entity_key: row.get(22)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn restore(&self, tx: &Connection, timestamp: i64) -> Result<(), StoreError> {
        tx.execute(
            "INSERT INTO routine_execution_ledger (operation_id,routine_id,trigger_kind,created_at)
          VALUES (?1,?2,?3,?4)",
            params![
                self.operation_id.as_str(),
                self.routine_id.as_str(),
                self.trigger_kind,
                self.created_at
            ],
        )?;
        tx.execute(
            "INSERT INTO routine_hits (id, operation_id, routine_id, bot_id, turn_id, conversation_id,
            name, instructions, trigger_kind, trigger_summary, trigger_input, manual, scheduled_for, created_at,
            tainted, push_suppressed_reason, status, report, finished_at, failure_reason, next_step,
            webhook_verified, entity_key) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
            ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)",
            params![
                self.id.as_str(),
                self.operation_id.as_str(),
                self.routine_id.as_str(),
                self.bot_id.as_str(),
                self.turn_id.as_str(),
                self.conversation_id.as_str(),
                self.name,
                self.instructions,
                self.trigger_kind,
                self.trigger_summary,
                self.trigger_input,
                self.manual,
                self.scheduled_for,
                self.created_at,
                self.tainted,
                self.push_suppressed_reason,
                self.status,
                self.report,
                self.finished_at,
                self.failure_reason,
                self.next_step,
                self.webhook_verified,
                self.entity_key,
            ],
        )?;
        // Running turns stay on the source. Never replay their side effects.
        if self.status == "working" {
            tx.execute(
                "UPDATE routine_hits SET status = 'failed', finished_at = ?2,
                failure_reason='The Bot moved to another computer.',next_step='Start the Routine again.'
                WHERE id = ?1",
                params![self.id.as_str(), timestamp],
            )?;
        }
        Ok(())
    }
}

/// The IDs needed to open a retained hit from a bounded offline window.
pub fn snapshot_hit(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
) -> Result<(RoutineHitId, RoutineId, TurnId), StoreError> {
    Ok(conn.query_row(
        "SELECT id,routine_id,turn_id FROM routine_hits WHERE bot_id=?1 AND conversation_id=?2",
        [bot.as_str(), conversation.as_str()],
        |row| Ok((row_id(row, 0)?, row_id(row, 1)?, row_id(row, 2)?)),
    )?)
}
