//! Outside conversations belong to the Bot. Ending one closes admission and keeps its transcript.

use super::helpers::{card_columns, map_card_row};
use super::machine::{apply_effect_tx, load_conversation_state_conn};
use super::{
    BotConversationItem, BotSummary, StoreError, TurnStore, map_item_row, query_bot_by_id,
    short_hex_12,
};
use crate::OutsideAccess;
use crate::attachments::{NotNamed, name_for_task_tx, nameable};
use crate::turn_machine::{TurnEvent, step};
use crate::turns::{OutsideReply, TurnReply};
use rusqlite::Connection;
use rusqlite::{OptionalExtension, params};
use sigo_types::id::{AttachmentId, BotId, ConversationId, TurnId};
use sigo_types::time::UnixMs;

const OUTSIDE_IDLE_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// The latest message, not a later status update, starts the idle interval. A clean
/// checkpoint already covering that message makes the reset idempotent.
pub(super) fn expire_idle_tx(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    now: i64,
) -> Result<Option<BotConversationItem>, StoreError> {
    let expired = conn.query_row(
        "SELECT EXISTS (
            SELECT 1 FROM bot_conversations c
            JOIN bot_conversation_items i ON i.conversation_id = c.id
            WHERE c.bot_id = ?1 AND c.id = ?2 AND c.kind = 'outside' AND c.ended = 0
                AND i.kind IN ('user_message', 'assistant_message')
                AND i.seq > COALESCE((SELECT MAX(seq) FROM bot_conversation_items
                    WHERE conversation_id = c.id AND kind = 'system_notice'
                      AND json_extract(payload_json, '$.code') = 'context_reset'), 0)
                AND NOT EXISTS (SELECT 1 FROM bot_turns WHERE conversation_id = c.id
                    AND status IN ('running','compacting','parked_decision','queued'))
            GROUP BY c.id HAVING MAX(i.created_at) <= ?3)",
        params![
            bot.as_str(),
            conversation.as_str(),
            now.saturating_sub(OUTSIDE_IDLE_MS)
        ],
        |row| row.get::<_, bool>(0),
    )?;
    if !expired {
        return Ok(None);
    }
    let Some(state) = load_conversation_state_conn(conn, conversation, "")? else {
        return Ok(None);
    };
    let (_, effects) =
        step(state, TurnEvent::StartCleanContext, UnixMs(now)).map_err(std::io::Error::other)?;
    for effect in &effects {
        apply_effect_tx(conn, effect)?;
    }
    Ok(Some(reset_marker(conn, bot, conversation, now)?))
}

pub(super) fn reset_marker(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    now: i64,
) -> Result<BotConversationItem, StoreError> {
    let payload = serde_json::json!({"kind": "system_notice", "code": "context_reset", "text": "The Bot starts fresh here."});
    let id = format!("item_{}", short_hex_12());
    Ok(conn.query_row(
        "INSERT INTO bot_conversation_items (bot_id, conversation_id, seq, id, kind, payload_json, created_at)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_conversation_items WHERE conversation_id = ?2),
                 ?3, 'system_notice', ?4, ?5)
         RETURNING id, bot_id, seq, kind, turn_id, payload_json, created_at, conversation_id, NULL, 0, 0",
        params![bot.as_str(), conversation.as_str(), id, payload.to_string(), now], map_item_row,
    )?)
}

