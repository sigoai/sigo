//! Waits for a connection, decided by the turn machine and saved in one transaction each, so that a
//! sign-in that ends meanwhile meets the card or the settled turns and nothing in between.

use super::helpers::{
    card_columns, map_card_row, query_card_by_id, query_tool_call, query_turn_by_id,
};
use super::machine::{apply_effect_tx, load_conversation_state_conn, load_mirror};
use super::{
    BotConversationItem, BotSummary, DecisionCardView, ParkTurnDecisionOutcome, StoreError,
    ToolIdempotencyRecord, TurnRecord, TurnStore, query_bot_by_id,
};
use crate::store::{CAN_GO_ON_SQL, map_item_row};
use crate::turn_machine::{
    CONNECTOR_CARD_KIND, CompactionMirrorState, ConnectionWait, ConnectionWaitEnd,
    ConversationItemState, TurnEffect, TurnError, TurnEvent, step,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use sigo_store::row_id;
use sigo_types::id::{BotId, ConnectorId, ConversationId, DecisionCardId, TurnId};
use sigo_types::time::UnixMs;

/// What became of a call that needs a connection.
#[derive(Debug)]
pub(crate) enum ConnectionWaitStarted {
    Parked(Box<ParkTurnDecisionOutcome>),
    /// The owner said no in this turn already, and the call has that as its result.
    TurnedDown,
}

/// A card about a connection that was settled.
#[derive(Debug)]
pub(crate) struct ConnectionWaitEnded {
    pub(crate) proposal: Option<(DecisionCardView, BotSummary)>,
    pub(crate) card: DecisionCardView,
    pub(crate) bot: BotSummary,
}

/// An empty context, and what of the conversation changed because a waiting turn ended for it.
#[derive(Debug)]
pub(crate) struct CleanStart {
    pub(crate) checkpoint: CompactionMirrorState,
    pub(crate) items: Vec<BotConversationItem>,
    pub(crate) cards: Vec<DecisionCardView>,
    pub(crate) bot: BotSummary,
}

fn missing(what: &'static str) -> StoreError {
    StoreError::Io(std::io::Error::other(what))
}

fn stored_item(
    conn: &Connection,
    item: &ConversationItemState,
) -> Result<BotConversationItem, StoreError> {
    Ok(conn.query_row(
        &format!(
            "SELECT {} FROM bot_conversation_items WHERE id = ?1 AND bot_id = ?2",
            crate::store::item_columns()
        ),
        params![item.id.as_str(), item.bot_id.as_str()],
        map_item_row,
    )?)
}

fn next_conversation(
    tx: &Transaction<'_>,
    bot: &BotId,
) -> Result<Option<ConversationId>, StoreError> {
    let tasks = super::slots::free_slots(tx, bot, super::slots::SlotGroup::Tasks)?;
    let others = super::slots::free_slots(tx, bot, super::slots::SlotGroup::Others)?;
    let mut candidates = tx.prepare(&format!(
        "SELECT t.conversation_id, t.id, t.kind = 'routine' {CAN_GO_ON_SQL} AND t.bot_id = ?1
         AND (owner.scope = 'main' OR CASE WHEN owner.scope IS 'task' THEN ?2 ELSE ?3 END > 0)
         AND NOT EXISTS (SELECT 1 FROM bot_turns busy WHERE busy.conversation_id = t.conversation_id
             AND busy.status IN ('running','compacting'))
         ORDER BY t.started_at, t.id"
    ))?;
    let mut rows = candidates.query(params![bot.as_str(), tasks, others])?;
    'candidate: while let Some(row) = rows.next()? {
        if row.get::<_, bool>(2)? {
            let turn = row_id::<TurnId>(row, 1)?;
            let mut active = tx.prepare(
                "SELECT id FROM bot_turns WHERE bot_id=?1 AND kind='routine' AND status IN ('running','compacting','queued')"
            )?;
            for other in active.query_map([bot.as_str()], |r| row_id::<TurnId>(r, 0))? {
                if sigo_routines::share_routine_tx(tx, &turn, &other?)? {
                    continue 'candidate;
                }
            }
        }
        return Ok(Some(row_id(row, 0)?));
    }
    Ok(None)
}

