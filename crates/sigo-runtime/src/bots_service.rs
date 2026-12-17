//! Protobuf `sigo.bots.v1.BotsService` handlers for Bots CRUD and Materials (`SOUL.md` / `MEMORY.md`).

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use prost::Message;
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, BotDocument, BotSummary, CompactBotContextRequest,
    CorrectDelegatedAnswerRequest, CreateBotRequest, CreateBotResponse, CreateBotTaskRequest,
    DeleteBotRequest, DeleteBotResponse, GetBotDocumentRequest, GetBotDocumentResponse,
    GetBotInboxRequest, GetBotRequest, GetBotResponse, GetProofDiffRequest, ListBotTasksRequest,
    ListBotsRequest, ListBotsResponse, ListDeliveryProofsRequest, MarkBotReadRequest,
    OpenLivePreviewRequest, OpenLivePreviewResponse, ReplyDecisionCardRequest,
    SaveBotDocumentRequest, SaveBotDocumentResponse, SendBotMessageRequest, StopBotTurnRequest,
    StreamBotsRequest, StreamBotsResponse, SubmitDeliveryProofRequest, UpdateBotPolicyRequest,
    UpdateBotRequest, UpdateBotResponse, UpdateBotTaskRequest, WakeLivePreviewRequest,
    WakeLivePreviewResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_BOT_CONVERSATION_VERSION_MISMATCH, DOMAIN_CODE_BOT_NOT_FOUND,
    DOMAIN_CODE_INVALID_REQUEST, METHOD_BOTS_ANSWER_DECISION, METHOD_BOTS_COMPACT,
    METHOD_BOTS_CORRECT_DELEGATED, METHOD_BOTS_CREATE, METHOD_BOTS_CREATE_TASK, METHOD_BOTS_DELETE,
    METHOD_BOTS_GET, METHOD_BOTS_GET_DOCUMENT, METHOD_BOTS_GET_INBOX, METHOD_BOTS_GET_PROOF_DIFF,
    METHOD_BOTS_LIST, METHOD_BOTS_LIST_DELIVERY_PROOFS, METHOD_BOTS_LIST_TASKS,
    METHOD_BOTS_MARK_READ, METHOD_BOTS_OPEN_LIVE_PREVIEW, METHOD_BOTS_REPLY_DECISION,
    METHOD_BOTS_SAVE_DOCUMENT, METHOD_BOTS_SEND_MESSAGE, METHOD_BOTS_STOP_TURN, METHOD_BOTS_STREAM,
    METHOD_BOTS_SUBMIT_DELIVERY_PROOF, METHOD_BOTS_UPDATE, METHOD_BOTS_UPDATE_POLICY,
    METHOD_BOTS_UPDATE_TASK, METHOD_BOTS_WAKE_LIVE_PREVIEW,
};
use sigo_rpc::{RpcServer, StatusCode, Trailer};
use tokio::sync::broadcast::error::RecvError;
use uuid::Uuid;

use crate::files::BotFileStore;
use crate::model_access::ModelAccessServiceState;
use crate::presets::{
    BOT_CONVERSATION_PROTOCOL_VERSION, MAX_BOT_DOCUMENT_CHARS, MAX_BOT_IMPORT_CHARS,
    MAX_BOT_NAME_CHARS, MAX_BOT_RESPONSIBILITY_CHARS, build_initial_memory_markdown,
    build_initial_soul_markdown, build_opening_assistant_message, count_memory_notes,
    document_file_name, format_bot_created_notice, is_valid_agent_driver, is_valid_bot_id,
    is_valid_document_kind, is_valid_preset, is_valid_runtime_target, truncate_preview,
};
use crate::proofs::{ProofCoordinator, RuntimePreparePreviewRequest};
use crate::skills::SkillsServiceState;
use crate::store::{BotStore, InsertBotRecord};
use crate::tasks::TaskCoordinator;
use crate::turns::TurnEngine;
use crate::wake::RuntimeActivityTracker;

