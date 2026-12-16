//! Bot Delivery Proofs, view-only diff retrieval, and Live Preview preparation for `sigo-runtime`
//! (ADR-0038, ADR-0072, Decision 0050, SIGO-866).

pub mod git_diff;
pub mod store;

use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sigo_channel::rpc::{StatusCode, Trailer};
use sigo_protocol::bots::v1::{
    GetProofDiffRequest, GetProofDiffResponse, ListDeliveryProofsRequest,
    ListDeliveryProofsResponse, SubmitDeliveryProofRequest, SubmitDeliveryProofResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_BOT_NOT_FOUND, DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_PROOF_NOT_FOUND,
    DOMAIN_CODE_TASK_NOT_FOUND,
};

use self::store::{CommitDeliveryProofError, CommitDeliveryProofInput, ProofStore};
use crate::presets::is_valid_bot_id;
use crate::store::BotStore;
use crate::tasks::store::{BotTaskCriterion, BotTerminalRef};
use crate::turns::{TurnEngine, bot_item_to_json, bot_summary_to_json};

const MAX_SUMMARY_ITEMS: usize = 10;
const MAX_SUMMARY_ITEM_CHARS: usize = 400;
const MAX_CRITERIA_ITEMS: usize = 20;
const MAX_CHECKS_ITEMS: usize = 12;
const MAX_MEDIA_ITEMS: usize = 12;
const MAX_FILES_ITEMS: usize = 200;
const MAX_TITLE_CHARS: usize = 200;
const MAX_PR_URL_CHARS: usize = 2048;
const MAX_PR_LABEL_CHARS: usize = 120;

/// QA screenshot or recording attached to Delivery evidence (`Proof`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotProofMedia {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub mime_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
}

/// Single file entry inside Delivery evidence read-only diff view (Decision 0038).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotProofFileChange {
    pub path: String,
    pub status: String,
    pub add: u32,
    pub del: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oversized: Option<bool>,
}

/// Live Preview descriptor embedded in a Delivery `Proof`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotLivePreviewSpec {
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wake_estimate_seconds: Option<u32>,
}

/// Persisted structured Delivery evidence (`Proof`) linked to a `BotTask` and Delivery `DecisionCard`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotDeliveryProof {
    pub id: String,
    pub bot_id: String,
    pub task_id: String,
    pub task_number: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_id: Option<String>,
    pub title: String,
    pub elapsed_ms: i64,
    pub elapsed_label: String,
    pub additions: u32,
    pub deletions: u32,
    pub summary: Vec<String>,
    pub criteria: Vec<BotTaskCriterion>,
    pub checks: Vec<String>,
    pub media: Vec<BotProofMedia>,
    pub preview: BotLivePreviewSpec,
    pub files: Vec<BotProofFileChange>,
    pub total_files: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_ref: Option<BotTerminalRef>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubmitPayloadJson {
    #[serde(default)]
    run_id: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    elapsed_ms: Option<i64>,
    #[serde(default)]
    summary: Vec<String>,
    #[serde(default)]
    criteria: Option<Vec<BotTaskCriterion>>,
    #[serde(default)]
    checks: Vec<String>,
    #[serde(default)]
    media: Vec<BotProofMedia>,
    #[serde(default)]
    preview: Option<BotLivePreviewSpec>,
    #[serde(default)]
    files: Vec<BotProofFileChange>,
    #[serde(default)]
    additions: Option<u32>,
    #[serde(default)]
    deletions: Option<u32>,
    #[serde(default)]
    total_files: Option<u32>,
    #[serde(default)]
    pr_url: Option<String>,
    #[serde(default)]
    pr_label: Option<String>,
    #[serde(default)]
    terminal_ref: Option<BotTerminalRef>,
}

/// Internal daemon -> runtime request to validate a proof and optionally wake an `asleep` preview
/// before `sigo-daemon`'s `LivePreviewBroker` issues a single-use grant.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePreparePreviewRequest {
    pub bot_id: String,
    pub proof_id: String,
    #[serde(default)]
    pub wake: bool,
}

/// Internal runtime -> daemon response carrying either the validated loopback preview target or a
/// structured refusal (`not_found`, `not_previewable`, `asleep`, `invalid_target`, `wake_failed`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePreparePreviewResponse {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proof_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_url: Option<String>,
}

