//! Authoritative SQLite repository for `bot_delivery_proofs` inside `<state_dir>/bots.sqlite`
//! (ADR-0072, SIGO-866).
use sigo_store::{row_id, row_optional_id};
use sigo_types::id::{
    BotId, ConversationItemId, CoreId, DecisionCardId, EnvironmentId, ProofId, RunId, SpaceId,
    TaskId,
};

use std::fmt::Write as _;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sigo_protocol::bots::v1::{BotConversationItem, BotSummary};
use sigo_store::{SqliteStore, StoreError};
use uuid::Uuid;

use super::{
    BotDeliveryProof, BotLivePreviewSpec, BotProofFileChange, BotProofMedia,
    format_delivery_elapsed,
};
use crate::presets::truncate_preview;
use crate::store::{map_item_row, query_bot_by_id};
use crate::tasks::store::{BotTask, BotTaskCriterion, BotTerminalRef, sync_bot_task_counts_tx};
use crate::turns::store::DecisionCardView;

/// Input to atomically persist a Delivery Proof, expire stale prior Delivery cards for the same
/// task, create the linked Delivery DecisionCard, append the conversation item, and update task
/// status to `needs_you`.
pub struct CommitDeliveryProofInput {
    pub bot_id: BotId,
    pub task_id: TaskId,
    pub run_id: Option<RunId>,
    pub title: Option<String>,
    pub elapsed_ms: Option<i64>,
    pub summary: Vec<String>,
    pub criteria: Option<Vec<BotTaskCriterion>>,
    pub checks: Vec<String>,
    pub media: Vec<BotProofMedia>,
    pub preview: Option<BotLivePreviewSpec>,
    pub files: Vec<BotProofFileChange>,
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
    pub total_files: Option<u32>,
    pub pr_url: Option<String>,
    pub pr_label: Option<String>,
    pub terminal_ref: Option<BotTerminalRef>,
    pub now_ms: i64,
}

/// Outcome of committing a Delivery Proof atomically inside SQLite.
pub(crate) struct CommitDeliveryProofOutcome {
    pub proof: BotDeliveryProof,
    pub card: DecisionCardView,
    pub expired_cards: Vec<DecisionCardView>,
    pub item: BotConversationItem,
    pub task: BotTask,
    pub bot: BotSummary,
}

/// Failure classification when committing a Delivery Proof.
pub(crate) enum CommitDeliveryProofError {
    BotNotFound,
    TaskNotFound,
    Store(StoreError),
}

impl From<StoreError> for CommitDeliveryProofError {
    fn from(value: StoreError) -> Self {
        Self::Store(value)
    }
}

impl From<rusqlite::Error> for CommitDeliveryProofError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Store(StoreError::from(value))
    }
}

/// Outcome of updating a Delivery Proof's Live Preview state (e.g. `asleep -> ready`).
pub(crate) struct UpdatePreviewOutcome {
    pub proof: BotDeliveryProof,
    pub card: Option<DecisionCardView>,
    pub bot: BotSummary,
}

#[derive(Clone)]
pub(crate) struct ProofStore {
    sqlite: SqliteStore,
    environment_id: EnvironmentId,
}

impl ProofStore {
    pub(crate) fn new(sqlite: SqliteStore, environment_id: EnvironmentId) -> Self {
        Self {
            sqlite,
            environment_id,
        }
    }

    pub(crate) async fn get_proof(
        &self,
        proof_id: &ProofId,
    ) -> Result<Option<BotDeliveryProof>, StoreError> {
        let proof_id = proof_id.to_owned();
        let env_id = self.environment_id.clone();
        self.sqlite
            .read_async(move |conn| query_proof_by_id(conn, &proof_id, &env_id))
            .await
    }