/// Shared state backing `BotsService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct BotsServiceState {
    pub environment_id: String,
    pub environment_name: Option<String>,
    pub store: BotStore,
    pub files: BotFileStore,
    pub activity: RuntimeActivityTracker,
    pub turns: TurnEngine,
    pub tasks: Arc<TaskCoordinator>,
    pub proofs: Arc<ProofCoordinator>,
    skills: Arc<OnceLock<Arc<SkillsServiceState>>>,
    revision: Arc<AtomicI64>,
}

impl BotsServiceState {
    pub fn new(
        environment_id: String,
        environment_name: Option<String>,
        store: BotStore,
        files: BotFileStore,
        activity: RuntimeActivityTracker,
    ) -> Self {
        Self::new_with_model_access(
            environment_id,
            environment_name,
            store,
            files,
            None,
            activity,
        )
    }

    pub fn new_with_model_access(
        environment_id: String,
        environment_name: Option<String>,
        store: BotStore,
        files: BotFileStore,
        model_access: Option<Arc<ModelAccessServiceState>>,
        activity: RuntimeActivityTracker,
    ) -> Self {
        let revision = Arc::new(AtomicI64::new(1));
        let turns = TurnEngine::new(
            environment_id.clone(),
            environment_name.clone(),
            store.clone(),
            files.clone(),
            model_access,
            activity.clone(),
            Arc::clone(&revision),
        );
        let state_dir = files
            .root_dir()
            .parent()
            .unwrap_or_else(|| files.root_dir())
            .to_path_buf();
        let tasks = TaskCoordinator::new(
            state_dir,
            environment_id.clone(),
            store.clone(),
            turns.clone(),
            activity.clone(),
        );
        let proofs = ProofCoordinator::new(environment_id.clone(), store.clone(), turns.clone());
        turns.set_tasks(&tasks);
        turns.set_proofs(&proofs);
        tasks.set_proofs(&proofs);
        Self {
            environment_id,
            environment_name,
            store,
            files,
            activity,
            turns,
            tasks,
            proofs,
            skills: Arc::new(OnceLock::new()),
            revision,
        }
    }

    pub fn set_skills(&self, skills: Arc<SkillsServiceState>) {
        let _ = self.skills.set(Arc::clone(&skills));
        self.turns.set_skills(skills);
    }

    pub fn current_revision(&self) -> i64 {
        self.revision.load(Ordering::Acquire)
    }

    pub(crate) fn build_documents(&self, bot: &BotSummary) -> Result<Vec<BotDocument>, Trailer> {
        let soul = self
            .files
            .read_document(&bot.id, "soul")
            .map_err(internal_err)?
            .unwrap_or_default();
        let memory = self
            .files
            .read_document(&bot.id, "memory")
            .map_err(internal_err)?
            .unwrap_or_default();
        Ok(vec![
            BotDocument {
                kind: "soul".to_owned(),
                file_name: "SOUL.md".to_owned(),
                content: soul,
                updated_at: bot.soul_updated_at,
                updated_by: bot.soul_updated_by.clone(),
            },
            BotDocument {
                kind: "memory".to_owned(),
                file_name: "MEMORY.md".to_owned(),
                content: memory,
                updated_at: bot.memory_updated_at,
                updated_by: bot.memory_updated_by.clone(),
            },
        ])
    }

    pub fn list_bots(&self) -> Result<ListBotsResponse, Trailer> {
        let bots = self.store.list_bots().map_err(internal_err)?;
        Ok(ListBotsResponse {
            environment_id: self.environment_id.clone(),
            revision: self.current_revision(),
            bots,
        })
    }