/// The proposal line follows the first remaining sign-in, including after a restart.
fn update_proposal(
    tx: &Transaction<'_>,
    card: &DecisionCardView,
    now: i64,
) -> Result<Option<(DecisionCardView, BotSummary)>, StoreError> {
    let connector: ConnectorId = card
        .payload
        .get("connectorId")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| missing("Missing connector"))?
        .parse()
        .map_err(std::io::Error::other)?;
    sigo_connectors::finish_proposal_grant_tx(tx, &card.bot_id, &connector)?;
    let next: Option<String> = tx
        .query_row(
            "SELECT json_extract(payload_json, '$.service') FROM bot_decision_cards
         WHERE scope_id = ?1 AND kind = 'connector' AND status = 'pending'
           AND json_extract(payload_json, '$.proposalLevel') IS NOT NULL
         ORDER BY json_extract(payload_json, '$.proposalOrder') LIMIT 1",
            [card.bot_id.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    let updated: Option<DecisionCardId> = tx.query_row(
        "UPDATE bot_decision_cards SET version = version + 1, updated_at = ?2,
         answer_json = CASE WHEN ?3 IS NULL THEN json_remove(answer_json, '$.needsSignIn')
                      ELSE json_set(answer_json, '$.needsSignIn', ?3) END
         WHERE kind = 'new_bot' AND status = 'answered' AND json_extract(answer_json, '$.botId') = ?1
         RETURNING id",
        params![card.bot_id.as_str(), now, next],
        |row| row_id(row, 0),
    ).optional()?;
    let Some(id) = updated else { return Ok(None) };
    let Some(proposal) = query_card_by_id(tx, &id)? else {
        return Ok(None);
    };
    let Some(bot) = query_bot_by_id(tx, &proposal.bot_id)? else {
        return Ok(None);
    };
    Ok(Some((proposal, bot)))
}

impl TurnStore {
    /// Runs [`TurnEvent::WaitForConnection`]. `None` for an unknown Bot.
    pub(crate) async fn wait_for_connection(
        &self,
        bot_id: &BotId,
        wait: ConnectionWait,
        now_ms: i64,
    ) -> Result<Option<Result<ConnectionWaitStarted, TurnError>>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let conversation = super::turn_conversation(&tx, &bot_id, &wait.turn_id)?;
                let Some(state) = load_conversation_state_conn(&tx, &conversation, "")? else {
                    return Ok(None);
                };
                let event = TurnEvent::WaitForConnection(wait);
                let effects = match step(state, event, UnixMs(now_ms)) {
                    Ok((_, effects)) => effects,
                    Err(error) => return Ok(Some(Err(error))),
                };
                let mut started = ConnectionWaitStarted::TurnedDown;
                for effect in &effects {
                    apply_effect_tx(&tx, effect)?;
                    if let TurnEffect::ParkTurn {
                        card,
                        card_item,
                        card_created,
                        ..
                    } = effect
                    {
                        let item = card_item.as_ref().map(|item| stored_item(&tx, item));
                        started =
                            ConnectionWaitStarted::Parked(Box::new(ParkTurnDecisionOutcome {
                                card: query_card_by_id(&tx, &card.id)?
                                    .ok_or_else(|| missing("card missing after a wait began"))?,
                                card_item: item.transpose()?,
                                bot: query_bot_by_id(&tx, &bot_id)?
                                    .ok_or_else(|| missing("Bot missing after a wait began"))?,
                                created_card: *card_created,
                            }));
                    }
                }
                tx.commit()?;
                Ok(Some(Ok(started)))
            })
            .await
    }

    /// Runs [`TurnEvent::EndConnectionWait`]. `None` for an unknown Bot.
    pub(crate) async fn end_connection_wait(
        &self,
        bot_id: &BotId,
        card_id: &DecisionCardId,
        expected_version: u32,
        end: ConnectionWaitEnd,
        now_ms: i64,
    ) -> Result<Option<Result<ConnectionWaitEnded, TurnError>>, StoreError> {
        let bot_id = bot_id.to_owned();
        let card_id = card_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(card) = query_card_by_id(&tx, &card_id)?.filter(|c| c.bot_id == bot_id)
                else {
                    return Ok(None);
                };
                let Some(state) = load_conversation_state_conn(&tx, &card.conversation_id, "")?
                else {
                    return Ok(None);
                };
                let event = TurnEvent::EndConnectionWait {
                    card_id: card_id.clone(),
                    expected_version,
                    end,
                };
                let effects = match step(state, event, UnixMs(now_ms)) {
                    Ok((_, effects)) => effects,
                    Err(error) => return Ok(Some(Err(error))),
                };
                for effect in &effects {
                    apply_effect_tx(&tx, effect)?;
                }
                let proposal = if card.payload.get("proposalLevel").is_some() {
                    update_proposal(&tx, &card, now_ms)?
                } else {
                    None
                };
                let ended = ConnectionWaitEnded {
                    proposal,
                    card: query_card_by_id(&tx, &card_id)?
                        .ok_or_else(|| missing("card missing after its wait"))?,
                    bot: query_bot_by_id(&tx, &bot_id)?
                        .ok_or_else(|| missing("Bot missing after a wait"))?,
                };
                tx.commit()?;
                Ok(Some(Ok(ended)))
            })
            .await
    }

    /// Runs [`TurnEvent::StartCleanContext`] in one transaction, so no turn can start between the
    /// check and the new checkpoint. Returns `None` for an unknown Bot.
    pub(crate) async fn start_clean_context(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
        now_ms: i64,
    ) -> Result<Option<Result<CleanStart, TurnError>>, StoreError> {
        let bot_id = bot_id.to_owned();
        let conversation_id = conversation_id.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(state) = load_conversation_state_conn(&tx, &conversation_id, "")? else {
                    return Ok(None);
                };
                if state.bot_id != bot_id
                    || tx.query_row(
                        "SELECT ended FROM bot_conversations WHERE id = ?1",
                        [conversation_id.as_str()],
                        |row| row.get::<_, bool>(0),
                    )?
                {
                    return Ok(None);
                }
                let outside = state.conversation_kind.is_outside();
                let effects = match step(state, TurnEvent::StartCleanContext, UnixMs(now_ms)) {
                    Ok((_, effects)) => effects,
                    Err(error) => return Ok(Some(Err(error))),
                };
                let mut items = Vec::new();
                let mut cards = Vec::new();
                for effect in &effects {
                    apply_effect_tx(&tx, effect)?;
                    if let TurnEffect::SettleTurnAborted {
                        items: added,
                        superseded_cards,
                        ..
                    } = effect
                    {
                        for item in added {
                            items.push(stored_item(&tx, item)?);
                        }
                        for card in superseded_cards {
                            cards.extend(query_card_by_id(&tx, &card.id)?);
                        }
                    }
                }
                if outside {
                    items.push(super::outside::reset_marker(
                        &tx,
                        &bot_id,
                        &conversation_id,
                        now_ms,
                    )?);
                }
                let started = CleanStart {
                    checkpoint: load_mirror(&tx, &conversation_id)?
                        .ok_or_else(|| missing("no checkpoint after a clean start"))?,
                    items,
                    cards,
                    bot: query_bot_by_id(&tx, &bot_id)?
                        .ok_or_else(|| missing("Bot missing after a clean start"))?,
                };
                tx.commit()?;
                Ok(Some(Ok(started)))
            })
            .await
    }

    /// Runs [`TurnEvent::GoOn`] for the next turn of the Bot whose decision is settled. The
    /// call is set when it runs now. `None` when there is none, or the Bot is paused.
    pub(crate) async fn next_turn_goes_on(
        &self,
        bot_id: &BotId,
        now_ms: i64,
    ) -> Result<Option<(TurnRecord, Option<ToolIdempotencyRecord>)>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(conversation) = next_conversation(&tx, &bot_id)? else {
                    return Ok(None);
                };
                let Some(state) = load_conversation_state_conn(&tx, &conversation, "")? else {
                    return Ok(None);
                };
                let Some(turn_id) = state.next_to_go_on().cloned() else {
                    return Ok(None);
                };
                let event = TurnEvent::GoOn {
                    turn_id: turn_id.clone(),
                };
                let Ok((_, effects)) = step(state, event, UnixMs(now_ms)) else {
                    return Ok(None);
                };
                for effect in &effects {
                    apply_effect_tx(&tx, effect)?;
                }
                let turn = query_turn_by_id(&tx, &turn_id)?
                    .ok_or_else(|| missing("turn missing after its wait"))?;
                let call = match &turn.parked_call_id {
                    Some(call) => query_tool_call(&tx, &turn.conversation_id, call)?,
                    None => None,
                };
                tx.commit()?;
                Ok(Some((turn, call)))
            })
            .await
    }

    /// The active Bots with a turn whose decision is settled.
    pub(crate) async fn bots_that_can_go_on(&self) -> Result<Vec<BotId>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt =
                    conn.prepare(&format!("SELECT DISTINCT t.bot_id {CAN_GO_ON_SQL}"))?;
                let rows = stmt.query_map([], |row| row_id(row, 0))?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .await
    }

    /// The open cards of every Bot that ask for a connection.
    pub(crate) async fn open_connector_cards(&self) -> Result<Vec<DecisionCardView>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    &format!("SELECT {} FROM bot_decision_cards
                 WHERE conversation_id IN (SELECT id FROM bot_conversations WHERE kind = 'owner') AND status = 'pending' AND kind = ?1
                 ORDER BY created_at ASC, id ASC", card_columns()),
                )?;
                let rows = stmt.query_map([CONNECTOR_CARD_KIND], map_card_row)?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .await
    }
}