/// How far the reply of an Outside turn is. A turn that this computer does not have is `Undecided`.
pub(in crate::turns) fn outside_reply(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    turn: &TurnId,
) -> Result<OutsideReply, StoreError> {
    let row = conn
        .query_row(
            "SELECT t.reply, t.finished_at IS NOT NULL, t.status,
                (SELECT json_extract(i.payload_json, '$.parts[0].text')
                   FROM bot_conversation_items i
                  WHERE i.turn_id = t.id AND i.kind = 'assistant_message'
                                AND json_extract(i.payload_json, '$.parts[0].kind') = 'text'
                  ORDER BY i.seq DESC LIMIT 1),
                EXISTS (SELECT 1 FROM bot_decision_cards c
                   JOIN bot_proposal_lines l ON l.card_id = c.id
                  WHERE c.conversation_id = t.conversation_id
                    AND json_extract(c.payload_json, '$.turnId') = t.id)
             FROM bot_turns t
             WHERE t.id = ?1 AND t.bot_id = ?2 AND t.conversation_id = ?3",
            params![turn.as_str(), bot.as_str(), conversation.as_str()],
            |row| {
                Ok((
                    row.get::<_, TurnReply>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    row.get::<_, bool>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((reply, finished, status, text, proposed)) = row else {
        return Ok(OutsideReply::Undecided);
    };
    Ok(match (finished, reply.is_known()) {
        (false, false) => OutsideReply::Undecided,
        (false, true) => OutsideReply::Replying,
        (true, false) => OutsideReply::Silent,
        (true, true) if status == "aborted" => OutsideReply::Stopped,
        (true, true) if !text.is_empty() => OutsideReply::Replied(text),
        (true, true) if status == "done" && proposed => OutsideReply::Silent,
        (true, true) => OutsideReply::Unfinished,
    })
}

/// `false` when the Bot is gone.
pub(crate) fn open_outside_tx(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
    title: &str,
    source: &str,
    access: OutsideAccess,
    now: i64,
) -> Result<bool, StoreError> {
    let access = match access {
        OutsideAccess::AnswerOnly => "answer_only",
        OutsideAccess::Read => "read",
    };
    Ok(conn.execute(
        "INSERT INTO bot_conversations (id, bot_id, kind, access_level, title, source_label, last_activity_at)
         SELECT ?1, id, 'outside', ?2, ?3, ?4, ?5 FROM bot_bots WHERE id = ?6",
        params![conversation.as_str(), access, title, source, now, bot.as_str()],
    )? != 0)
}

impl TurnStore {
    pub(crate) async fn expire_idle_outside(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        now: i64,
    ) -> Result<Option<BotConversationItem>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let marker = expire_idle_tx(&tx, &bot, &conversation, now)?;
                tx.commit()?;
                Ok(marker)
            })
            .await
    }

    pub(crate) async fn open_outside(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        title: String,
        source: String,
        access: OutsideAccess,
        now: i64,
    ) -> Result<bool, StoreError> {
        let bot = bot.clone();
        let conversation = conversation.clone();
        self.sqlite
            .write_async(move |conn| {
                open_outside_tx(conn, &bot, &conversation, &title, &source, access, now)
            })
            .await
    }

    pub(crate) async fn outside_source(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Option<String>, StoreError> {
        let bot = bot.clone();
        let conversation = conversation.clone();
        self.sqlite
            .read_async(move |conn| {
                Ok(conn
                    .query_row(
                        "SELECT source_label FROM bot_conversations
                 WHERE id = ?1 AND bot_id = ?2 AND kind = 'outside' AND ended = 0",
                        [conversation.as_str(), bot.as_str()],
                        |row| row.get(0),
                    )
                    .optional()?)
            })
            .await
    }

    pub(crate) async fn outside_reply(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        turn: &TurnId,
    ) -> Result<OutsideReply, StoreError> {
        let (bot, conversation, turn) = (bot.clone(), conversation.clone(), turn.clone());
        self.sqlite
            .read_async(move |conn| outside_reply(conn, &bot, &conversation, &turn))
            .await
    }

    pub(crate) async fn end_outside(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Option<Option<TurnId>>, StoreError> {
        let bot = bot.clone();
        let conversation = conversation.clone();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let changed = tx.execute(
                "UPDATE bot_conversations SET ended = 1 WHERE id = ?1 AND bot_id = ?2 AND kind = 'outside'",
                [conversation.as_str(), bot.as_str()],
            )?;
            if changed == 0 {
                return Ok(None);
            }
            let active = tx.query_row(
                "SELECT id FROM bot_turns WHERE conversation_id = ?1 AND status IN ('running', 'compacting', 'parked_decision', 'queued')",
                [conversation.as_str()], |row| sigo_store::row_id(row, 0)
            ).optional()?;
            tx.commit()?;
            Ok(Some(active))
        }).await
    }
}

impl TurnStore {
    pub(crate) async fn open_proposal(
        &self,
        bot: &BotId,
        turn: &TurnId,
        message_seq: u32,
        mut payload: serde_json::Value,
        attachments: Vec<AttachmentId>,
        now: i64,
    ) -> Result<super::OpenDecisionCardOutcome, NotNamed> {
        let bot = bot.clone();
        let turn = turn.clone();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let (origin, outside) = tx.query_row(
                "SELECT c.id, c.title, c.source_label, json_extract(i.payload_json, '$.speaker'), c.kind
                 FROM bot_conversations c
                 JOIN bot_turns t ON t.conversation_id = c.id AND t.bot_id = c.bot_id
                 JOIN bot_conversation_items i ON i.conversation_id = c.id AND i.turn_id = t.id
                 WHERE c.bot_id = ?1 AND (c.kind = 'outside' OR c.webhook_verified = 0) AND c.ended = 0
                   AND t.id = ?2 AND t.status = 'running' AND i.kind = 'user_message'
                   AND i.seq = ?3",
                params![bot.as_str(), turn.as_str(), message_seq],
                |row| {
                    let outside = row.get::<_,String>(4)? == "outside";
                    let conversation_id = sigo_store::row_id(row, 0)?;
                    let origin = if outside {
                        super::DecisionOrigin { conversation_id, speaker: row.get(3)?, title: row.get(1)?, source_label: row.get(2)? }
                    } else {
                        super::DecisionOrigin::unsigned_webhook(conversation_id)
                    };
                    Ok((origin, outside))
                },
            )?;
            match nameable(&tx, &origin.conversation_id, &attachments) {
                Ok(ids) if ids.is_empty() => {}
                Ok(ids) => {
                    let proposal = payload
                        .get_mut("proposal")
                        .and_then(serde_json::Value::as_object_mut)
                        .ok_or(rusqlite::Error::InvalidQuery)?;
                    proposal.insert("attachmentIds".to_owned(), serde_json::json!(ids));
                }
                Err(refused) => return Ok(Err(refused)),
            }
            let intent = super::compute_intent_hash(&serde_json::json!([message_seq, payload]));
            let fields = payload.as_object_mut().ok_or(rusqlite::Error::InvalidQuery)?;
            fields.insert("origin".to_owned(), serde_json::json!(origin));
            fields.insert("turnId".to_owned(), serde_json::json!(turn));
            let opened = super::open_card_tx(
                &tx, &bot, &origin.conversation_id, "question", &intent, &payload, None, now,
            )?;
            if opened.created && outside {
                tx.execute("INSERT INTO bot_proposal_lines (card_id,position,kind) VALUES (?1,1,'asked')", [opened.card.id.as_str()])?;
            }
            tx.commit()?;
            Ok(Ok(opened))
        }).await?
    }
}