    pub(crate) async fn list_proofs(
        &self,
        bot_id: &BotId,
        task_id: Option<&TaskId>,
    ) -> Result<Vec<BotDeliveryProof>, StoreError> {
        let bot_id = bot_id.to_owned();
        let task_id = task_id.map(ToOwned::to_owned);
        let env_id = self.environment_id.clone();
        self.sqlite
            .read_async(move |conn| {
                let mut out = Vec::new();
                if let Some(tid) = task_id {
                    let mut stmt = conn.prepare(
                    "SELECT id, bot_id, task_id, task_number, run_id, card_id, title, elapsed_ms,
                            additions, deletions, summary_json, criteria_json, checks_json,
                            media_json, preview_json, files_json, total_files, pr_url, pr_label,
                            terminal_core_id, terminal_address, terminal_space_id,
                            created_at, updated_at
                     FROM bot_delivery_proofs
                     WHERE bot_id = ?1 AND task_id = ?2
                     ORDER BY created_at DESC, rowid DESC",
                )?;
                    let rows = stmt.query_map(params![bot_id.as_str(), tid.as_str()], |row| {
                        map_proof_row(row, &env_id)
                    })?;
                    for r in rows {
                        out.push(r?);
                    }
                } else {
                    let mut stmt = conn.prepare(
                    "SELECT id, bot_id, task_id, task_number, run_id, card_id, title, elapsed_ms,
                            additions, deletions, summary_json, criteria_json, checks_json,
                            media_json, preview_json, files_json, total_files, pr_url, pr_label,
                            terminal_core_id, terminal_address, terminal_space_id,
                            created_at, updated_at
                     FROM bot_delivery_proofs
                     WHERE bot_id = ?1
                     ORDER BY created_at DESC, rowid DESC",
                )?;
                    let rows = stmt
                        .query_map(params![bot_id.as_str()], |row| map_proof_row(row, &env_id))?;
                    for r in rows {
                        out.push(r?);
                    }
                }
                Ok(out)
            })
            .await
    }