/// Formats task delivery elapsed duration matching TS `formatDeliveryElapsed`
/// (`"42s elapsed"`, `"18m elapsed"`, `"1h 12m elapsed"`).
pub fn format_delivery_elapsed(duration_ms: i64) -> String {
    let safe_ms = duration_ms.max(0);
    let seconds = ((safe_ms + 500) / 1_000).max(1);
    if seconds < 60 {
        return format!("{seconds}s elapsed");
    }
    let minutes = seconds / 60;
    if minutes < 60 {
        return format!("{minutes}m elapsed");
    }
    let hours = minutes / 60;
    let rem_minutes = minutes % 60;
    if rem_minutes > 0 {
        format!("{hours}h {rem_minutes}m elapsed")
    } else {
        format!("{hours}h elapsed")
    }
}

/// Validates that a Live Preview upstream target is a safe local loopback HTTP(S) endpoint.
/// Rejects LAN/metadata IPs, arbitrary hostnames, credentials, and non-HTTP schemes.
pub fn is_loopback_preview_url(raw_url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    if parsed.port_or_known_default().is_none_or(|p| p == 0) {
        return false;
    }
    match parsed.host() {
        Some(url::Host::Ipv4(ip)) => ip == Ipv4Addr::LOCALHOST,
        Some(url::Host::Ipv6(ip)) => ip == Ipv6Addr::LOCALHOST,
        Some(url::Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

/// Coordinates Delivery Proofs persistence, stream broadcasts, view-only diff queries, and Live
/// Preview state transitions inside `sigo-runtime`.
pub struct ProofCoordinator {
    bot_store: BotStore,
    proof_store: ProofStore,
    turns: TurnEngine,
}

impl ProofCoordinator {
    pub fn new(environment_id: String, bot_store: BotStore, turns: TurnEngine) -> Arc<Self> {
        let proof_store = ProofStore::new(bot_store.sqlite().clone(), environment_id);
        Arc::new(Self {
            bot_store,
            proof_store,
            turns,
        })
    }

    pub fn proof_store(&self) -> &ProofStore {
        &self.proof_store
    }

    pub fn list_delivery_proofs(
        &self,
        req: ListDeliveryProofsRequest,
    ) -> Result<ListDeliveryProofsResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        if !is_valid_bot_id(bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let task_id = (!req.task_id.trim().is_empty()).then_some(req.task_id.trim());
        if let Some(tid) = task_id
            && tid.len() > 128
        {
            return Err(invalid_request("Invalid taskId."));
        }
        if self
            .bot_store
            .get_bot(bot_id)
            .map_err(internal_err)?
            .is_none()
        {
            return Err(bot_not_found());
        }
        let proofs = self
            .proof_store
            .list_proofs(bot_id, task_id)
            .map_err(internal_err)?;
        Ok(ListDeliveryProofsResponse {
            proofs_json: proofs
                .iter()
                .filter_map(|p| serde_json::to_string(p).ok())
                .collect(),
        })
    }

    pub fn get_proof_diff(
        &self,
        req: GetProofDiffRequest,
    ) -> Result<GetProofDiffResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        let proof_id = req.proof_id.trim();
        if !is_valid_bot_id(bot_id) || proof_id.is_empty() || proof_id.len() > 128 {
            return Err(invalid_request("Invalid GetProofDiffRequest."));
        }
        let file_path = (!req.file_path.trim().is_empty()).then_some(req.file_path.trim());
        if let Some(fp) = file_path
            && fp.len() > 512
        {
            return Err(invalid_request("Invalid filePath."));
        }
        let Some(proof) = self.proof_store.get_proof(proof_id).map_err(internal_err)? else {
            return Err(proof_not_found());
        };
        if proof.bot_id != bot_id {
            return Err(proof_not_found());
        }
        let files_json: Vec<String> = proof
            .files
            .iter()
            .filter(|f| file_path.is_none_or(|wanted| f.path == wanted))
            .filter_map(|f| serde_json::to_string(f).ok())
            .collect();
        Ok(GetProofDiffResponse {
            proof_id: proof.id,
            task_number: proof.task_number,
            title: proof.title,
            additions: proof.additions,
            deletions: proof.deletions,
            total_files: proof.total_files,
            files_json,
        })
    }

    pub fn submit_delivery_proof(
        &self,
        req: SubmitDeliveryProofRequest,
    ) -> Result<SubmitDeliveryProofResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        let task_id = req.task_id.trim();
        if !is_valid_bot_id(bot_id) || task_id.is_empty() || task_id.len() > 128 {
            return Err(invalid_request("Invalid SubmitDeliveryProofRequest."));
        }
        let parsed: SubmitPayloadJson = serde_json::from_str(&req.payload_json)
            .map_err(|_| invalid_request("Invalid SubmitDeliveryProof payload_json."))?;
        let input = build_validated_input(bot_id, task_id, parsed, now_unix_ms())?;
        self.commit_and_broadcast(input)
    }

    /// Internal helper used by `TaskCoordinator::handle_run_succeeded` when a coding run exits 0
    /// with captured uncommitted git worktree edits.
    pub fn submit_captured_run_proof(
        &self,
        input: CommitDeliveryProofInput,
    ) -> Result<SubmitDeliveryProofResponse, Trailer> {
        self.commit_and_broadcast(input)
    }

    fn commit_and_broadcast(
        &self,
        input: CommitDeliveryProofInput,
    ) -> Result<SubmitDeliveryProofResponse, Trailer> {
        let bot_id = input.bot_id.clone();
        let outcome = self
            .proof_store
            .commit_delivery_proof(input)
            .map_err(|e| match e {
                CommitDeliveryProofError::BotNotFound => bot_not_found(),
                CommitDeliveryProofError::TaskNotFound => task_not_found(),
                CommitDeliveryProofError::Store(err) => internal_err(err),
            })?;

        for expired in &outcome.expired_cards {
            let rev = self.turns.next_revision();
            self.turns.emit_raw_event(
                "decision_card_updated",
                rev,
                Some(&bot_id),
                &serde_json::json!({
                    "kind": "decision_card_updated",
                    "revision": rev,
                    "botId": bot_id,
                    "card": expired,
                    "bot": bot_summary_to_json(&outcome.bot),
                }),
            );
        }

        let rev_item = self.turns.next_revision();
        self.turns.emit_raw_event(
            "conversation_item",
            rev_item,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "conversation_item",
                "revision": rev_item,
                "botId": bot_id,
                "item": bot_item_to_json(&outcome.item),
            }),
        );

        let rev_proof = self.turns.next_revision();
        self.turns.emit_raw_event(
            "proof_updated",
            rev_proof,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "proof_updated",
                "revision": rev_proof,
                "botId": bot_id,
                "proof": outcome.proof,
                "bot": bot_summary_to_json(&outcome.bot),
            }),
        );

        let rev_card = self.turns.next_revision();
        self.turns.emit_raw_event(
            "decision_card_updated",
            rev_card,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "decision_card_updated",
                "revision": rev_card,
                "botId": bot_id,
                "card": outcome.card,
                "bot": bot_summary_to_json(&outcome.bot),
            }),
        );

        let rev_task = self.turns.next_revision();
        self.turns.emit_raw_event(
            "task_updated",
            rev_task,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "task_updated",
                "revision": rev_task,
                "botId": bot_id,
                "task": outcome.task,
                "bot": bot_summary_to_json(&outcome.bot),
            }),
        );

        self.turns.emit_bots_updated();

        Ok(SubmitDeliveryProofResponse {
            proof_json: serde_json::to_string(&outcome.proof).map_err(internal_err)?,
            card_json: serde_json::to_string(&outcome.card).map_err(internal_err)?,
            task_json: serde_json::to_string(&outcome.task).map_err(internal_err)?,
            bot: Some(outcome.bot),
        })
    }

    /// Validates a Delivery Proof for Live Preview launch, transitioning `asleep -> ready` and
    /// broadcasting `proof_updated` / `decision_card_updated` when `wake == true`.
    pub fn prepare_live_preview(
        &self,
        req: RuntimePreparePreviewRequest,
    ) -> Result<RuntimePreparePreviewResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        let proof_id = req.proof_id.trim();
        if !is_valid_bot_id(bot_id) || proof_id.is_empty() || proof_id.len() > 128 {
            return Err(invalid_request("Invalid OpenLivePreviewRequest."));
        }

        let Some(mut proof) = self.proof_store.get_proof(proof_id).map_err(internal_err)? else {
            return Ok(refused_preview("not_found", None));
        };
        if proof.bot_id != bot_id {
            return Ok(refused_preview("not_found", None));
        }

        if proof.preview.state == "unavailable" {
            return Ok(refused_preview("not_previewable", proof.preview.note));
        }

        if proof.preview.state == "asleep" {
            if !req.wake {
                return Ok(refused_preview("asleep", proof.preview.note));
            }
            let mut woken_preview = proof.preview.clone();
            woken_preview.state = "ready".to_owned();
            woken_preview.note =
                Some("End-to-end encrypted, opens only on your trusted devices".to_owned());

            if let Some(updated) = self
                .proof_store
                .update_proof_preview(bot_id, proof_id, woken_preview, now_unix_ms())
                .map_err(internal_err)?
            {
                let rev_proof = self.turns.next_revision();
                self.turns.emit_raw_event(
                    "proof_updated",
                    rev_proof,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "proof_updated",
                        "revision": rev_proof,
                        "botId": bot_id,
                        "proof": updated.proof,
                        "bot": bot_summary_to_json(&updated.bot),
                    }),
                );
                if let Some(ref card) = updated.card {
                    let rev_card = self.turns.next_revision();
                    self.turns.emit_raw_event(
                        "decision_card_updated",
                        rev_card,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "decision_card_updated",
                            "revision": rev_card,
                            "botId": bot_id,
                            "card": card,
                            "bot": bot_summary_to_json(&updated.bot),
                        }),
                    );
                }
                proof = updated.proof;
            }
        }

        let Some(target_url) = proof.preview.target_url.as_deref() else {
            return Ok(refused_preview(
                "invalid_target",
                Some("Preview target must be a local environment service.".to_owned()),
            ));
        };
        if !is_loopback_preview_url(target_url) {
            return Ok(refused_preview(
                "invalid_target",
                Some("Preview target must be a local environment service.".to_owned()),
            ));
        }

        let title = proof
            .preview
            .title
            .clone()
            .unwrap_or_else(|| format!("Live preview · #{}", proof.task_number));

        Ok(RuntimePreparePreviewResponse {
            ok: true,
            reason: None,
            note: None,
            proof_id: Some(proof.id),
            bot_id: Some(proof.bot_id),
            title: Some(title),
            target_url: Some(target_url.to_owned()),
        })
    }
}

