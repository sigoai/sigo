use super::migration::{
    BotCoreMigrationData, ContextMigrationData, SkillsMigrationBinding, SkillsMigrationBundle,
};
use super::moved_work::write_moved_rows;
use crate::attachments::BytesHere;
use crate::presets::{DEFAULT_AUTONOMY_LEVEL, count_memory_notes};
use crate::store::query_bot_by_id;
use crate::turn_machine::CONNECTOR_CARD_KIND;
use sigo_types::id::{BotId, ConversationId, ConversationItemId, EnvironmentId};

use crate::records::BotSummary;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sigo_store::StoreError;
use uuid::Uuid;

use crate::presets::truncate_preview;
use crate::store::sync_bot_task_counts_tx;

pub(super) fn short_hex_12() -> String {
    let hex = Uuid::new_v4().simple().to_string();
    hex[..12].to_owned()
}

pub(super) fn is_valid_uuid(raw: &str) -> bool {
    raw.len() == 36
        && [8, 13, 18, 23]
            .iter()
            .all(|&idx| raw.as_bytes().get(idx) == Some(&b'-'))
        && Uuid::parse_str(raw).is_ok()
}

pub(super) fn is_valid_sha256_hex(raw: &str) -> bool {
    raw.len() == 64 && raw.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn export_skills_bundle(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<SkillsMigrationBundle, StoreError> {
    let bindings = sigo_skills::export_migration_bindings(conn, bot_id)
        .map_err(|err| StoreError::Io(std::io::Error::other(err)))?
        .into_iter()
        .map(|(skill_ref, enabled)| SkillsMigrationBinding { skill_ref, enabled })
        .collect();
    Ok(SkillsMigrationBundle {
        format_version: 1,
        bundles: Vec::new(),
        bindings,
    })
}

pub(super) fn json_str<'a>(obj: &'a Value, key: &str, default: &'a str) -> &'a str {
    obj.get(key).and_then(Value::as_str).unwrap_or(default)
}

pub(super) fn json_i64(obj: &Value, key: &str, default: i64) -> i64 {
    obj.get(key).and_then(Value::as_i64).unwrap_or(default)
}

pub(super) fn json_opt_str<'a>(obj: &'a Value, key: &str) -> Option<&'a str> {
    obj.get(key).and_then(Value::as_str)
}

pub(super) fn json_opt_i64(obj: &Value, key: &str) -> Option<i64> {
    obj.get(key).and_then(Value::as_i64)
}

/// The Environment that a moved Bot arrives at.
fn migration_item_payload(item: &Value, kind: &str) -> Result<String, StoreError> {
    // Normalize legacy assistant_message with top-level `text` into `parts` shape.
    let normalized_item = if kind == "assistant_message" && item.get("parts").is_none() {
        let mut cloned = item.clone();
        if let Some(map) = cloned.as_object_mut() {
            let text = map
                .remove("text")
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default();
            map.insert(
                "parts".to_owned(),
                json!([{ "id": "reply", "kind": "text", "text": text }]),
            );
        }
        cloned
    } else {
        item.clone()
    };
    serde_json::to_string(&normalized_item).map_err(|e| StoreError::Io(std::io::Error::other(e)))
}

pub(super) struct ImportDestination<'a> {
    pub(super) bot_id: &'a BotId,
    pub(super) environment_id: &'a EnvironmentId,
    pub(super) environment_name: Option<&'a str>,
    pub(super) runtime: &'a str,
}