    pub fn create_bot(&self, req: CreateBotRequest) -> Result<CreateBotResponse, Trailer> {
        let name = req.name.trim();
        let name_len = name.chars().count();
        if name_len == 0 || name_len > MAX_BOT_NAME_CHARS {
            return Err(invalid_request("Bot name must be 1..=80 characters."));
        }
        if !is_valid_preset(&req.preset) {
            return Err(invalid_request("Invalid Bot preset."));
        }
        let avatar = req
            .avatar
            .ok_or_else(|| invalid_request("Bot avatar is required."))?;
        if !(1..=9999).contains(&avatar.seed) || !(1..=5).contains(&avatar.tone) {
            return Err(invalid_request("Invalid Bot avatar seed or tone."));
        }
        if req.responsibility.chars().count() > MAX_BOT_RESPONSIBILITY_CHARS {
            return Err(invalid_request(
                "Bot responsibility exceeds 2000 characters.",
            ));
        }
        let runtime = if req.runtime.is_empty() {
            "local"
        } else {
            req.runtime.as_str()
        };
        if !is_valid_runtime_target(runtime) {
            return Err(invalid_request("Invalid Bot runtime target."));
        }
        let agent_driver = if req.agent_driver.is_empty() {
            "claude-code"
        } else {
            req.agent_driver.as_str()
        };
        if !is_valid_agent_driver(agent_driver) {
            return Err(invalid_request("Invalid Bot agent driver."));
        }

        let (imported_soul, imported_memory, imported_agents) = match req.imports.as_ref() {
            Some(imp) => {
                if imp.soul.chars().count() > MAX_BOT_IMPORT_CHARS
                    || imp.memory.chars().count() > MAX_BOT_IMPORT_CHARS
                    || imp.agents.chars().count() > MAX_BOT_IMPORT_CHARS
                {
                    return Err(invalid_request(
                        "Imported document exceeds 128,000 characters.",
                    ));
                }
                (
                    (!imp.soul.is_empty()).then_some(imp.soul.as_str()),
                    (!imp.memory.is_empty()).then_some(imp.memory.as_str()),
                    (!imp.agents.is_empty()).then_some(imp.agents.as_str()),
                )
            }
            None => (None, None, None),
        };

        let responsibility = req.responsibility.trim().to_owned();
        let soul_content = build_initial_soul_markdown(
            name,
            &req.preset,
            &responsibility,
            imported_soul,
            imported_agents,
        );
        let memory_content = build_initial_memory_markdown(imported_memory);
        let memory_note_count = count_memory_notes(&memory_content);

        let bot_id = format!("bot_{}", short_hex_12());
        let now_ms = now_unix_ms();

        self.files
            .write_document(&bot_id, "soul", &soul_content)
            .map_err(internal_err)?;
        self.files
            .write_document(&bot_id, "memory", &memory_content)
            .map_err(internal_err)?;

        let opening_text = build_opening_assistant_message(name);
        let opening_preview = truncate_preview(&opening_text, 160);
        let created_notice_text =
            format_bot_created_notice(runtime, self.environment_name.as_deref());

        let record = InsertBotRecord {
            id: bot_id.clone(),
            environment_id: self.environment_id.clone(),
            name: name.to_owned(),
            preset: req.preset,
            avatar_seed: avatar.seed,
            avatar_tone: avatar.tone,
            responsibility,
            runtime: runtime.to_owned(),
            agent_driver: agent_driver.to_owned(),
            now_ms,
            memory_note_count,
            notice_item_id: format!("item_{}", short_hex_12()),
            created_notice_text,
            greeting_item_id: format!("item_{}", short_hex_12()),
            opening_turn_id: format!("turn_{}", short_hex_12()),
            opening_text,
            opening_preview,
        };

        let (bot, items) = match self.store.insert_bot_with_opening(record) {
            Ok(pair) => pair,
            Err(err) => {
                let _ = self.files.delete_bot_files(&bot_id);
                return Err(internal_err(err));
            }
        };

        if let Some(skills) = self.skills.get() {
            skills.bind_preset_official_skill(&bot.id, &bot.preset);
        }
        self.turns.auto_assign_ready_coding_plan(&bot.id);
        let (bot, items) = if bot.preset != "blank" {
            let onboarding_payload = build_onboarding_connect_payload(&bot.preset);
            let _ = self.turns.open_decision_card(
                &bot.id,
                "setting",
                &format!("onboarding:connect:{}", bot.id),
                &onboarding_payload,
                true,
            );
            let refreshed_bot = self
                .store
                .get_bot(&bot.id)
                .map_err(internal_err)?
                .unwrap_or(bot);
            let refreshed_items = self
                .store
                .list_items(&refreshed_bot.id)
                .map_err(internal_err)?;
            (refreshed_bot, refreshed_items)
        } else {
            (bot, items)
        };
        self.turns.emit_bots_updated();
        let documents = self.build_documents(&bot)?;
        let model_readiness_json = self.turns.model_readiness_json(&bot.id);
        Ok(CreateBotResponse {
            bot: Some(bot),
            items,
            documents,
            model_readiness_json,
        })
    }