fn refused_preview(reason: &str, note: Option<String>) -> RuntimePreparePreviewResponse {
    RuntimePreparePreviewResponse {
        ok: false,
        reason: Some(reason.to_owned()),
        note,
        proof_id: None,
        bot_id: None,
        title: None,
        target_url: None,
    }
}

fn build_validated_input(
    bot_id: &str,
    task_id: &str,
    payload: SubmitPayloadJson,
    now_ms: i64,
) -> Result<CommitDeliveryProofInput, Trailer> {
    if payload.summary.is_empty() || payload.summary.len() > MAX_SUMMARY_ITEMS {
        return Err(invalid_request(
            "Delivery proof summary must contain 1..=10 items.",
        ));
    }
    let mut summary = Vec::with_capacity(payload.summary.len());
    for line in payload.summary {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.chars().count() > MAX_SUMMARY_ITEM_CHARS {
            return Err(invalid_request("Invalid delivery proof summary item."));
        }
        summary.push(trimmed.to_owned());
    }

    let title = match payload.title {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed.chars().count() > MAX_TITLE_CHARS {
                return Err(invalid_request("Invalid delivery proof title."));
            }
            Some(trimmed.to_owned())
        }
        None => None,
    };

    if let Some(ms) = payload.elapsed_ms
        && ms < 0
    {
        return Err(invalid_request("elapsedMs must be non-negative."));
    }
    if let Some(ref criteria) = payload.criteria
        && criteria.len() > MAX_CRITERIA_ITEMS
    {
        return Err(invalid_request("Too many criteria in delivery proof."));
    }
    if payload.checks.len() > MAX_CHECKS_ITEMS {
        return Err(invalid_request("Too many checks in delivery proof."));
    }
    let mut checks = Vec::with_capacity(payload.checks.len());
    for chk in payload.checks {
        let trimmed = chk.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 160 {
            return Err(invalid_request("Invalid check entry."));
        }
        checks.push(trimmed.to_owned());
    }
    if payload.media.len() > MAX_MEDIA_ITEMS {
        return Err(invalid_request("Too many media items in delivery proof."));
    }
    for item in &payload.media {
        if item.id.is_empty()
            || item.id.len() > 128
            || !matches!(item.kind.as_str(), "screenshot" | "recording")
            || item.label.is_empty()
            || item.label.chars().count() > 160
            || item.mime_type.is_empty()
            || item.mime_type.len() > 120
        {
            return Err(invalid_request("Invalid media item in delivery proof."));
        }
    }
    if let Some(ref preview) = payload.preview
        && !matches!(preview.state.as_str(), "ready" | "unavailable" | "asleep")
    {
        return Err(invalid_request("Invalid preview state."));
    }
    if payload.files.len() > MAX_FILES_ITEMS {
        return Err(invalid_request("Too many files in delivery proof."));
    }
    for file in &payload.files {
        if file.path.is_empty()
            || file.path.len() > 512
            || !matches!(
                file.status.as_str(),
                "modified" | "added" | "deleted" | "renamed" | "binary" | "oversized"
            )
        {
            return Err(invalid_request("Invalid file change entry."));
        }
    }
    if let Some(ref pr_url) = payload.pr_url
        && pr_url.len() > MAX_PR_URL_CHARS
    {
        return Err(invalid_request("prUrl exceeds limit."));
    }
    if let Some(ref pr_label) = payload.pr_label
        && pr_label.chars().count() > MAX_PR_LABEL_CHARS
    {
        return Err(invalid_request("prLabel exceeds limit."));
    }

    Ok(CommitDeliveryProofInput {
        bot_id: bot_id.to_owned(),
        task_id: task_id.to_owned(),
        run_id: payload.run_id.filter(|s| !s.is_empty() && s.len() <= 128),
        title,
        elapsed_ms: payload.elapsed_ms,
        summary,
        criteria: payload.criteria,
        checks,
        media: payload.media,
        preview: payload.preview,
        files: payload.files,
        additions: payload.additions,
        deletions: payload.deletions,
        total_files: payload.total_files,
        pr_url: payload.pr_url,
        pr_label: payload.pr_label,
        terminal_ref: payload.terminal_ref,
        now_ms,
    })
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        message,
    )
}

