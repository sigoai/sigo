use rusqlite::{OptionalExtension, Transaction, params};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, RoutineId, TurnId};

/// Called inside the transaction creating the conversation, after checking
/// shared capacity. Roll back on false. Bots checks each earlier first turn
/// for a pending decision and settles the card when replacement is requested.
pub fn admit_turn_tx(
    tx: &Transaction<'_>,
    bot: &BotId,
    turn: &TurnId,
    now: i64,
    mut parked: impl FnMut(&TurnId, bool) -> Result<bool, StoreError>,
) -> Result<bool, StoreError> {
    let Some((routine, scheduled)) = tx
        .query_row(
            "SELECT routine_id, trigger_kind IN ('schedule','condition') FROM routine_hits
         WHERE bot_id = ?1 AND turn_id = ?2 AND status IN ('waiting','capacity')
           AND (manual OR EXISTS (SELECT 1 FROM routine_routines WHERE id = routine_hits.routine_id AND enabled))",
            params![bot.as_str(), turn.as_str()],
            |row| Ok((row_id::<RoutineId>(row, 0)?, row.get::<_, bool>(1)?)),
        )
        .optional()?
    else {
        // The hit was replaced or the Routine was disabled during model resolution.
        return Ok(false);
    };
    let mut stmt = tx.prepare(
        "SELECT turn_id, trigger_kind IN ('schedule','condition')
        FROM routine_hits WHERE routine_id = ?1 AND status = 'working'",
    )?;
    let prior = stmt
        .query_map([routine.as_str()], |row| {
            Ok((row_id::<TurnId>(row, 0)?, row.get::<_, bool>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (previous, replaceable) in prior {
        let replace = scheduled && replaceable;
        if !parked(&previous, replace)? {
            return Ok(false);
        }
        if replace {
            tx.execute("UPDATE routine_hits SET status = 'superseded', finished_at = ?1 WHERE turn_id = ?2",
                params![now, previous.as_str()])?;
        }
    }
    tx.execute(
        "UPDATE routine_hits SET status = 'working' WHERE turn_id = ?1",
        [turn.as_str()],
    )?;
    Ok(true)
}

pub(super) fn prune_tx(
    tx: &Transaction<'_>,
    routine: &RoutineId,
    starter: Option<&dyn crate::RoutineTurnPort>,
    deleting: bool,
) -> Result<(), StoreError> {
    let mut stmt = tx.prepare(
        "SELECT conversation_id, finished_at IS NOT NULL FROM routine_hits
         WHERE routine_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?2",
    )?;
    let candidates = stmt
        .query_map(
            params![routine.as_str(), if deleting { 0 } else { 100 }],
            |row| {
                Ok((
                    row_id::<sigo_types::id::ConversationId>(row, 0)?,
                    row.get::<_, bool>(1)?,
                ))
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    for (conversation, finished) in candidates {
        if !deleting && !finished {
            continue;
        }
        if let Some(starter) = starter
            && starter.remove_conversation_tx(tx, &conversation, deleting)?
            && !deleting
        {
            tx.execute(
                "DELETE FROM routine_hits WHERE conversation_id=?1",
                [conversation.as_str()],
            )?;
        }
    }
    Ok(())
}

/// The resumed turn and the other turn must not own the same Routine slot.
pub fn share_routine_tx(
    tx: &Transaction<'_>,
    turn: &TurnId,
    other: &TurnId,
) -> Result<bool, StoreError> {
    Ok(tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM routine_hits a JOIN routine_hits b ON a.routine_id = b.routine_id
            WHERE a.turn_id = ?1 AND b.turn_id = ?2)",
        [turn.as_str(),other.as_str()], |row| row.get(0),
    )?)
}
