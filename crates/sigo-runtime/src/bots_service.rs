//! Protobuf `sigo.bots.v1.BotsService` handlers for Bots CRUD and Materials (`SOUL.md` / `MEMORY.md`).

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotDocument, BotSummary, BotsService,
    CompactBotContextRequest, CompactBotContextResponse, CorrectDelegatedAnswerRequest,
    CorrectDelegatedAnswerResponse, CreateBotRequest, CreateBotResponse, CreateBotTaskRequest,
    CreateBotTaskResponse, DeleteBotRequest, DeleteBotResponse, GetBotDocumentRequest,
    GetBotDocumentResponse, GetBotInboxRequest, GetBotInboxResponse, GetBotRequest, GetBotResponse,
    GetProofDiffRequest, GetProofDiffResponse, ListBotTasksRequest, ListBotTasksResponse,
    ListBotsRequest, ListBotsResponse, ListDeliveryProofsRequest, ListDeliveryProofsResponse,
    MarkBotReadRequest, MarkBotReadResponse, OpenLivePreviewRequest, OpenLivePreviewResponse,
    ReplyDecisionCardRequest, ReplyDecisionCardResponse, SaveBotDocumentRequest,
    SaveBotDocumentResponse, SendBotMessageRequest, SendBotMessageResponse, StopBotTurnRequest,
    StopBotTurnResponse, StreamBotsRequest, StreamBotsResponse, SubmitDeliveryProofRequest,
    SubmitDeliveryProofResponse, UpdateBotPolicyRequest, UpdateBotPolicyResponse, UpdateBotRequest,
    UpdateBotResponse, UpdateBotTaskRequest, UpdateBotTaskResponse, WakeLivePreviewRequest,
    WakeLivePreviewResponse,
};
use sigo_protocol::runtime::v1::PrepareLivePreviewRequest;
use sigo_protocol::{
    DOMAIN_CODE_BOT_CONVERSATION_VERSION_MISMATCH, DOMAIN_CODE_BOT_NOT_FOUND,
    DOMAIN_CODE_INVALID_REQUEST,
};
use sigo_rpc::{ResponseSink, StatusCode, Trailer};
use sigo_types::time::{Clock, SystemClock};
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
use crate::proofs::ProofCoordinator;
use crate::rpc_auth::{RuntimeAuthorizer, WorkbenchCtx};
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
        let now_ms = SystemClock.now().0;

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
        let now_ms = SystemClock.now().0;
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

        let now_ms = SystemClock.now().0;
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

/// Generated RPC service adapter for `sigo.bots.v1.BotsService`.
pub struct BotsRpc {
    state: Arc<BotsServiceState>,
}

impl BotsRpc {
    pub fn new(state: Arc<BotsServiceState>) -> Self {
        Self { state }
    }
}