fn bot_not_found() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        DOMAIN_CODE_BOT_NOT_FOUND,
        "Bot not found.",
    )
}

fn task_not_found() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        DOMAIN_CODE_TASK_NOT_FOUND,
        "Task not found.",
    )
}

fn proof_not_found() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        DOMAIN_CODE_PROOF_NOT_FOUND,
        "Delivery proof not found.",
    )
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_delivery_elapsed_matches_contract() {
        assert_eq!(format_delivery_elapsed(0), "1s elapsed");
        assert_eq!(format_delivery_elapsed(42_000), "42s elapsed");
        assert_eq!(format_delivery_elapsed(18 * 60_000), "18m elapsed");
        assert_eq!(format_delivery_elapsed(60 * 60_000), "1h elapsed");
        assert_eq!(format_delivery_elapsed(72 * 60_000), "1h 12m elapsed");
    }

    #[test]
    fn is_loopback_preview_url_enforces_strict_loopback_and_rejects_ssrf() {
        assert!(is_loopback_preview_url("http://127.0.0.1:3000/pay"));
        assert!(is_loopback_preview_url("http://localhost:5173/"));
        assert!(is_loopback_preview_url("http://[::1]:8080/app"));
        assert!(!is_loopback_preview_url(
            "http://169.254.169.254/latest/meta-data"
        ));
        assert!(!is_loopback_preview_url("http://10.0.0.1:3000/"));
        assert!(!is_loopback_preview_url("http://0.0.0.0:3000/"));
        assert!(!is_loopback_preview_url("http://example.com/"));
        assert!(!is_loopback_preview_url("http://user:pass@127.0.0.1:3000/"));
        assert!(!is_loopback_preview_url("file:///etc/passwd"));
        assert!(!is_loopback_preview_url("http://127.0.0.1:0/"));
    }
}