pub(super) fn import_bot_core_tx(
    tx: &Connection,
    destination: &ImportDestination<'_>,
    source_env_name: &str,
    core: &BotCoreMigrationData,
    webhook_secrets_needed: &[String],
    timestamp: i64,
) -> Result<BotSummary, StoreError> {
    let b = &core.bot;
    let bot_id = destination.bot_id;
    let dest_label = if destination.runtime == "cloud" {
        "cloud environment"
    } else {
        destination
            .environment_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("this computer")
    };

    let bytes_here = BytesHere::read(tx, bot_id)?;
    tx.execute(
        "DELETE FROM bot_task_attachments
         WHERE task_id IN (SELECT id FROM task_tasks WHERE assignee_bot = ?1)
            OR attachment_id IN (SELECT id FROM bot_attachments WHERE bot_id = ?1)",
        [bot_id.as_str()],
    )?;
    tx.execute(
        "DELETE FROM task_tasks WHERE assignee_bot = ?1",
        params![bot_id.as_str()],
    )?;
    tx.execute(
        "DELETE FROM bot_bots WHERE id = ?1",
        params![bot_id.as_str()],
    )?;

    let raw_status = json_str(b, "status", "active");
    let effective_status = if raw_status == "quota_exhausted" {
        "active"
    } else {
        raw_status
    };
    let avatar_seed = b
        .get("avatar")
        .and_then(|a| a.get("seed"))
        .and_then(Value::as_i64)
        .unwrap_or(1);
    let avatar_tone = b
        .get("avatar")
        .and_then(|a| a.get("tone"))
        .and_then(Value::as_i64)
        .unwrap_or(1);
    let guardrails = b.get("guardrails").cloned().unwrap_or_else(|| json!([]));
    let autonomy_level = json_str(b, "autonomyLevel", DEFAULT_AUTONOMY_LEVEL);
    let last_activity_at = json_i64(b, "lastActivityAt", timestamp).max(timestamp);

    tx.execute(
        "INSERT INTO bot_bots (
            id, environment_id, name, preset, avatar_seed, avatar_tone,
            responsibility, runtime, agent_driver, status,
            created_at, updated_at, last_activity_at, needs_you_count, in_progress_count,
            paused_at, soul_updated_at, soul_updated_by,
            memory_updated_at, memory_updated_by, memory_note_count,
            autonomy_level, guardrails_json
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6,
            ?7, ?8, ?9, ?10,
            ?11, ?12, ?13, ?14, ?15,
            ?16, ?17, ?18,
            ?19, ?20, ?21,
            ?22, ?23
         )",
        params![
            bot_id.as_str(),
            destination.environment_id.as_str(),
            json_str(b, "name", "Bot"),
            json_str(b, "preset", "blank"),
            avatar_seed,
            avatar_tone,
            json_str(b, "responsibility", ""),
            destination.runtime,
            json_str(b, "agentDriver", "claude-code"),
            effective_status,
            json_i64(b, "createdAt", timestamp),
            timestamp,
            last_activity_at,
            json_i64(b, "needsYouCount", 0),
            json_i64(b, "inProgressCount", 0),
            json_opt_i64(b, "pausedAt"),
            json_i64(b, "soulUpdatedAt", timestamp),
            json_str(b, "soulUpdatedBy", "user"),
            json_i64(b, "memoryUpdatedAt", timestamp),
            json_str(b, "memoryUpdatedBy", "user"),
            count_memory_notes(&core.memory),
            autonomy_level,
            guardrails.to_string(),
        ],
    )?;

    crate::memory::insert_changes(tx, bot_id, &core.memory_changes)?;

    if let Some(owner) = b.get("ownerConversationId").and_then(Value::as_str) {
        tx.execute(
            "UPDATE bot_conversations SET id = ?1 WHERE bot_id = ?2 AND scope = 'main'",
            [owner, bot_id.as_str()],
        )?;
    }
    let max_seq = import_bot_history(tx, bot_id, core, &bytes_here, timestamp)?;

    // Append migration activity receipt item matching TS `bot-service-migration.ts`.
    let migration_line = format!("Migrated from {source_env_name} to {dest_label}");
    let migrated_turn_id: sigo_types::id::TurnId = format!("turn_mig_{}", &short_hex_12()[..10])
        .parse()
        .map_err(std::io::Error::other)?;
    let item_id: ConversationItemId = format!("item_{}", short_hex_12())
        .parse()
        .map_err(std::io::Error::other)?;
    let next_seq = max_seq + 1;
    let receipt_entry = |summary: &str| {
        json!({
            "kind": "migration_receipt",
            "id": format!("mig_{}", short_hex_12()),
            "summary": summary,
            "sourceEnvironmentName": source_env_name,
            "targetEnvironmentName": dest_label,
            "createdAt": timestamp,
        })
    };
    let mut entries = vec![receipt_entry(&migration_line)];
    entries.extend(webhook_secrets_needed.iter().map(|routine| {
        receipt_entry(&format!(
            "Enter the webhook secret of {routine} again. Its deliveries are rejected until then."
        ))
    }));
    let receipt_payload = json!({
        "kind": "activity_summary",
        "id": item_id,
        "botId": bot_id,
        "seq": next_seq,
        "turnId": migrated_turn_id,
        "label": migration_line,
        "durationMs": 0,
        "entries": entries,
        "createdAt": timestamp,
    });
    let receipt_json = serde_json::to_string(&receipt_payload)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    tx.execute(
        "INSERT INTO bot_conversation_items (bot_id, conversation_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, (SELECT id FROM bot_conversations WHERE bot_id = ?1 AND scope = 'main'), ?2, ?3, 'activity_summary', ?4, ?5, ?6)",
        params![
            bot_id.as_str(),
            next_seq,
            item_id.as_str(),
            migrated_turn_id.as_str(),
            receipt_json,
            timestamp
        ],
    )?;
    let preview = truncate_preview(&migration_line, 160);
    tx.execute(
        "UPDATE bot_conversations
         SET last_message_seq = ?1, last_message_preview = ?2, read_seq = ?3,
             last_activity_at = ?5
         WHERE bot_id = ?4 AND scope = 'main'",
        params![
            next_seq,
            preview,
            json_i64(b, "readSeq", 0),
            bot_id.as_str(),
            timestamp
        ],
    )?;

    sync_bot_task_counts_tx(tx, bot_id)?;
    query_bot_by_id(tx, bot_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("Imported bot could not be reloaded")))
}