impl TurnStore {
    /// The proposals that wait for the owner and name one of `ids`.
    pub(crate) async fn open_proposals_naming(
        &self,
        ids: Vec<AttachmentId>,
    ) -> Result<Vec<(super::DecisionCardView, BotSummary)>, StoreError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(&format!(
                    "SELECT {} FROM bot_decision_cards WHERE status = 'pending' AND EXISTS (
                         SELECT 1 FROM json_each(payload_json, '$.proposal.attachmentIds') AS named
                         JOIN json_each(?1) AS wanted ON wanted.value = named.value)",
                    card_columns()
                ))?;
                let ids = serde_json::json!(ids).to_string();
                let cards = stmt
                    .query_map([ids], map_card_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                let mut open = Vec::new();
                for card in cards {
                    if let Some(bot) = query_bot_by_id(conn, &card.bot_id)? {
                        open.push((card, bot));
                    }
                }
                Ok(open)
            })
            .await
    }
}

/// A successful CAS and the Local Task commit together, with the Attachments that the proposal named:
/// before this no Task names them, so no agent can be handed one. The same missing-place Question as a
/// direct owner request keeps an Outside speaker from choosing a directory.
pub(super) fn start_proposal(
    tx: &rusqlite::Transaction<'_>,
    card: &super::DecisionCardView,
    work: &crate::local_tasks::LocalTaskWork,
    now: i64,
) -> Result<super::OpenDecisionCardOutcome, StoreError> {
    let fail = |err: &dyn std::fmt::Display| StoreError::Io(std::io::Error::other(err.to_string()));
    let proposal = card
        .payload
        .get("proposal")
        .ok_or(rusqlite::Error::InvalidQuery)?;
    let checklist: Vec<String> =
        serde_json::from_value(proposal["checklist"].clone()).map_err(|err| fail(&err))?;
    let new = crate::foreman::new_task(
        &card.bot_id,
        card.payload
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default(),
        proposal["description"].as_str().unwrap_or_default(),
        &checklist,
    )
    .map_err(|err| fail(&err))?;
    crate::foreman::create_task_in(tx, work.tasks, &card.bot_id, &new, now)
        .map_err(|err| fail(&err))?;
    let ids: Vec<AttachmentId> = match proposal.get("attachmentIds") {
        Some(ids) => serde_json::from_value(ids.clone()).map_err(|err| fail(&err))?,
        None => Vec::new(),
    };
    name_for_task_tx(tx, &new.id, &card.conversation_id, &ids).map_err(|err| fail(&err))?;
    tx.execute(
        "INSERT INTO bot_task_proposals (proposal_id, task_id) VALUES (?1, ?2)",
        [card.id.as_str(), new.id.as_str()],
    )?;
    let (intent, mut payload) = crate::foreman::place_question(&new.id, new.title.as_str());
    payload
        .as_object_mut()
        .ok_or(rusqlite::Error::InvalidQuery)?
        .insert("origin".to_owned(), serde_json::json!(card.origin));
    super::open_card_tx(
        tx,
        &card.bot_id,
        &crate::store::main_conversation(tx, &card.bot_id)?,
        "question",
        &intent,
        &payload,
        None,
        now,
    )
}