impl BotsService<RuntimeAuthorizer> for BotsRpc {
    async fn list_bots(
        &self,
        _caller: WorkbenchCtx,
        _request: ListBotsRequest,
    ) -> Result<ListBotsResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.list_bots())
            .await
            .map_err(internal_err)?
    }

    async fn create_bot(
        &self,
        _caller: WorkbenchCtx,
        request: CreateBotRequest,
    ) -> Result<CreateBotResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.create_bot(request))
            .await
            .map_err(internal_err)?
    }

    async fn get_bot(
        &self,
        _caller: WorkbenchCtx,
        request: GetBotRequest,
    ) -> Result<GetBotResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.get_bot(request))
            .await
            .map_err(internal_err)?
    }

    async fn update_bot(
        &self,
        _caller: WorkbenchCtx,
        request: UpdateBotRequest,
    ) -> Result<UpdateBotResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.update_bot(request))
            .await
            .map_err(internal_err)?
    }

    async fn delete_bot(
        &self,
        _caller: WorkbenchCtx,
        request: DeleteBotRequest,
    ) -> Result<DeleteBotResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        state.tasks.cleanup_bot(&request.bot_id).await;
        tokio::task::spawn_blocking(move || state.delete_bot(request))
            .await
            .map_err(internal_err)?
    }

    async fn get_bot_document(
        &self,
        _caller: WorkbenchCtx,
        request: GetBotDocumentRequest,
    ) -> Result<GetBotDocumentResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.get_document(request))
            .await
            .map_err(internal_err)?
    }

    async fn save_bot_document(
        &self,
        _caller: WorkbenchCtx,
        request: SaveBotDocumentRequest,
    ) -> Result<SaveBotDocumentResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.save_document(request))
            .await
            .map_err(internal_err)?
    }

    async fn send_bot_message(
        &self,
        _caller: WorkbenchCtx,
        request: SendBotMessageRequest,
    ) -> Result<SendBotMessageResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.send_message(request).await
    }

    async fn stop_bot_turn(
        &self,
        _caller: WorkbenchCtx,
        request: StopBotTurnRequest,
    ) -> Result<StopBotTurnResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.stop_turn(request).await
    }

    async fn mark_bot_read(
        &self,
        _caller: WorkbenchCtx,
        request: MarkBotReadRequest,
    ) -> Result<MarkBotReadResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.turns.mark_read(request))
            .await
            .map_err(internal_err)?
    }

    async fn answer_decision_card(
        &self,
        _caller: WorkbenchCtx,
        request: AnswerDecisionCardRequest,
    ) -> Result<AnswerDecisionCardResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.answer_decision(request).await
    }

    async fn reply_decision_card(
        &self,
        _caller: WorkbenchCtx,
        request: ReplyDecisionCardRequest,
    ) -> Result<ReplyDecisionCardResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.reply_decision(request).await
    }

    async fn stream_bots(
        &self,
        caller: WorkbenchCtx,
        req: StreamBotsRequest,
        responses: ResponseSink<StreamBotsResponse>,
    ) -> Result<(), Trailer> {
        let state = Arc::clone(&self.state);
        if req.protocol_version != 0 && req.protocol_version != BOT_CONVERSATION_PROTOCOL_VERSION {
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
        if responses.send(&snap_frame).await.is_err() {
            return Ok(());
        }

        let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        heartbeat.tick().await;

        loop {
            tokio::select! {
                _ = caller.call().cancelled() => break,
                _ = heartbeat.tick() => {
                    let rev = state.turns.current_revision();
                    let at = SystemClock.now().0;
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
                    if responses.send(&frame).await.is_err() {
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
                            if responses.send(&frame).await.is_err() {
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
                                if responses.send(&frame).await.is_err() {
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
    }

    async fn compact_bot_context(
        &self,
        _caller: WorkbenchCtx,
        request: CompactBotContextRequest,
    ) -> Result<CompactBotContextResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.compact_context(request).await
    }

    async fn list_bot_tasks(
        &self,
        _caller: WorkbenchCtx,
        request: ListBotTasksRequest,
    ) -> Result<ListBotTasksResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.tasks.list_tasks(&request.bot_id))
            .await
            .map_err(internal_err)?
    }

    async fn create_bot_task(
        &self,
        _caller: WorkbenchCtx,
        request: CreateBotTaskRequest,
    ) -> Result<CreateBotTaskResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.tasks.create_task(request).await
    }

    async fn update_bot_task(
        &self,
        _caller: WorkbenchCtx,
        request: UpdateBotTaskRequest,
    ) -> Result<UpdateBotTaskResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.tasks.update_task(request).await
    }

    async fn correct_delegated_answer(
        &self,
        _caller: WorkbenchCtx,
        request: CorrectDelegatedAnswerRequest,
    ) -> Result<CorrectDelegatedAnswerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.tasks.correct_delegated_answer(request).await
    }

    async fn update_bot_policy(
        &self,
        _caller: WorkbenchCtx,
        request: UpdateBotPolicyRequest,
    ) -> Result<UpdateBotPolicyResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.tasks.update_policy(request))
            .await
            .map_err(internal_err)?
    }

    async fn get_bot_inbox(
        &self,
        _caller: WorkbenchCtx,
        _request: GetBotInboxRequest,
    ) -> Result<GetBotInboxResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.tasks.get_inbox())
            .await
            .map_err(internal_err)?
    }

    async fn submit_delivery_proof(
        &self,
        _caller: WorkbenchCtx,
        request: SubmitDeliveryProofRequest,
    ) -> Result<SubmitDeliveryProofResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.proofs.submit_delivery_proof(request))
            .await
            .map_err(internal_err)?
    }

    async fn list_delivery_proofs(
        &self,
        _caller: WorkbenchCtx,
        request: ListDeliveryProofsRequest,
    ) -> Result<ListDeliveryProofsResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.proofs.list_delivery_proofs(request))
            .await
            .map_err(internal_err)?
    }

    async fn get_proof_diff(
        &self,
        _caller: WorkbenchCtx,
        request: GetProofDiffRequest,
    ) -> Result<GetProofDiffResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.proofs.get_proof_diff(request))
            .await
            .map_err(internal_err)?
    }

    async fn open_live_preview(
        &self,
        _caller: WorkbenchCtx,
        request: OpenLivePreviewRequest,
    ) -> Result<OpenLivePreviewResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        let prep = tokio::task::spawn_blocking(move || {
            state
                .proofs
                .prepare_live_preview(PrepareLivePreviewRequest {
                    bot_id: request.bot_id,
                    proof_id: request.proof_id,
                    wake: request.wake,
                })
        })
        .await
        .map_err(internal_err)??;
        Ok(OpenLivePreviewResponse {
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
        })
    }

    async fn wake_live_preview(
        &self,
        _caller: WorkbenchCtx,
        request: WakeLivePreviewRequest,
    ) -> Result<WakeLivePreviewResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        let prep = tokio::task::spawn_blocking(move || {
            state
                .proofs
                .prepare_live_preview(PrepareLivePreviewRequest {
                    bot_id: request.bot_id,
                    proof_id: request.proof_id,
                    wake: true,
                })
        })
        .await
        .map_err(internal_err)??;
        Ok(WakeLivePreviewResponse {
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
        })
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

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}