    pub(crate) async fn commit_delivery_proof(
        &self,
        input: CommitDeliveryProofInput,
    ) -> Result<CommitDeliveryProofOutcome, CommitDeliveryProofError> {
        let env_id = self.environment_id.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if query_bot_by_id(&tx, &input.bot_id)?.is_none() {
                    return Ok(Err(CommitDeliveryProofError::BotNotFound));
                }
                let Some(task) = query_task_by_id_tx(&tx, &input.task_id, &env_id)? else {
                    return Ok(Err(CommitDeliveryProofError::TaskNotFound));
                };
                if task.bot_id != input.bot_id {
                    return Ok(Err(CommitDeliveryProofError::TaskNotFound));
                }

                let now_ms = input.now_ms;
                let elapsed_ms = input
                    .elapsed_ms
                    .unwrap_or_else(|| (now_ms - task.created_at).max(1_000));
                let computed_add: u32 = input.files.iter().map(|f| f.add).sum();
                let computed_del: u32 = input.files.iter().map(|f| f.del).sum();
                let additions = input.additions.unwrap_or(computed_add);
                let deletions = input.deletions.unwrap_or(computed_del);
                let total_files = input
        .total_files
        .unwrap_or_else(|| u32::try_from(input.files.len()).unwrap_or(u32::MAX));
                let criteria = input
                    .criteria
                    .unwrap_or_else(|| task.acceptance_criteria.clone());
                let preview = input.preview.unwrap_or_else(unavailable_preview);
                let terminal_ref = input
                    .terminal_ref
                    .or_else(|| task.active_terminal.clone());
                let title = input.title.unwrap_or_else(|| task.title.clone());
                let pr_url = input.pr_url.or_else(|| task.pr_url.clone());
                let pr_label = input.pr_label.or_else(|| task.pr_label.clone());

                let expired_cards = expire_pending_deliveries(&tx, &input.bot_id, &task.id, now_ms)?;

                // 2. Build DeliveryDecisionPayload matching TS contract.
                let proof_id: ProofId = format!("proof_{}", short_hex_12()).parse().map_err(std::io::Error::other)?;
                let card_files: Vec<Value> = input
                    .files
                    .iter()
                    .take(20)
                    .map(|f| {
                        let mut obj = serde_json::json!({
                            "path": f.path,
                            "add": f.add,
                            "del": f.del,
                            "status": f.status,
                        });
                        if let Some(bin) = f.binary
                            && let Some(map) = obj.as_object_mut()
                        {
                            map.insert("binary".to_owned(), Value::Bool(bin));
                        }
                        if let Some(ov) = f.oversized
                            && let Some(map) = obj.as_object_mut()
                        {
                            map.insert("oversized".to_owned(), Value::Bool(ov));
                        }
                        obj
                    })
                    .collect();

                let mut payload = serde_json::json!({
                    "proofId": proof_id,
                    "taskId": task.id,
                    "taskNumber": task.number,
                    "title": title,
                    "elapsedLabel": format_delivery_elapsed(elapsed_ms),
                    "additions": additions,
                    "deletions": deletions,
                    "summary": input.summary,
                    "criteria": criteria,
                    "checks": input.checks,
                    "previewState": preview.state,
                    "totalFiles": total_files,
                });
                if let Some(map) = payload.as_object_mut() {
                    if let Some(ref rid) = input.run_id {
                        map.insert("runId".to_owned(), Value::String(rid.to_string()));
                    }
                    if !input.media.is_empty() {
                        map.insert(
                            "media".to_owned(),
                            serde_json::to_value(&input.media).unwrap_or(Value::Array(Vec::new())),
                        );
                    }
                    if let Some(ref ptitle) = preview.title {
                        map.insert("previewTitle".to_owned(), Value::String(ptitle.clone()));
                    }
                    if let Some(ref pnote) = preview.note {
                        map.insert("previewNote".to_owned(), Value::String(pnote.clone()));
                    }
                    if !card_files.is_empty() {
                        map.insert("files".to_owned(), Value::Array(card_files));
                    }
                    if let Some(ref url) = pr_url {
                        map.insert("prUrl".to_owned(), Value::String(url.clone()));
                    }
                    if let Some(ref label) = pr_label {
                        map.insert("prLabel".to_owned(), Value::String(label.clone()));
                    }
                    if let Some(ref tref) = terminal_ref {
                        map.insert(
                            "terminalRef".to_owned(),
                            serde_json::to_value(tref).unwrap_or(Value::Null),
                        );
                    }
                }

                // 3. Insert Delivery Proof row.
                let summary_json = serde_json::to_string(&input.summary)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                let criteria_json = serde_json::to_string(&criteria)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                let checks_json = serde_json::to_string(&input.checks)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                let media_json = serde_json::to_string(&input.media)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                let preview_json = serde_json::to_string(&preview)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                let files_json = serde_json::to_string(&input.files)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

                tx.execute(
                    "INSERT INTO bot_delivery_proofs (
                        id, bot_id, task_id, task_number, run_id, card_id, title, elapsed_ms,
                        additions, deletions, summary_json, criteria_json, checks_json,
                        media_json, preview_json, files_json, total_files, pr_url, pr_label,
                        terminal_core_id, terminal_address, terminal_space_id,
                        created_at, updated_at
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7,
                        ?8, ?9, ?10, ?11, ?12,
                        ?13, ?14, ?15, ?16, ?17, ?18,
                        ?19, ?20, ?21,
                        ?22, ?22
                    )",
                    params![
                        proof_id.as_str(),
                        input.bot_id.as_str(),
                        task.id.as_str(),
                        task.number,
                        input.run_id.as_ref().map(RunId::as_str),
                        title,
                        elapsed_ms,
                        additions,
                        deletions,
                        summary_json,
                        criteria_json,
                        checks_json,
                        media_json,
                        preview_json,
                        files_json,
                        total_files,
                        pr_url,
                        pr_label,
                        terminal_ref.as_ref().map(|t| t.core_id.as_str()),
                        terminal_ref.as_ref().map(|t| t.address.as_str()),
                        terminal_ref
                            .as_ref()
                            .and_then(|t| t.space_id.as_ref().map(SpaceId::as_str)),
                        now_ms,
                    ],
                )?;