fn import_bot_history(
    tx: &Connection,
    bot_id: &BotId,
    core: &BotCoreMigrationData,
    bytes_here: &BytesHere,
    timestamp: i64,
) -> Result<i64, StoreError> {
    let b = &core.bot;
    let owner = crate::store::main_conversation(tx, bot_id)?;
    let mut max_seq: i64 = json_i64(b, "lastMessageSeq", 0);
    for item in &core.items {
        let seq = json_i64(item, "seq", 0);
        if seq > max_seq {
            max_seq = seq;
        }
        insert_history_item(tx, bot_id, &owner, item, timestamp)?;
    }

    for outside in &core.outside_conversations {
        let last_seq = outside
            .items
            .iter()
            .map(|item| json_i64(item, "seq", 0))
            .max()
            .unwrap_or(0);
        tx.execute(
            "INSERT INTO bot_conversations (id, bot_id, kind, access_level, title, source_label,
                last_activity_at, ended, read_seq, last_message_seq)
             VALUES (?1, ?2, 'outside', ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                outside.id.as_str(),
                bot_id.as_str(),
                outside.access_level,
                outside.title,
                outside.source_label,
                outside.last_activity_at,
                outside.ended,
                outside.read_seq,
                last_seq
            ],
        )?;
        for item in &outside.items {
            insert_history_item(tx, bot_id, &outside.id, item, timestamp)?;
        }
        insert_context(
            tx,
            bot_id,
            &outside.id,
            &outside.context,
            last_seq,
            timestamp,
        )?;
    }

    for history in &core.routine_hits {
        let Some(thread) = &history.conversation else {
            continue;
        };
        let id = &history.hit.conversation_id;
        let seq = thread
            .items
            .last()
            .map_or(0, |item| json_i64(item, "seq", 0));
        tx.execute(
            "INSERT INTO bot_conversations (id,bot_id,kind,scope,routine_context,webhook_verified,
             last_activity_at,read_seq,last_message_seq,last_message_preview)
             VALUES (?1,?2,'owner','routine',?3,?4,?5,?6,?7,?8)",
            params![
                id.as_str(),
                bot_id.as_str(),
                thread.routine_context,
                thread.webhook_verified,
                thread.last_activity_at,
                thread.read_seq,
                seq,
                thread.last_message_preview
            ],
        )?;
        for item in &thread.items {
            insert_history_item(tx, bot_id, id, item, timestamp)?;
        }
        insert_context(tx, bot_id, id, &thread.context, seq, timestamp)?;
    }

    for side in &core.side_conversations {
        let last_seq = side.restore(tx, bot_id)?;
        for item in &side.items {
            insert_history_item(tx, bot_id, &side.id, item, timestamp)?;
        }
        insert_context(tx, bot_id, &side.id, &side.context, last_seq, timestamp)?;
    }

    for conversation in &core.task_conversations {
        let last_seq = conversation.restore(tx, bot_id)?;
        for item in &conversation.items {
            insert_history_item(tx, bot_id, &conversation.id, item, timestamp)?;
        }
        let context = &conversation.context;
        insert_context(tx, bot_id, &conversation.id, context, last_seq, timestamp)?;
    }

    for card in &core.decision_cards {
        let card_id = json_str(card, "id", "");
        let mut payload = card
            .get("payload")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        let intent = if payload.get("proposal").is_some() {
            crate::turns::taint::compute_intent_hash(&payload)
        } else {
            format!("migrated:{card_id}")
        };
        for key in ["origin", "turnId"] {
            if let Some(value) = card.get(key) {
                payload
                    .as_object_mut()
                    .ok_or(rusqlite::Error::InvalidQuery)?
                    .insert(key.to_owned(), value.clone());
            }
        }
        let payload_json = payload.to_string();
        let answer_json = card
            .get("answer")
            .filter(|v| !v.is_null())
            .and_then(|v| serde_json::to_string(v).ok());
        let (kind, status) = (
            json_str(card, "kind", "question"),
            json_str(card, "status", "pending"),
        );
        // The turn that waits for a connection stays behind, so nothing would go on after it.
        let left_behind = kind == CONNECTOR_CARD_KIND && status == "pending";
        tx.execute(
            "INSERT INTO bot_decision_cards (
                id, scope_id, conversation_id, kind, intent_hash, status, version,
                payload_json, answer_json, answered_by, superseded_by, stale_reason,
                created_at, updated_at, expires_at, settled_at
             ) VALUES (?1, ?2, ?15, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10, ?11, ?12, ?13, ?14)",
            params![
                card_id,
                bot_id.as_str(),
                kind,
                intent,
                if left_behind { "superseded" } else { status },
                json_i64(card, "version", 1),
                payload_json,
                answer_json,
                json_opt_str(card, "answeredBy"),
                if left_behind {
                    Some("The Bot moved to another computer. Ask it again.")
                } else {
                    json_opt_str(card, "staleReason")
                },
                json_i64(card, "createdAt", timestamp),
                json_i64(card, "updatedAt", timestamp),
                json_opt_i64(card, "expiresAt"),
                if left_behind {
                    Some(timestamp)
                } else {
                    json_opt_i64(card, "settledAt")
                },
                json_str(card, "conversationId", owner.as_str()),
            ],
        )?;
    }

    for attachment in &core.attachments {
        attachment.restore(tx, bot_id, bytes_here)?;
    }
    for summary in &core.tool_summaries {
        summary.restore(tx, bot_id)?;
    }
    write_moved_rows(tx, bot_id, &core.work, timestamp)?;
    insert_context(tx, bot_id, &owner, &core.context, max_seq, timestamp)?;
    Ok(max_seq)
}