    pub fn get_bot(&self, req: GetBotRequest) -> Result<GetBotResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        if req.protocol_version != BOT_CONVERSATION_PROTOCOL_VERSION {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                DOMAIN_CODE_BOT_CONVERSATION_VERSION_MISMATCH,
                "Unsupported Bot conversation protocol version.",
            ));
        }
        let Some(bot) = self.store.get_bot(&req.bot_id).map_err(internal_err)? else {
            return Err(bot_not_found());
        };
        let items = self.store.list_items(&req.bot_id).map_err(internal_err)?;
        let documents = self.build_documents(&bot)?;
        let cards = self
            .turns
            .turn_store()
            .list_decision_cards(&req.bot_id)
            .map_err(internal_err)?;
        let decision_cards_json: Vec<String> = cards
            .iter()
            .filter_map(|c| serde_json::to_string(c).ok())
            .collect();
        let active_turn_json = self.turns.active_turn_json(&req.bot_id);
        let model_readiness_json = self.turns.model_readiness_json(&req.bot_id);
        let tasks_json: Vec<String> = self
            .tasks
            .task_store()
            .list_tasks(Some(&req.bot_id))
            .map_err(internal_err)?
            .iter()
            .filter_map(|t| serde_json::to_string(t).ok())
            .collect();
        let delegated_answers_json: Vec<String> = self
            .tasks
            .task_store()
            .list_delegated_answers(&req.bot_id)
            .map_err(internal_err)?
            .iter()
            .filter_map(|d| serde_json::to_string(d).ok())
            .collect();
        let proofs_json: Vec<String> = self
            .proofs
            .proof_store()
            .list_proofs(&req.bot_id, None)
            .map_err(internal_err)?
            .iter()
            .filter_map(|p| serde_json::to_string(p).ok())
            .collect();
        Ok(GetBotResponse {
            protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            bot: Some(bot),
            items,
            documents,
            decision_cards_json,
            active_turn_json,
            model_readiness_json,
            tasks_json,
            delegated_answers_json,
            proofs_json,
        })
    }

    pub fn update_bot(&self, req: UpdateBotRequest) -> Result<UpdateBotResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let now_ms = now_unix_ms();
        let updated = match req.action.as_str() {
            "pause" => self
                .store
                .set_status(&req.bot_id, "paused", now_ms)
                .map_err(internal_err)?,
            "resume" => self
                .store
                .set_status(&req.bot_id, "active", now_ms)
                .map_err(internal_err)?,
            "rename" => {
                let trimmed = req.name.trim();
                let len = trimmed.chars().count();
                if len == 0 || len > MAX_BOT_NAME_CHARS {
                    return Err(invalid_request(
                        "Rename requires a name of 1..=80 characters.",
                    ));
                }
                self.store
                    .rename_bot(&req.bot_id, trimmed, now_ms)
                    .map_err(internal_err)?
            }
            _ => return Err(invalid_request("Invalid update action.")),
        };
        let Some(bot) = updated else {
            return Err(bot_not_found());
        };
        self.turns.emit_bots_updated();
        Ok(UpdateBotResponse { bot: Some(bot) })
    }

    pub fn delete_bot(&self, req: DeleteBotRequest) -> Result<DeleteBotResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let deleted = self.store.delete_bot(&req.bot_id).map_err(internal_err)?;
        if !deleted {
            return Err(bot_not_found());
        }
        let _ = self.files.delete_bot_files(&req.bot_id);
        if let Some(skills) = self.skills.get() {
            skills.delete_bot_bindings(&req.bot_id);
        }
        self.turns.emit_bot_deleted(&req.bot_id);
        Ok(DeleteBotResponse {
            deleted: true,
            bot_id: req.bot_id,
        })
    }

    pub fn get_document(
        &self,
        req: GetBotDocumentRequest,
    ) -> Result<GetBotDocumentResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) || !is_valid_document_kind(&req.kind) {
            return Err(invalid_request("Invalid botId or document kind."));
        }
        let Some(bot) = self.store.get_bot(&req.bot_id).map_err(internal_err)? else {
            return Err(bot_not_found());
        };
        let docs = self.build_documents(&bot)?;
        let doc = docs
            .into_iter()
            .find(|d| d.kind == req.kind)
            .ok_or_else(bot_not_found)?;
        Ok(GetBotDocumentResponse {
            document: Some(doc),
        })
    }

    pub fn save_document(
        &self,
        req: SaveBotDocumentRequest,
    ) -> Result<SaveBotDocumentResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) || !is_valid_document_kind(&req.kind) {
            return Err(invalid_request("Invalid botId or document kind."));
        }
        if req.content.chars().count() > MAX_BOT_DOCUMENT_CHARS {
            return Err(invalid_request(
                "Document content exceeds 256,000 characters.",
            ));
        }
        if self
            .store
            .get_bot(&req.bot_id)
            .map_err(internal_err)?
            .is_none()
        {
            return Err(bot_not_found());
        }

        let now_ms = now_unix_ms();
        self.files
            .write_document(&req.bot_id, &req.kind, &req.content)
            .map_err(internal_err)?;

        let note_count = (req.kind == "memory").then(|| count_memory_notes(&req.content));
        let Some(updated) = self
            .store
            .record_document_saved(&req.bot_id, &req.kind, "user", now_ms, note_count)
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };
        let all_docs = self.build_documents(&updated)?;
        self.turns.emit_documents_updated(&updated, &all_docs);
        self.turns.emit_bots_updated();

        let file_name = document_file_name(&req.kind)
            .unwrap_or("SOUL.md")
            .to_owned();
        let (updated_at, updated_by) = if req.kind == "soul" {
            (updated.soul_updated_at, updated.soul_updated_by.clone())
        } else {
            (updated.memory_updated_at, updated.memory_updated_by.clone())
        };

        Ok(SaveBotDocumentResponse {
            document: Some(BotDocument {
                kind: req.kind,
                file_name,
                content: req.content,
                updated_at,
                updated_by,
            }),
            bot: Some(updated),
        })
    }
}