                // 4. Insert Delivery DecisionCard & link card_id back onto proof.
                let card_id: DecisionCardId = format!("card_{}", short_hex_12()).parse().map_err(std::io::Error::other)?;
                let intent_hash =
                    sha256_hex(&format!("delivery:{}:delivery:{}", task.id, proof_id));
                let payload_json = serde_json::to_string(&payload)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                tx.execute(
                    "INSERT INTO bot_decision_cards (
                        id, scope_id, kind, intent_hash, status, version, payload_json,
                        created_at, updated_at, expires_at
                    ) VALUES (?1, ?2, 'delivery', ?3, 'pending', 1, ?4, ?5, ?5, NULL)",
                    params![card_id.as_str(), input.bot_id.as_str(), intent_hash, payload_json, now_ms],
                )?;

                tx.execute(
                    "UPDATE bot_delivery_proofs SET card_id = ?1, updated_at = ?2 WHERE id = ?3",
                    params![card_id.as_str(), now_ms, proof_id.as_str()],
                )?;

                // 5. Update task status to `needs_you` with updated criteria and PR metadata.
                tx.execute(
                    "UPDATE bot_tasks
                     SET status = 'needs_you',
                         waiting_reason = NULL,
                         acceptance_criteria_json = ?1,
                         pr_url = COALESCE(?2, pr_url),
                         pr_label = COALESCE(?3, pr_label),
                         updated_at = ?4
                     WHERE id = ?5",
                    params![criteria_json, pr_url, pr_label, now_ms, task.id.as_str()],
                )?;

                // 6. Append `decision_card` conversation item.
                let next_seq: u32 = tx.query_row(
                    "SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_conversation_items WHERE bot_id = ?1",
                    params![input.bot_id.as_str()],
                    |r| r.get(0),
                )?;
                let item_id: ConversationItemId = format!("item_{}", short_hex_12()).parse().map_err(std::io::Error::other)?;
                let item_payload = serde_json::json!({
                    "kind": "decision_card",
                    "cardId": card_id,
                    "taskId": task.id,
                    "taskNumber": task.number,
                });
                let item_payload_json = serde_json::to_string(&item_payload)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                tx.execute(
                    "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
                     VALUES (?1, ?2, ?3, 'decision_card', NULL, ?4, ?5)",
                    params![input.bot_id.as_str(), next_seq, item_id.as_str(), item_payload_json, now_ms],
                )?;
                let preview_text =
                    truncate_preview(&format!("To review #{}: {title}", task.number), 160);
                tx.execute(
                    "UPDATE bot_bots
                     SET last_message_seq = ?1,
                         last_message_preview = ?2,
                         last_activity_at = MAX(last_activity_at, ?3),
                         updated_at = ?3
                     WHERE id = ?4",
                    params![next_seq, preview_text, now_ms, input.bot_id.as_str()],
                )?;

                sync_bot_task_counts_tx(&tx, &input.bot_id)?;

                let proof = query_proof_by_id(&tx, &proof_id, &env_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("proof missing")))?;
                let card = query_card_by_id_tx(&tx, &card_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("card missing")))?;
                let item = tx.query_row(
                    "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
                     FROM bot_conversation_items WHERE bot_id = ?1 AND seq = ?2",
                    params![input.bot_id.as_str(), next_seq],
                    map_item_row,
                )?;
                let updated_task = query_task_by_id_tx(&tx, &task.id, &env_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("task missing")))?;
                let updated_bot = query_bot_by_id(&tx, &input.bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;

                tx.commit()?;
                Ok(Ok(CommitDeliveryProofOutcome {
                    proof,
                    card,
                    expired_cards,
                    item,
                    task: updated_task,
                    bot: updated_bot,
                }))
            }).await
            .map_err(CommitDeliveryProofError::Store)?
    }

    /// Updates a proof's Live Preview state and mirrors the updated `previewState` / `previewTitle`
    /// / `previewNote` onto its pending Delivery DecisionCard (if still pending).
    pub(crate) async fn update_proof_preview(
        &self,
        bot_id: &BotId,
        proof_id: &ProofId,
        next_preview: BotLivePreviewSpec,
        now_ms: i64,
    ) -> Result<Option<UpdatePreviewOutcome>, StoreError> {
        let bot_id = bot_id.to_owned();
        let proof_id = proof_id.to_owned();
        let env_id = self.environment_id.clone();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let Some(existing) = query_proof_by_id(&tx, &proof_id, &env_id)? else {
                return Ok(None);
            };
            if existing.bot_id != bot_id {
                return Ok(None);
            }
            let preview_json = serde_json::to_string(&next_preview)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            tx.execute(
                "UPDATE bot_delivery_proofs SET preview_json = ?1, updated_at = ?2 WHERE id = ?3",
                params![preview_json, now_ms, proof_id.as_str()],
            )?;

            let mut updated_card = None;
            if let Some(ref card_id) = existing.card_id
                && let Some(card) = query_card_by_id_tx(&tx, card_id)?
                && card.kind == "delivery"
                && card.status == "pending"
            {
                let mut next_payload = card.payload;
                if let Some(map) = next_payload.as_object_mut() {
                    map.insert(
                        "previewState".to_owned(),
                        Value::String(next_preview.state.clone()),
                    );
                    if let Some(ref ptitle) = next_preview.title {
                        map.insert("previewTitle".to_owned(), Value::String(ptitle.clone()));
                    }
                    if let Some(ref pnote) = next_preview.note {
                        map.insert("previewNote".to_owned(), Value::String(pnote.clone()));
                    }
                }
                let next_payload_json = serde_json::to_string(&next_payload)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                tx.execute(
                    "UPDATE bot_decision_cards SET payload_json = ?1, updated_at = ?2 WHERE id = ?3",
                    params![next_payload_json, now_ms, card_id.as_str()],
                )?;
                updated_card = query_card_by_id_tx(&tx, card_id)?;
            }

            let Some(updated_proof) = query_proof_by_id(&tx, &proof_id, &env_id)? else {
                return Ok(None);
            };
            let Some(bot) = query_bot_by_id(&tx, &bot_id)? else {
                return Ok(None);
            };
            tx.commit()?;
            Ok(Some(UpdatePreviewOutcome {
                proof: updated_proof,
                card: updated_card,
                bot,
            }))
        }).await
    }
}