fn insert_history_item(
    tx: &Connection,
    bot_id: &BotId,
    conversation_id: &ConversationId,
    item: &Value,
    timestamp: i64,
) -> Result<(), StoreError> {
    let kind = json_str(item, "kind", "system_notice");
    tx.execute(
        "INSERT INTO bot_conversation_items (bot_id, conversation_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![bot_id.as_str(), conversation_id.as_str(), json_i64(item, "seq", 0), json_str(item, "id", ""),
            kind, json_opt_str(item, "turnId"), migration_item_payload(item, kind)?,
            json_i64(item, "createdAt", timestamp)],
    )?;
    Ok(())
}

fn insert_context(
    tx: &Connection,
    bot_id: &BotId,
    conversation_id: &ConversationId,
    context: &ContextMigrationData,
    max_seq: i64,
    timestamp: i64,
) -> Result<(), StoreError> {
    let constraints_json = serde_json::to_string(&context.constraints)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    tx.execute(
        "INSERT INTO bot_compaction_mirror (
            bot_id, conversation_id, compaction_epoch, summary, constraints_json,
            compacted_through_seq, tainted, updated_at
         ) VALUES (?1, ?7, 0, ?2, ?3, ?4, ?5, ?6)",
        params![
            bot_id.as_str(),
            context.summary,
            constraints_json,
            // A position after the last item would hide the messages that follow.
            i64::from(context.compacted_through_seq).min(max_seq),
            i32::from(context.tainted),
            timestamp,
            conversation_id.as_str()
        ],
    )?;

    Ok(())
}

pub(super) fn import_skills_tx(
    tx: &Connection,
    bot_id: &BotId,
    skills: &SkillsMigrationBundle,
    timestamp: i64,
) -> Result<u32, StoreError> {
    let bindings: Vec<(String, bool)> = skills
        .bindings
        .iter()
        .map(|binding| (binding.skill_ref.clone(), binding.enabled))
        .collect();
    sigo_skills::import_migration_bindings(tx, bot_id, &bindings, timestamp)
        .map_err(|err| StoreError::Io(std::io::Error::other(err)))
}
