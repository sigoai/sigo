//! A waiting hit reserves a conversation ID. Started hits own their private history.
use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_routines::MovedHit;
use sigo_store::StoreError;
use sigo_types::id::{BotId, ConversationId};

use super::migration::{BotMigrationBundle, ContextMigrationData, MigrationError};
use crate::turns::bot_item_to_json;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutineHistory {
    pub hit: MovedHit,
    pub conversation: Option<Transcript>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub scope: crate::OwnerScope,
    pub routine_context: String,
    pub webhook_verified: Option<bool>,
    pub last_activity_at: i64,
    pub last_message_preview: String,
    pub read_seq: u32,
    pub items: Vec<Value>,
    pub context: ContextMigrationData,
}

impl RoutineHistory {
    pub(super) fn read_all(conn: &Connection, bot: &BotId) -> Result<Vec<Self>, StoreError> {
        MovedHit::read_all(conn, bot)?
            .into_iter()
            .map(|hit| {
                let conversation = Transcript::read(conn, &hit)?;
                Ok(Self { hit, conversation })
            })
            .collect()
    }
}

impl Transcript {
    fn read(conn: &Connection, hit: &MovedHit) -> Result<Option<Self>, StoreError> {
        let id = &hit.conversation_id;
        let fields = conn.query_row(
            "SELECT routine_context, webhook_verified, last_activity_at, last_message_preview, read_seq
             FROM bot_conversations WHERE bot_id = ?1 AND id = ?2 AND scope = 'routine'",
            [hit.bot_id.as_str(), id.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        ).optional()?;
        let Some((
            routine_context,
            webhook_verified,
            last_activity_at,
            last_message_preview,
            read_seq,
        )) = fields
        else {
            return Ok(None);
        };
        let tainted = hit.tainted
            || crate::turns::store::load_conversation_state_conn(conn, id, "")?
                .is_some_and(|state| state.context_tainted());
        let items = crate::store::query_items_by_conversation(conn, id)?;
        Ok(Some(Self {
            scope: crate::OwnerScope::Routine,
            routine_context,
            webhook_verified,
            last_activity_at,
            last_message_preview,
            read_seq,
            items: items.iter().map(bot_item_to_json).collect(),
            context: ContextMigrationData::read(conn, id, tainted)?,
        }))
    }
}

/// The place question can be in Main while the original proposal belongs to the hit.
pub(super) fn unsigned_origin(
    bundle: &BotMigrationBundle,
    card: &Value,
    is_proposal: bool,
) -> bool {
    let Ok(origin) =
        serde_json::from_value::<crate::turns::store::DecisionOrigin>(card["origin"].clone())
    else {
        return false;
    };
    bundle.core.routine_hits.iter().flatten().any(|history| {
        let Some(thread) = &history.conversation else {
            return false;
        };
        thread.webhook_verified == Some(false)
            && origin
                == crate::turns::store::DecisionOrigin::unsigned_webhook(
                    history.hit.conversation_id.clone(),
                )
            && thread.items.iter().any(|item| {
                item["kind"] == "user_message" && (!is_proposal || item["turnId"] == card["turnId"])
            })
    })
}

pub(super) fn validate(
    bundle: &BotMigrationBundle,
    bot: &BotId,
    ids: &mut HashSet<ConversationId>,
) -> Result<(), MigrationError> {
    let Some(histories) = &bundle.core.routine_hits else {
        return Ok(());
    };
    let cards: HashMap<_, _> = bundle
        .core
        .decision_cards
        .iter()
        .filter_map(|card| Some((card["id"].as_str()?, card["conversationId"].as_str()?)))
        .collect();
    if cards.len() != bundle.core.decision_cards.len() {
        return Err(MigrationError::BundleMismatch);
    }
    let mut hits = HashSet::new();
    let mut turns = HashMap::new();
    let mut threads = HashSet::new();
    let mut reserved = HashSet::new();
    for history in histories {
        let hit = &history.hit;
        let id = &hit.conversation_id;
        let webhook = hit.trigger_kind == "webhook";
        if &hit.bot_id != bot
            || !hits.insert(&hit.id)
            || !reserved.insert(id)
            || ids.contains(id)
            || !bundle
                .routines
                .routines
                .iter()
                .any(|entry| entry.id == hit.routine_id)
            || (webhook && !hit.tainted)
            || (!webhook && hit.webhook_verified)
            || turns.insert(hit.turn_id.as_str(), id.as_str()).is_some()
        {
            return Err(MigrationError::BundleMismatch);
        }
        let Some(thread) = &history.conversation else {
            if !matches!(hit.status.as_str(), "waiting" | "capacity" | "failed") {
                return Err(MigrationError::BundleMismatch);
            }
            continue;
        };
        ids.insert(id.clone());
        threads.insert(id.as_str());
        if matches!(hit.status.as_str(), "waiting" | "capacity")
            || thread.scope != crate::OwnerScope::Routine
            || thread.webhook_verified != webhook.then_some(hit.webhook_verified)
            || hit.tainted && !thread.context.tainted
            || !thread.items.first().is_some_and(|first| {
                first["kind"] == "user_message" && first["turnId"] == hit.turn_id.as_str()
            })
            || hit.status == "reported"
                && !thread
                    .items
                    .iter()
                    .rfind(|item| {
                        item["kind"] == "assistant_message"
                            && item["turnId"] == hit.turn_id.as_str()
                    })
                    .and_then(|item| item.pointer("/parts/0/text")?.as_str())
                    .is_some_and(|text| hit.matches_report(text))
        {
            return Err(MigrationError::BundleMismatch);
        }
        let mut seq = 0;
        for item in &thread.items {
            let next = item["seq"].as_u64().ok_or(MigrationError::BundleMismatch)?;
            if next <= seq || item["botId"] != bot.as_str() || item["conversationId"] != id.as_str()
            {
                return Err(MigrationError::BundleMismatch);
            }
            if item["kind"] == "decision_card"
                && item["cardId"]
                    .as_str()
                    .and_then(|card| cards.get(card))
                    .copied()
                    != Some(id.as_str())
            {
                return Err(MigrationError::BundleMismatch);
            }
            seq = next;
            if let Some(turn) = item["turnId"].as_str()
                && turns
                    .insert(turn, id.as_str())
                    .is_some_and(|previous| previous != id.as_str())
            {
                return Err(MigrationError::BundleMismatch);
            }
        }
    }
    let core = &bundle.core;
    let other_items = core.items.iter().chain(
        core.outside_conversations
            .iter()
            .flatten()
            .flat_map(|outside| &outside.items),
    );
    if other_items.chain(&core.decision_cards).any(|entry| {
        let id = entry["conversationId"].as_str().unwrap_or_default();
        match entry["turnId"].as_str().and_then(|turn| turns.get(turn)) {
            Some(expected) => id != *expected,
            None => threads.contains(id) && !entry["turnId"].is_null(),
        }
    }) {
        return Err(MigrationError::BundleMismatch);
    }
    Ok(())
}