fn query_proof_by_id(
    conn: &Connection,
    proof_id: &ProofId,
    environment_id: &EnvironmentId,
) -> Result<Option<BotDeliveryProof>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, task_id, task_number, run_id, card_id, title, elapsed_ms,
                additions, deletions, summary_json, criteria_json, checks_json,
                media_json, preview_json, files_json, total_files, pr_url, pr_label,
                terminal_core_id, terminal_address, terminal_space_id,
                created_at, updated_at
         FROM bot_delivery_proofs
         WHERE id = ?1",
        params![proof_id.as_str()],
        |row| map_proof_row(row, environment_id),
    )
    .optional()
    .map_err(StoreError::from)
}

fn map_proof_row(
    row: &Row<'_>,
    environment_id: &EnvironmentId,
) -> rusqlite::Result<BotDeliveryProof> {
    let elapsed_ms: i64 = row.get(7)?;
    let summary_raw: String = row.get(10)?;
    let criteria_raw: String = row.get(11)?;
    let checks_raw: String = row.get(12)?;
    let media_raw: String = row.get(13)?;
    let preview_raw: String = row.get(14)?;
    let files_raw: String = row.get(15)?;
    let core_id = row_optional_id::<CoreId>(row, 19)?;
    let address: Option<String> = row.get(20)?;
    let space_id = row_optional_id::<SpaceId>(row, 21)?;

    let summary: Vec<String> = serde_json::from_str(&summary_raw).unwrap_or_default();
    let criteria: Vec<BotTaskCriterion> = serde_json::from_str(&criteria_raw).unwrap_or_default();
    let checks: Vec<String> = serde_json::from_str(&checks_raw).unwrap_or_default();
    let media: Vec<BotProofMedia> = serde_json::from_str(&media_raw).unwrap_or_default();
    let preview: BotLivePreviewSpec =
        serde_json::from_str(&preview_raw).unwrap_or(BotLivePreviewSpec {
            state: "unavailable".to_owned(),
            title: None,
            note: None,
            target_url: None,
            environment_kind: None,
            wake_estimate_seconds: None,
        });
    let files: Vec<BotProofFileChange> = serde_json::from_str(&files_raw).unwrap_or_default();
    let terminal_ref = match (core_id, address) {
        (Some(c), Some(a)) if !a.is_empty() => Some(BotTerminalRef {
            environment_id: environment_id.to_owned(),
            core_id: c,
            address: a,
            space_id,
        }),
        _ => None,
    };

    Ok(BotDeliveryProof {
        id: row_id::<ProofId>(row, 0)?,
        bot_id: row_id(row, 1)?,
        task_id: row_id(row, 2)?,
        task_number: row.get(3)?,
        run_id: row_optional_id(row, 4)?,
        card_id: row_optional_id(row, 5)?,
        title: row.get(6)?,
        elapsed_ms,
        elapsed_label: format_delivery_elapsed(elapsed_ms),
        additions: row.get(8)?,
        deletions: row.get(9)?,
        summary,
        criteria,
        checks,
        media,
        preview,
        files,
        total_files: row.get(16)?,
        pr_url: row.get(17)?,
        pr_label: row.get(18)?,
        terminal_ref,
        created_at: row.get(22)?,
        updated_at: row.get(23)?,
    })
}

