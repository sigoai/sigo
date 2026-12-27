//! Waits for a connection, decided by the turn machine and saved in one transaction each, so that a
//! sign-in that ends meanwhile meets the card or the settled turns and nothing in between.

use super::helpers::{map_card_row, query_card_by_id, query_tool_call, query_turn_by_id};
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
use rusqlite::{Connection, params};
use sigo_store::row_id;
use sigo_types::id::{BotId, ConversationId, DecisionCardId};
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
        "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at, conversation_id
         FROM bot_conversation_items WHERE id = ?1 AND conversation_id = ?2",
        params![
            item.id.as_str(),
            ConversationId::owner(&item.bot_id).as_str()
        ],
        map_item_row,
    )?)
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
                let Some(state) =
                    load_conversation_state_conn(&tx, &ConversationId::owner(&bot_id), "")?
                else {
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
                let Some(state) =
                    load_conversation_state_conn(&tx, &ConversationId::owner(&bot_id), "")?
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
                let ended = ConnectionWaitEnded {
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
                if conversation_id != ConversationId::owner(&bot_id) {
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

    /// Runs [`TurnEvent::GoOn`] for the next turn of the Bot whose wait for a connection is over. The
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
                // A queued wake may already own the slot before the supervisor sees its run.
                if !super::turns::owner_idle(&tx, &bot_id)?
                    || !tx.query_row(
                        &format!("SELECT EXISTS (SELECT 1 {CAN_GO_ON_SQL} AND t.bot_id = ?1)"),
                        [bot_id.as_str()],
                        |row| row.get::<_, bool>(0),
                    )?
                {
                    return Ok(None);
                }
                let Some(state) =
                    load_conversation_state_conn(&tx, &ConversationId::owner(&bot_id), "")?
                else {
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
                    Some(call) => query_tool_call(&tx, &ConversationId::owner(&bot_id), call)?,
                    None => None,
                };
                tx.commit()?;
                Ok(Some((turn, call)))
            })
            .await
    }

    /// The active Bots with a turn whose wait for a connection is over.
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
                    "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                        answered_by, stale_reason, created_at, updated_at, expires_at, settled_at, conversation_id
                 FROM bot_decision_cards
                 WHERE conversation_id = scope_id AND status = 'pending' AND kind = ?1
                 ORDER BY created_at ASC, id ASC",
                )?;
                let rows = stmt.query_map([CONNECTOR_CARD_KIND], map_card_row)?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .await
    }
}