/// Registers all `sigo.bots.v1.BotsService` RPC handlers onto an `RpcServer`.
pub fn register_bots_handlers(server: &RpcServer, state: Arc<BotsServiceState>) {
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_LIST, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let _req = ListBotsRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.list_bots())
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_CREATE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = CreateBotRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.create_bot(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_GET, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = GetBotRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.get_bot(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_UPDATE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = UpdateBotRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.update_bot(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOTS_DELETE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = DeleteBotRequest::decode(body.as_slice()).map_err(decode_err)?;
                let bot_id_for_cleanup = req.bot_id.clone();
                state.tasks.cleanup_bot(&bot_id_for_cleanup).await;
                let resp = tokio::task::spawn_blocking(move || state.delete_bot(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_GET_DOCUMENT, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = GetBotDocumentRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.get_document(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_SAVE_DOCUMENT, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = SaveBotDocumentRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.save_document(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOTS_SEND_MESSAGE, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = SendBotMessageRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.turns.send_message(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOTS_STOP_TURN, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = StopBotTurnRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.turns.stop_turn(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_MARK_READ, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = MarkBotReadRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.turns.mark_read(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOTS_ANSWER_DECISION, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = AnswerDecisionCardRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.turns.answer_decision(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOTS_REPLY_DECISION, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = ReplyDecisionCardRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.turns.reply_decision(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOTS_COMPACT, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = CompactBotContextRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.turns.compact_context(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_LIST_TASKS, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = ListBotTasksRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.tasks.list_tasks(&req.bot_id))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOTS_CREATE_TASK, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = CreateBotTaskRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.tasks.create_task(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(METHOD_BOTS_UPDATE_TASK, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = UpdateBotTaskRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = state.tasks.update_task(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_BOTS_CORRECT_DELEGATED,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req = CorrectDelegatedAnswerRequest::decode(body.as_slice())
                        .map_err(decode_err)?;
                    let resp = state.tasks.correct_delegated_answer(req).await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_UPDATE_POLICY, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = UpdateBotPolicyRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.tasks.update_policy(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_GET_INBOX, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let _req = GetBotInboxRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.tasks.get_inbox())
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_BOTS_SUBMIT_DELIVERY_PROOF,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                async move {
                    let _lease = state.activity.acquire_lease();
                    let req =
                        SubmitDeliveryProofRequest::decode(body.as_slice()).map_err(decode_err)?;
                    let resp = tokio::task::spawn_blocking(move || {
                        state.proofs.submit_delivery_proof(req)
                    })
                    .await
                    .map_err(internal_err)??;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_LIST_DELIVERY_PROOFS, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = ListDeliveryProofsRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp =
                    tokio::task::spawn_blocking(move || state.proofs.list_delivery_proofs(req))
                        .await
                        .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_GET_PROOF_DIFF, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = GetProofDiffRequest::decode(body.as_slice()).map_err(decode_err)?;
                let resp = tokio::task::spawn_blocking(move || state.proofs.get_proof_diff(req))
                    .await
                    .map_err(internal_err)??;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_OPEN_LIVE_PREVIEW, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = OpenLivePreviewRequest::decode(body.as_slice()).map_err(decode_err)?;
                let prep = tokio::task::spawn_blocking(move || {
                    state
                        .proofs
                        .prepare_live_preview(RuntimePreparePreviewRequest {
                            bot_id: req.bot_id,
                            proof_id: req.proof_id,
                            wake: req.wake,
                        })
                })
                .await
                .map_err(internal_err)??;
                let resp = OpenLivePreviewResponse {
                    ok: false,
                    reason: prep
                        .reason
                        .unwrap_or_else(|| "preview_broker_unavailable".to_owned()),
                    note: prep.note.unwrap_or_default(),
                    proof_id: prep.proof_id.unwrap_or_default(),
                    title: prep.title.unwrap_or_default(),
                    state: String::new(),
                    grant_token: String::new(),
                    redeem_path: String::new(),
                    preview_origin: String::new(),
                    expires_at: 0,
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_BOTS_WAKE_LIVE_PREVIEW, move |body, _ctx| {
            let state = Arc::clone(&state);
            async move {
                let _lease = state.activity.acquire_lease();
                let req = WakeLivePreviewRequest::decode(body.as_slice()).map_err(decode_err)?;
                let prep = tokio::task::spawn_blocking(move || {
                    state
                        .proofs
                        .prepare_live_preview(RuntimePreparePreviewRequest {
                            bot_id: req.bot_id,
                            proof_id: req.proof_id,
                            wake: true,
                        })
                })
                .await
                .map_err(internal_err)??;
                let resp = WakeLivePreviewResponse {
                    ok: false,
                    reason: prep
                        .reason
                        .unwrap_or_else(|| "preview_broker_unavailable".to_owned()),
                    note: prep.note.unwrap_or_default(),
                    proof_id: prep.proof_id.unwrap_or_default(),
                    title: prep.title.unwrap_or_default(),
                    state: String::new(),
                    grant_token: String::new(),
                    redeem_path: String::new(),
                    preview_origin: String::new(),
                    expires_at: 0,
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle(
            METHOD_BOTS_STREAM,
            Arc::new(move |req_stream, resp_stream, ctx| {
                let state = Arc::clone(&state);
                Box::pin(async move {
                    let first = req_stream
                        .recv_bytes()
                        .await
                        .map_err(internal_err)?;
                    let Some(body) = first else {
                        return Err(invalid_request("Missing StreamBotsRequest."));
                    };
                    let req = StreamBotsRequest::decode(body.as_slice()).map_err(decode_err)?;
                    if req.protocol_version != 0
                        && req.protocol_version != BOT_CONVERSATION_PROTOCOL_VERSION
                    {
                        return Err(Trailer::error(
                            StatusCode::FailedPrecondition,
                            DOMAIN_CODE_BOT_CONVERSATION_VERSION_MISMATCH,
                            "Unsupported Bot conversation protocol version.",
                        ));
                    }
                    let target_bot = if req.bot_id.trim().is_empty() {
                        None
                    } else {
                        let id = req.bot_id.trim().to_owned();
                        if !is_valid_bot_id(&id) {
                            return Err(invalid_request("Invalid botId."));
                        }
                        Some(id)
                    };

                    // Subscribe BEFORE snapshotting so no live events are missed.
                    let mut rx = state.turns.subscribe();
                    let snapshot = {
                        let st = Arc::clone(&state);
                        let target = target_bot.clone();
                        tokio::task::spawn_blocking(move || {
                            st.turns
                                .build_snapshot_event(target.as_deref(), |bot| st.build_documents(bot))
                        })
                        .await
                        .map_err(internal_err)??
                    };

                    let snap_frame = StreamBotsResponse {
                        kind: snapshot.kind,
                        revision: snapshot.revision,
                        protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
                        event_json: snapshot.event_json,
                    };
                    if resp_stream.send_bytes(&snap_frame.encode_to_vec()).await.is_err() {
                        return Ok(());
                    }

                    let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
                    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    heartbeat.tick().await;

                    loop {
                        tokio::select! {
                            _ = ctx.cancelled() => break,
                            _ = heartbeat.tick() => {
                                let rev = state.turns.current_revision();
                                let at = now_unix_ms();
                                let hb_json = serde_json::json!({
                                    "kind": "heartbeat",
                                    "revision": rev,
                                    "at": at,
                                }).to_string();
                                let frame = StreamBotsResponse {
                                    kind: "heartbeat".to_owned(),
                                    revision: rev,
                                    protocol_version: 0,
                                    event_json: hb_json,
                                };
                                if resp_stream.send_bytes(&frame.encode_to_vec()).await.is_err() {
                                    break;
                                }
                            }
                            ev = rx.recv() => {
                                match ev {
                                    Ok(envelope) => {
                                        if let Some(ref target) = target_bot
                                            && let Some(ref ev_bot) = envelope.bot_id
                                            && ev_bot != target
                                        {
                                            continue;
                                        }
                                        let frame = StreamBotsResponse {
                                            kind: envelope.kind,
                                            revision: envelope.revision,
                                            protocol_version: 0,
                                            event_json: envelope.event_json,
                                        };
                                        if resp_stream.send_bytes(&frame.encode_to_vec()).await.is_err() {
                                            break;
                                        }
                                    }
                                    Err(RecvError::Lagged(_)) => {
                                        let st = Arc::clone(&state);
                                        let target = target_bot.clone();
                                        let resnap = tokio::task::spawn_blocking(move || {
                                            st.turns.build_snapshot_event(target.as_deref(), |bot| st.build_documents(bot))
                                        })
                                        .await
                                        .map_err(internal_err)?;
                                        if let Ok(s) = resnap {
                                            let frame = StreamBotsResponse {
                                                kind: s.kind,
                                                revision: s.revision,
                                                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
                                                event_json: s.event_json,
                                            };
                                            if resp_stream.send_bytes(&frame.encode_to_vec()).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                    Err(RecvError::Closed) => break,
                                }
                            }
                        }
                    }
                    Ok(())
                })
            }),
        );
    }
}

fn build_onboarding_connect_payload(preset: &str) -> serde_json::Value {
    let connector_ids: &[&str] = match preset {
        "issue-to-pr" => &["github", "linear"],
        "sentry-hotfix" => &["sentry", "github"],
        "pr-acceptance" => &["github"],
        _ => &["github", "linear", "sentry", "slack"],
    };
    let prompt = match preset {
        "sentry-hotfix" => {
            "Connect Sentry and GitHub so I can triage alerts and open verified hotfix PRs. Credentials stay encrypted on this computer."
        }
        "issue-to-pr" => {
            "Issues -> PRs need to know where to pick up work. Connect a service now; add more in chat anytime."
        }
        "pr-acceptance" => {
            "Connect GitHub so I can inspect pull requests, CI checks, and post delivery evidence after your approval."
        }
        _ => {
            "Connect the external services you want this Bot to access. Credentials stay encrypted on this computer."
        }
    };
    serde_json::json!({
        "title": "Connect services",
        "prompt": prompt,
        "settingKind": "connect",
        "primaryLabel": "Done",
        "secondaryLabel": "Later",
        "details": {
            "connectorIds": connector_ids,
            "preset": preset,
            "requestedBy": "onboarding",
        }
    })
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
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

fn decode_err(err: prost::DecodeError) -> Trailer {
    invalid_request(format!("Invalid protobuf request: {err}"))
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}