fn query_task_by_id_tx(
    conn: &Connection,
    task_id: &TaskId,
    environment_id: &EnvironmentId,
) -> Result<Option<BotTask>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, number, title, source, acceptance_criteria_json, status,
                waiting_reason, attempt_count, retry_count, max_retries,
                active_core_id, active_terminal_address, active_space_id,
                pr_url, pr_label, read, created_at, updated_at, completed_at
         FROM bot_tasks WHERE id = ?1",
        params![task_id.as_str()],
        |row| {
            let criteria_raw: String = row.get(5)?;
            let acceptance_criteria: Vec<BotTaskCriterion> =
                serde_json::from_str(&criteria_raw).unwrap_or_default();
            let core_id = row_optional_id::<CoreId>(row, 11)?;
            let address: Option<String> = row.get(12)?;
            let space_id = row_optional_id::<SpaceId>(row, 13)?;
            let active_terminal = match (core_id, address) {
                (Some(c), Some(a)) if !a.is_empty() => Some(BotTerminalRef {
                    environment_id: environment_id.to_owned(),
                    core_id: c,
                    address: a,
                    space_id,
                }),
                _ => None,
            };
            Ok(BotTask {
                id: row_id::<TaskId>(row, 0)?,
                bot_id: row_id(row, 1)?,
                number: row.get(2)?,
                title: row.get(3)?,
                source: row.get(4)?,
                acceptance_criteria,
                status: row.get(6)?,
                waiting_reason: row.get(7)?,
                attempt_count: row.get(8)?,
                retry_count: row.get(9)?,
                max_retries: row.get(10)?,
                active_terminal,
                pr_url: row.get(14)?,
                pr_label: row.get(15)?,
                read: row.get::<_, i64>(16)? != 0,
                created_at: row.get(17)?,
                updated_at: row.get(18)?,
                completed_at: row.get(19)?,
            })
        },
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_pending_delivery_cards_tx(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<Vec<DecisionCardView>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
         FROM bot_decision_cards
         WHERE scope_id = ?1 AND kind = 'delivery' AND status = 'pending'
         ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], map_card_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn query_card_by_id_tx(
    conn: &Connection,
    card_id: &DecisionCardId,
) -> Result<Option<DecisionCardView>, StoreError> {
    conn.query_row(
        "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
         FROM bot_decision_cards WHERE id = ?1",
        params![card_id.as_str()],
        map_card_row,
    )
    .optional()
    .map_err(StoreError::from)
}

fn map_card_row(row: &Row<'_>) -> rusqlite::Result<DecisionCardView> {
    let payload_raw: String = row.get(5)?;
    let answer_raw: Option<String> = row.get(6)?;
    let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
    let answer = answer_raw
        .as_deref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    let task_id = payload
        .get("taskId")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok());
    let task_number = payload
        .get("taskNumber")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok());
    Ok(DecisionCardView {
        id: row_id::<DecisionCardId>(row, 0)?,
        bot_id: row_id(row, 1)?,
        kind: row.get(2)?,
        status: row.get(3)?,
        version: row.get(4)?,
        payload,
        answer,
        answered_by: row.get(7)?,
        stale_reason: row.get(8)?,
        task_id,
        task_number,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        expires_at: row.get(11)?,
        settled_at: row.get(12)?,
    })
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut hex = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn expire_pending_deliveries(
    tx: &Connection,
    bot_id: &BotId,
    task_id: &TaskId,
    now_ms: i64,
) -> Result<Vec<DecisionCardView>, StoreError> {
    // 1. Expire any earlier pending Delivery DecisionCards for the same task.
    let mut expired_cards = Vec::new();
    let pending_delivery = query_pending_delivery_cards_tx(tx, bot_id)?;
    for pending in pending_delivery {
        if pending.task_id.as_ref() != Some(task_id) {
            continue;
        }
        let changed = tx.execute(
                        "UPDATE bot_decision_cards
                         SET status = 'expired', version = version + 1,
                             stale_reason = 'Stale request · new commits since, awaiting next delivery',
                             updated_at = ?1, settled_at = ?1
                         WHERE id = ?2 AND status = 'pending' AND version = ?3",
                        params![now_ms, pending.id.as_str(), pending.version],
                    )?;
        if changed == 1
            && let Some(updated) = query_card_by_id_tx(tx, &pending.id)?
        {
            expired_cards.push(updated);
        }
    }

    Ok(expired_cards)
}

fn unavailable_preview() -> BotLivePreviewSpec {
    BotLivePreviewSpec {
        state: "unavailable".to_owned(),
        title: None,
        note: Some("No runnable web service configured for this task".to_owned()),
        target_url: None,
        environment_kind: None,
        wake_estimate_seconds: None,
    }
}
