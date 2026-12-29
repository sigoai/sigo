//! E2E-encrypted Bot migration export/import with atomic SQLite transaction and
//! destination X25519 webhook ingress key rotation (ADR-0030, ADR-0072, SIGO-867).
use sigo_types::id::{
    BotId, ConversationId, EnvironmentId, IdError, MigrationId, RoutineId, TaskId,
};

use std::collections::HashMap;
use std::sync::Arc;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::secret::SecretString;
use sigo_types::time::UnixMs;
use thiserror::Error;
use uuid::Uuid;

use crate::bots_service::BotsServiceState;

use super::migration_helpers::{
    ImportDestination, export_skills_bundle, import_bot_core_tx, import_skills_tx,
};
use super::moved_work::{MovedRows, WorkUnderWay, read_moved_rows};
use crate::attempts::AttemptsError;
use crate::earlier_tasks::soul_without_time_limit;
use crate::records::BotSummary;
use crate::snapshots::crypto::{
    SnapshotCryptoError, bot_migration_bundle_aad, decrypt_e2e_json, encrypt_e2e_json,
    generate_snapshot_key, sha256_hex_str,
};
use crate::turns::compaction::ConstraintLedgerEntry;
use crate::turns::store::{context_tainted_conn, query_compaction_mirror};
use crate::turns::{bot_item_to_json, bot_summary_to_json};
use sigo_routines::{
    BotRoutinesMigrationBundle, PreparedWebhookKeys, RepointedWebhookRoute, RoutineCryptoError,
    RoutineMigrationEntry, RoutineTrigger, WebhookRouteMigrationRecord,
    generate_webhook_crypto_material,
};

/// Version 2 leaves the webhook secrets behind and says what the model context holds (SIGO-1265,
/// SIGO-1230). Version 3 carries Local Tasks with their Attempts in place of the work from before
/// ADR-0103. Version 4 has no own-write switch in a connector grant and names the kinds of a
/// connection anew (SIGO-1354). Version 5 records message and answer sources (SIGO-1388).
/// Version 6 carries each Outside conversation and its checkpoint (ADR-0105).
/// Version 7 carries Task proposals, origin and pending lines.
/// Version 8 carries the Telegram account, pairing and delivery records without credentials.
/// Version 9 includes group admissions, routing, and queued group replies.
/// Version 10 carries an account on each chat app (ADR-0119).
/// Version 11 pairs each Routine hit with its private conversation (ADR-0122).
/// Version 12 carries the Side conversations (ADR-0116).
/// Version 13 carries the topics of the owner's direct chat in a chat app: which conversation each
/// one is, where a reply goes, and which conversation every delivered part came from (ADR-0116).
const BUNDLE_VERSION: u32 = 13;
const WITH_LOCAL_TASKS: u32 = 3;
const WITH_CHAT_ACCOUNTS: u32 = 8;
const WITH_SIDE_CONVERSATIONS: u32 = 12;