impl TurnStore {
    pub(crate) async fn proposal_lines(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Vec<crate::ProposalLine>, StoreError> {
        let bot = bot.clone();
        let conversation = conversation.clone();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT l.card_id, l.position, l.kind, l.pr_url, json_extract(c.payload_json,'$.turnId')
                 FROM bot_proposal_lines l JOIN bot_decision_cards c ON c.id = l.card_id
                 WHERE c.scope_id = ?1 AND c.conversation_id = ?2 AND l.acknowledged = 0
                 ORDER BY c.created_at, l.card_id, l.position",
                )?;
                let rows = stmt.query_map([bot.as_str(), conversation.as_str()], |row| {
                    let card: String = row.get(0)?;
                    let position: u32 = row.get(1)?;
                    let kind: String = row.get(2)?;
                    let url: Option<String> = row.get(3)?;
                    let text = crate::turns::proposals::line_text(&kind, url.as_deref())
                        .ok_or(rusqlite::Error::InvalidQuery)?;
                    Ok(crate::ProposalLine {
                        turn_id: sigo_store::row_id(row,4)?,
                        id: format!("{card}:{position}"),
                        conversation_id: conversation.clone(),
                        text,
                    })
                })?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await
    }

    pub(crate) async fn acknowledge_proposal_line(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        id: &str,
    ) -> Result<bool, StoreError> {
        let bot = bot.clone();
        let conversation = conversation.clone();
        let id = id.to_owned();
        self.sqlite.write_async(move |conn| {
            Ok(conn.execute(
                "UPDATE bot_proposal_lines SET acknowledged = 1
                 WHERE card_id || ':' || position = ?1 AND acknowledged = 0
                   AND card_id IN (SELECT id FROM bot_decision_cards WHERE scope_id = ?2 AND conversation_id = ?3)
                   AND NOT EXISTS (SELECT 1 FROM bot_proposal_lines earlier
                     WHERE earlier.card_id = bot_proposal_lines.card_id
                       AND earlier.position < bot_proposal_lines.position AND earlier.acknowledged = 0)",
                params![id,bot.as_str(),conversation.as_str()])? == 1)
        }).await
    }
}