#[derive(Debug, Error)]
pub(super) enum MigrationError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: IdError,
    },
    #[error("Bot not found.")]
    BotNotFound,
    #[error("Migration ciphertext hash mismatch.")]
    HashMismatch,
    #[error("Failed to decrypt migration bundle.")]
    Decryption(#[source] SnapshotCryptoError),
    #[error("Invalid migration bundle payload.")]
    InvalidBundle(#[source] serde_json::Error),
    #[error("Migration bundle version or botId mismatch.")]
    BundleMismatch,
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Document(#[from] std::io::Error),
    #[error("{0}")]
    RoutineRead(#[source] DomainError),
    #[error("{0}")]
    Crypto(#[from] SnapshotCryptoError),
    #[error("{0}")]
    WebhookCrypto(#[from] RoutineCryptoError),
    #[error("{0}")]
    LocalTasks(#[from] AttemptsError),
    #[error("{0}")]
    Blocked(#[from] DomainError),
}

impl IntoDomainError for MigrationError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::Blocked(err) => return err,
            Self::LocalTasks(err) => return err.into_domain_error(),
            Self::Crypto(err) => return err.into_domain_error(),
            Self::WebhookCrypto(err) => return err.into_domain_error(),
            Self::Invalid(_) | Self::InvalidId { .. } => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::BotNotFound => (ErrorKind::NotFound, codes::BOT_NOT_FOUND),
            Self::HashMismatch => (ErrorKind::InvalidArgument, codes::HASH_MISMATCH),
            Self::Decryption(_) => (ErrorKind::InvalidArgument, codes::DECRYPTION_FAILED),
            Self::InvalidBundle(_) | Self::BundleMismatch => {
                (ErrorKind::InvalidArgument, codes::INVALID_BUNDLE)
            }
            Self::Store(_) | Self::Document(_) | Self::RoutineRead(_) => (ErrorKind::Internal, ""),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

pub(super) enum ActiveTaskMode {
    Wait,
    Interrupt,
    CheckOnly,
}

pub(super) struct ExportMigration {
    pub bot_id: BotId,
    pub target_environment_id: EnvironmentId,
    pub mode: ActiveTaskMode,
    pub migration_id: Option<MigrationId>,
    pub encryption_key: Option<SecretString>,
}

pub(super) enum ExportResult {
    ActiveTasks(WorkUnderWay),
    Ready {
        migration_id: MigrationId,
        bot_id: BotId,
        source_environment_id: EnvironmentId,
        source_environment_name: String,
        ciphertext: String,
        content_hash: String,
        key: SecretString,
        interrupted_task_ids: Vec<TaskId>,
        pending_acceptance_preserved_count: u32,
    },
}

pub(super) struct ImportMigration {
    pub migration_id: MigrationId,
    pub bot_id: BotId,
    pub source_environment_id: EnvironmentId,
    pub target_runtime: String,
    pub ciphertext: String,
    pub content_hash: String,
    pub key: SecretString,
}

#[derive(Debug)]
pub(super) struct ImportResult {
    pub bot: BotSummary,
    pub webhook_routes_to_repoint: Vec<RepointedWebhookRoute>,
    pub imported_skills_count: u32,
    pub imported_routines_count: u32,
    pub imported_tasks_count: u32,
}

pub use sigo_connectors::ConnectorMigrationGrant as BotMigrationGrantRecord;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsMigrationBinding {
    pub skill_ref: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsMigrationBundle {
    pub format_version: u32,
    #[serde(default)]
    pub bundles: Vec<Value>,
    #[serde(default)]
    pub bindings: Vec<SkillsMigrationBinding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotCoreMigrationData {
    pub bot: Value,
    pub soul: String,
    pub memory: String,
    #[serde(default)]
    pub items: Vec<Value>,
    #[serde(default)]
    pub decision_cards: Vec<Value>,
    #[serde(default)]
    pub outside_conversations: Option<Vec<OutsideMigrationData>>,
    pub routine_hits: Option<Vec<super::moved_routines::RoutineHistory>>,
    pub routine_deliveries: Option<Vec<sigo_routines::MovedDelivery>>,
    /// Since version 12.
    pub side_conversations: Option<Vec<super::moved_side::SideMigrationData>>,
    /// Since version 3.
    #[serde(default)]
    pub work: Option<MovedRows>,
    /// Up to version 2, like the next two.
    #[serde(default, skip_serializing)]
    pub tasks: Vec<Value>,
    #[serde(default, skip_serializing)]
    pub delegated_answers: Vec<Value>,
    #[serde(default, skip_serializing)]
    pub proofs: Vec<Value>,
    /// A bundle of version 1 has none.
    #[serde(default)]
    pub context: Option<ContextMigrationData>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutsideMigrationData {
    pub id: ConversationId,
    pub title: String,
    pub source_label: String,
    pub access_level: String,
    pub ended: bool,
    pub last_activity_at: i64,
    pub read_seq: u32,
    pub items: Vec<Value>,
    pub context: ContextMigrationData,
}

impl OutsideMigrationData {
    fn read_all(conn: &Connection, bot: &BotId) -> Result<Vec<Self>, StoreError> {
        crate::store::query_outside_conversations(conn, bot)?
            .into_iter()
            .map(|outside| {
                let (access_level, read_seq) = conn.query_row(
                    "SELECT access_level, read_seq FROM bot_conversations WHERE id = ?1",
                    [outside.id.as_str()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                let items = crate::store::query_items_by_conversation(conn, &outside.id)?;
                let context = ContextMigrationData::read(conn, &outside.id, true)?;
                Ok(Self {
                    id: outside.id,
                    title: outside.title,
                    source_label: outside.source_label,
                    ended: outside.ended,
                    last_activity_at: outside.last_activity_at,
                    access_level,
                    read_seq,
                    items: items.iter().map(bot_item_to_json).collect(),
                    context,
                })
            })
            .collect()
    }
}

/// What the model context holds of the conversation: `summary` and `constraints` in place of the
/// items up to `compacted_through_seq`, and every item after it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMigrationData {
    pub compacted_through_seq: u32,
    pub summary: String,
    pub constraints: Vec<ConstraintLedgerEntry>,
    /// Whether it holds untrusted content. The turns that read it stay behind.
    pub tainted: bool,
}

impl ContextMigrationData {
    /// Nobody knows what the Bot forgot, so all of the conversation counts, as tainted.
    pub(super) fn unknown() -> Self {
        Self {
            compacted_through_seq: 0,
            summary: String::new(),
            constraints: Vec::new(),
            tainted: true,
        }
    }

    pub(super) fn read(
        conn: &Connection,
        conversation: &ConversationId,
        tainted: bool,
    ) -> Result<Self, StoreError> {
        let checkpoint = query_compaction_mirror(conn, conversation)?;
        let (compacted_through_seq, summary, constraints) =
            checkpoint.map_or_else(Default::default, |checkpoint| {
                (
                    checkpoint.compacted_through_seq,
                    checkpoint.summary,
                    checkpoint.constraints,
                )
            });
        Ok(Self {
            compacted_through_seq,
            summary,
            constraints,
            tainted,
        })
    }
}

/// Complete E2E-encrypted Bot migration bundle matching `botMigrationBundleSchema` in TS.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotMigrationBundle {
    pub version: u32,
    pub source_environment_id: EnvironmentId,
    pub source_environment_name: String,
    pub exported_at: i64,
    pub core: BotCoreMigrationData,
    pub skills: SkillsMigrationBundle,
    pub routines: BotRoutinesMigrationBundle,
    #[serde(default)]
    pub connector_grants: Vec<BotMigrationGrantRecord>,
    pub extensions: Option<Value>,
}

pub(super) fn require_migration_available(bots: &BotsServiceState) -> Result<(), MigrationError> {
    match &bots.migration_blocked {
        Some(reason) => Err(MigrationError::Blocked(reason.clone())),
        None => Ok(()),
    }
}

/// Builds a complete plaintext [`BotMigrationBundle`] for `bot_id` (used both by explicit
/// `ExportMigration` RPC and by background `migration-snapshot` publishing).
pub(super) async fn build_migration_bundle(
    bots: &BotsServiceState,
    bot_id: &BotId,
    exported_at: i64,
) -> Result<Option<BotMigrationBundle>, MigrationError> {
    require_migration_available(bots)?;
    let Some(bot) = bots.core.bot_store.get_bot(bot_id).await? else {
        return Ok(None);
    };

    let soul = bots
        .core
        .files
        .read_document(bot_id, "soul")
        .await?
        .unwrap_or_default();
    let memory = bots
        .core
        .files
        .read_document(bot_id, "memory")
        .await?
        .unwrap_or_default();

    bots.local_tasks()?;

    let bid = bot_id.to_owned();
    let migration = bots.migration.clone();
    let has_routines = bots.routines.is_some();
    let (core, skills, connector_grants, extensions) = bots
        .core
        .store
        .sqlite()
        .read_async(move |conn| {
            // Read the cards, hits and transcripts at the same SQLite revision.
            let tx = conn.unchecked_transaction()?;
            let conn = &*tx;
            let owner = crate::store::main_conversation(conn, &bid)?;
            let items = crate::store::query_items_by_conversation(conn, &owner)?;
            let cards = crate::turns::store::query_bot_cards(conn, &bid)?;
            let work = read_moved_rows(conn, &bid)?;
            let skills = export_skills_bundle(conn, &bid)?;
            let grants = sigo_connectors::ConnectorsServiceState::export_bot_grants(conn, &bid)?;
            let context =
                ContextMigrationData::read(conn, &owner, context_tainted_conn(conn, &bid)?)?;
            let outside = OutsideMigrationData::read_all(conn, &bid)?;
            let sides = super::moved_side::SideMigrationData::read_all(conn, &bid)?;
            let extensions = match migration {
                Some(port) => port.export(conn, &bid)?,
                None => None,
            };
            let (hits, deliveries) = if has_routines {
                (
                    super::moved_routines::RoutineHistory::read_all(conn, &bid)?,
                    sigo_routines::MovedDelivery::read_all(conn, &bid)?,
                )
            } else {
                (Vec::new(), Vec::new())
            };
            let core = BotCoreMigrationData {
                bot: bot_summary_to_json(&bot),
                soul,
                memory,
                items: items.iter().map(bot_item_to_json).collect(),
                decision_cards: cards
                    .iter()
                    .map(serde_json::to_value)
                    .collect::<Result<_, _>>()
                    .map_err(std::io::Error::other)?,
                work: Some(work),
                tasks: Vec::new(),
                delegated_answers: Vec::new(),
                proofs: Vec::new(),
                context: Some(context),
                outside_conversations: Some(outside),
                routine_hits: Some(hits),
                routine_deliveries: Some(deliveries),
                side_conversations: Some(sides),
            };
            Ok((core, skills, grants, extensions))
        })
        .await?;

    let (notifications_muted, routine_entries) = if let Some(routines) = bots.routines.as_ref() {
        let routine_rows = routines
            .list_routines_for_bot(bot_id)
            .await
            .map_err(MigrationError::RoutineRead)?;
        let notifications_muted = routines
            .is_bot_routine_muted(bot_id)
            .await
            .map_err(MigrationError::RoutineRead)?;
        let mut routine_entries = Vec::with_capacity(routine_rows.len());
        for rtn in routine_rows {
            let webhook_route = if matches!(rtn.trigger, RoutineTrigger::Webhook(_)) {
                routines
                    .webhook_endpoint_for_routine(&rtn.id)
                    .await
                    .map_err(MigrationError::RoutineRead)?
                    .map(|ep| WebhookRouteMigrationRecord {
                        route_id: ep.route_id,
                        token_hash: ep.token_hash,
                        url_origin: ep.url_origin,
                        hmac_header: ep.hmac_header,
                        hmac_algorithm: if ep.hmac_algorithm.is_empty() {
                            "sha256".to_owned()
                        } else {
                            ep.hmac_algorithm
                        },
                        hmac_secret: None,
                    })
            } else {
                None
            };
            routine_entries.push(RoutineMigrationEntry {
                id: rtn.id,
                name: rtn.name,
                instructions: rtn.instructions,
                trigger: rtn.trigger.migration_json(),
                enabled: rtn.enabled,
                cooldown_ms: rtn.cooldown_ms,
                webhook_route,
            });
        }
        (notifications_muted, routine_entries)
    } else {
        (false, Vec::new())
    };

    let source_environment_name = bots
        .environment_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("This computer")
        .to_owned();

    Ok(Some(BotMigrationBundle {
        version: BUNDLE_VERSION,
        source_environment_id: bots.environment_id.clone(),
        source_environment_name,
        exported_at,
        core,
        skills,
        routines: BotRoutinesMigrationBundle {
            version: 1,
            bot_id: bot_id.clone(),
            notifications_muted,
            routines: routine_entries,
        },
        connector_grants,
        extensions,
    }))
}

pub(super) async fn export_bot_migration(
    bots: &Arc<BotsServiceState>,
    req: ExportMigration,
) -> Result<ExportResult, MigrationError> {
    let bot_id = req.bot_id;
    if bots.core.bot_store.get_bot(&bot_id).await?.is_none() {
        return Err(MigrationError::BotNotFound);
    }

    let work = bots.local_tasks()?;
    let mut waiting = work.under_way(&bot_id).await?;
    let mut interrupted_task_ids = Vec::new();
    let turns = bots.turns.turn_store();
    if !waiting.active.is_empty()
        || bots.turns.is_bot_busy(&bot_id)
        || turns.has_unfinished_turns(&bot_id).await?
    {
        match req.mode {
            ActiveTaskMode::CheckOnly => return Ok(ExportResult::ActiveTasks(waiting)),
            ActiveTaskMode::Wait => {
                bots.turns.wait_for_turn_idle(&bot_id).await;
                waiting = work.under_way(&bot_id).await?;
                if !waiting.active.is_empty() || turns.has_unfinished_turns(&bot_id).await? {
                    return Ok(ExportResult::ActiveTasks(waiting));
                }
            }
            ActiveTaskMode::Interrupt => {
                for turn in turns.waiting_turns(&bot_id).await? {
                    turns
                        .settle_turn_aborted(&bot_id, &turn, "", &[], 0, bots.core.now_ms())
                        .await?;
                }
                bots.turns.cancel_active_turn_for_migration(&bot_id).await;
                if turns.has_unfinished_turns(&bot_id).await? {
                    return Ok(ExportResult::ActiveTasks(waiting));
                }
                interrupted_task_ids = work.interrupt(&bot_id).await?;
                waiting = work.under_way(&bot_id).await?;
            }
        }
    }
    let pending_acceptance_preserved_count = waiting.for_owner;

    let exported_at = bots.core.now_ms();

    let bundle = build_migration_bundle(bots, &bot_id, exported_at)
        .await?
        .ok_or(MigrationError::BotNotFound)?;
    let migration_id = match req.migration_id {
        Some(id) => id,
        None => Uuid::new_v4()
            .to_string()
            .parse()
            .map_err(|source| MigrationError::InvalidId {
                message: "Invalid migrationId.",
                source,
            })?,
    };
    let key = match req.encryption_key {
        Some(key) => key,
        None => generate_snapshot_key()?.key_base64_url,
    };
    let aad = bot_migration_bundle_aad(
        &migration_id,
        &bots.environment_id,
        &req.target_environment_id,
        &bot_id,
    );
    let ciphertext = encrypt_e2e_json(key.expose_secret(), &aad, &bundle)?;
    let content_hash = sha256_hex_str(&ciphertext);

    Ok(ExportResult::Ready {
        migration_id,
        bot_id,
        source_environment_id: bots.environment_id.clone(),
        source_environment_name: bundle.source_environment_name,
        ciphertext,
        content_hash,
        key,
        interrupted_task_ids,
        pending_acceptance_preserved_count,
    })
}

fn valid_outside_speaker(item: &Value, source_label: &str) -> bool {
    if item.get("kind").and_then(Value::as_str) != Some("user_message") {
        return true;
    }
    let Some(speaker) = item.get("speaker").and_then(Value::as_str) else {
        return false;
    };
    matches!(
        item.get("source").cloned().and_then(|source| serde_json::from_value(source).ok()),
        Some(crate::MessageSource::Untrusted { label })
            if label == source_label && label.encode_utf16().count() <= 160
    ) && !speaker.trim().is_empty()
}

fn validate_conversations(bundle: &BotMigrationBundle, bot: &BotId) -> Result<(), MigrationError> {
    let core = &bundle.core;
    let Some(outside) = &core.outside_conversations else {
        return Err(MigrationError::BundleMismatch);
    };
    let owner: ConversationId = core
        .bot
        .get("ownerConversationId")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok())
        .ok_or(MigrationError::BundleMismatch)?;
    let mut ids = std::collections::HashSet::from([owner.clone()]);
    let belongs = |item: &Value, id: &ConversationId| {
        item["botId"].as_str() == Some(bot.as_str())
            && item["conversationId"].as_str() == Some(id.as_str())
    };
    if core.context.is_none() || core.items.iter().any(|item| !belongs(item, &owner)) {
        return Err(MigrationError::BundleMismatch);
    }
    for conversation in outside {
        if !ids.insert(conversation.id.clone())
            || !conversation.context.tainted
            || !matches!(conversation.access_level.as_str(), "answer_only" | "read")
            || conversation.title.trim().is_empty()
            || conversation.source_label.trim().is_empty()
            || conversation.items.iter().any(|item| {
                !belongs(item, &conversation.id)
                    || !valid_outside_speaker(item, &conversation.source_label)
            })
        {
            return Err(MigrationError::BundleMismatch);
        }
    }
    super::moved_routines::validate(bundle, bot, &mut ids)?;
    super::moved_side::validate(bundle, bot, &mut ids)?;
    for card in &core.decision_cards {
        let is_proposal = card["payload"].get("proposal").is_some();
        let origin = &card["origin"];
        if is_proposal
            && (card["kind"] != "question"
                || card
                    .pointer("/payload/title")
                    .and_then(Value::as_str)
                    .and_then(crate::turns::proposal_title)
                    .is_none()
                || card
                    .pointer("/payload/answerableOn")
                    .and_then(Value::as_str)
                    != Some("trusted_device")
                || card
                    .pointer("/payload/allowFreeText")
                    .and_then(Value::as_bool)
                    != Some(false)
                || card["conversationId"] != origin["conversationId"]
                || card["conversationId"] == owner.as_str())
        {
            return Err(MigrationError::BundleMismatch);
        }
        if !origin.is_null()
            && !super::moved_routines::unsigned_origin(bundle, card, is_proposal)
            && !outside.iter().any(|conversation| {
                origin["conversationId"] == conversation.id.as_str()
                    && origin["title"] == conversation.title
                    && origin["sourceLabel"] == conversation.source_label
                    && conversation.items.iter().any(|item| {
                        item["kind"] == "user_message"
                            && item["speaker"] == origin["speaker"]
                            && (!is_proposal || item["turnId"] == card["turnId"])
                    })
            })
        {
            return Err(MigrationError::BundleMismatch);
        }
    }
    if core
        .decision_cards
        .iter()
        .any(|card| !ids.iter().any(|id| belongs(card, id)))
    {
        return Err(MigrationError::BundleMismatch);
    }
    Ok(())
}

pub(super) async fn import_bot_migration(
    bots: &Arc<BotsServiceState>,
    req: ImportMigration,
) -> Result<ImportResult, MigrationError> {
    let bot_id = req.bot_id;
    if sha256_hex_str(&req.ciphertext) != req.content_hash {
        return Err(MigrationError::HashMismatch);
    }
    let aad = bot_migration_bundle_aad(
        &req.migration_id,
        &req.source_environment_id,
        &bots.environment_id,
        &bot_id,
    );
    let decrypted = decrypt_e2e_json(req.key.expose_secret(), &aad, &req.ciphertext)
        .map_err(MigrationError::Decryption)?;
    let mut bundle: BotMigrationBundle =
        serde_json::from_value(decrypted).map_err(MigrationError::InvalidBundle)?;
    let bundle_bot_id = bundle.core.bot.get("id").and_then(Value::as_str);
    if !(1..=BUNDLE_VERSION).contains(&bundle.version)
        || (bundle.extensions.is_some()
            && (bots.migration.is_none() || bundle.version < WITH_CHAT_ACCOUNTS))
        || bundle_bot_id != Some(bot_id.as_str())
        || bundle.routines.bot_id != bot_id
        || (bundle.version >= 11) != bundle.core.routine_hits.is_some()
        || (bundle.version >= 11) != bundle.core.routine_deliveries.is_some()
        || bundle
            .core
            .routine_deliveries
            .iter()
            .flatten()
            .any(|delivery| bots.routines.is_none() || !delivery.belongs_to(&bundle.routines))
        || (bots.routines.is_none()
            && bundle
                .core
                .routine_hits
                .as_ref()
                .is_some_and(|hits| !hits.is_empty()))
        || (bundle.version >= WITH_LOCAL_TASKS) != bundle.core.work.is_some()
        || (bundle.version >= 6) != bundle.core.outside_conversations.is_some()
        || (bundle.version >= WITH_SIDE_CONVERSATIONS) != bundle.core.side_conversations.is_some()
    {
        return Err(MigrationError::BundleMismatch);
    }

    // A bundle written before scopes only had Main and Outside conversations.
    if bundle
        .core
        .bot
        .get("ownerConversationScope")
        .is_some_and(|scope| scope != "main")
    {
        return Err(MigrationError::BundleMismatch);
    }
    if bundle.version >= 6 {
        validate_conversations(&bundle, &bot_id)?;
    }
    // Older bundles did not carry the provenance of individual messages. Missing provenance
    // cannot be attributed to a Trusted device, so it cannot grant directory access.
    if bundle.version < 5 {
        for item in &mut bundle.core.items {
            if item.get("kind").and_then(Value::as_str) == Some("user_message")
                && let Some(fields) = item.as_object_mut()
                && !fields.contains_key("source")
            {
                let source = crate::MessageSource::Untrusted {
                    label: "External content".to_owned(),
                };
                fields.insert("source".to_owned(), serde_json::json!(source));
            }
        }
        for card in &mut bundle.core.decision_cards {
            if card.get("kind").and_then(Value::as_str) != Some("question") {
                continue;
            }
            let payload = card
                .as_object_mut()
                .ok_or(MigrationError::BundleMismatch)?
                .entry("payload")
                .or_insert_with(|| serde_json::json!({}));
            if payload.is_null() {
                *payload = serde_json::json!({});
            }
            let fields = payload
                .as_object_mut()
                .ok_or(MigrationError::BundleMismatch)?;
            let access = if fields.get("taskId").is_none_or(Value::is_null) {
                crate::QuestionAccess::Typing
            } else {
                crate::QuestionAccess::TrustedDevice
            };
            fields.insert("answerableOn".to_owned(), serde_json::json!(access));
            if let Some(answer) = card.get_mut("answer").and_then(Value::as_object_mut) {
                answer.insert(
                    "source".to_owned(),
                    serde_json::json!(crate::MessageSource::Untrusted {
                        label: "External content".to_owned()
                    }),
                );
            }
        }
    }

    // Pre-generate fresh destination X25519 key pairs outside the SQLite transaction.
    let mut prepared_keys: HashMap<RoutineId, PreparedWebhookKeys> = HashMap::new();
    for entry in &bundle.routines.routines {
        if entry.webhook_route.is_some() {
            let mat = generate_webhook_crypto_material()?;
            prepared_keys.insert(
                entry.id.clone(),
                PreparedWebhookKeys {
                    ingress_public_key: mat.ingress_public_key,
                    ingress_private_key_pkcs8_b64: mat.ingress_private_key_pkcs8_b64,
                },
            );
        }
    }

    let soul = (bundle.version < WITH_LOCAL_TASKS)
        .then(|| soul_without_time_limit(&bundle.core.soul))
        .flatten();
    // Write Bot SOUL.md and MEMORY.md to disk first.
    bots.core
        .files
        .write_document(&bot_id, "soul", soul.as_ref().unwrap_or(&bundle.core.soul))
        .await?;
    bots.core
        .files
        .write_document(&bot_id, "memory", &bundle.core.memory)
        .await?;

    let env_id = bots.environment_id.clone();
    let env_name = bots.environment_name.clone();
    let routines_for_import = bots.routines.clone();
    let migration = bots.migration.clone();
    let sqlite = bots.core.bot_store.sqlite();
    let timestamp = bots.core.now_ms();
    let work = bots.local_tasks()?.clone();
    let imported_tasks = bundle
        .core
        .work
        .as_ref()
        .map_or(bundle.core.tasks.len(), |work| {
            work.get("task_tasks").map_or(0, Vec::len)
        });
    let imported_tasks_count = u32::try_from(imported_tasks).unwrap_or(u32::MAX);
    let imported_routines_count = u32::try_from(bundle.routines.routines.len()).unwrap_or(u32::MAX);
    let target_bot_id = bot_id.clone();
    let webhook_secrets_needed: Vec<String> = bundle
        .routines
        .routines
        .iter()
        .filter(|routine| routine.needs_webhook_secret())
        .map(|routine| routine.name.clone())
        .collect();

    let (imported_bot, webhook_routes_to_repoint, imported_skills_count) = sqlite
        .write_async(move |conn| {
            let tx = conn.transaction()?;
            let bot = import_bot_core_tx(
                &tx,
                &ImportDestination {
                    bot_id: &target_bot_id,
                    environment_id: &env_id,
                    environment_name: env_name.as_deref(),
                    runtime: &req.target_runtime,
                },
                &bundle.source_environment_name,
                &bundle.core,
                &webhook_secrets_needed,
                timestamp,
            )?;
            // Rows that cannot be read later must not arrive.
            work.read_all(&tx, &target_bot_id)?;
            let skills_count = import_skills_tx(&tx, &target_bot_id, &bundle.skills, timestamp)?;
            sigo_connectors::ConnectorsServiceState::import_bot_grants(
                &tx,
                &env_id,
                &target_bot_id,
                &bundle.connector_grants,
                UnixMs(timestamp),
            )?;
            if let Some(port) = migration {
                port.import(&tx, &target_bot_id, bundle.version, bundle.extensions)?;
            }
            let repoint_targets = match routines_for_import.as_ref() {
                Some(routines) => routines.import_migration_routines_tx(
                    &tx,
                    &env_id,
                    &target_bot_id,
                    &bundle.routines,
                    &prepared_keys,
                    timestamp,
                )?,
                None => Vec::new(),
            };
            for delivery in bundle.core.routine_deliveries.iter().flatten() {
                delivery.restore(&tx, &target_bot_id)?;
            }
            for history in bundle.core.routine_hits.iter().flatten() {
                history.hit.restore(&tx, timestamp)?;
            }
            tx.commit()?;
            Ok((bot, repoint_targets, skills_count))
        })
        .await?;

    if let Some(port) = &bots.migration {
        port.committed();
    }
    bots.turns.auto_assign_ready_coding_plan(&bot_id).await;
    bots.core.emit_bots_updated().await;
    if let Some(routines) = bots.routines.as_ref() {
        routines.refresh_next_wake().await;
    }

    Ok(ImportResult {
        bot: imported_bot,
        webhook_routes_to_repoint,
        imported_skills_count,
        imported_routines_count,
        imported_tasks_count,
    })
}
