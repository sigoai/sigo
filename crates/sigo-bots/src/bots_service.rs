//! Protobuf `sigo.bots.v1.BotsService` handlers for Bots CRUD and Materials (`SOUL.md` / `MEMORY.md`).

use std::sync::Arc;

use sigo_host_core::lasting_executable;
use sigo_protocol::bots::v1::{
    BotDocument, BotSummary, CreateBotRequest, CreateBotResponse, DeleteBotRequest,
    DeleteBotResponse, GetBotDocumentRequest, GetBotDocumentResponse, GetBotRequest,
    GetBotResponse, ListBotsResponse, SaveBotDocumentRequest, SaveBotDocumentResponse,
    UpdateBotRequest, UpdateBotResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::StoreError;
use sigo_types::error::{DomainError, codes};
use sigo_types::id::BotId;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::attempts::{AttemptExecutor, AttemptLauncher, EffectRunner, TerminalGuard};
use crate::config::{ActivityPort, Config, RoutinesPort, SkillsPort};
use crate::core::BotCore;
use crate::core_sessions::CoreSessions;
use crate::error::BotsOpenError;
use crate::evidence::EvidenceCapture;
use crate::foreman::{AnswerSender, BotWaker, Lender, Messenger, RequestIntake, TerminalWatcher};
use crate::local_tasks::LocalTaskWork;
use crate::presets::{
    BOT_CONVERSATION_PROTOCOL_VERSION, MAX_BOT_DOCUMENT_CHARS, MAX_BOT_IMPORT_CHARS,
    MAX_BOT_NAME_CHARS, MAX_BOT_RESPONSIBILITY_CHARS, build_initial_memory_markdown,
    build_initial_soul_markdown, build_opening_assistant_message, count_memory_notes,
    document_file_name, format_bot_created_notice, is_valid_agent_driver, is_valid_bot_id,
    is_valid_document_kind, is_valid_preset, is_valid_runtime_target, truncate_preview,
};
use crate::proofs::ProofCoordinator;
use crate::store::InsertBotRecord;
use crate::tasks::TaskCoordinator;
use crate::turns::{TurnEngine, TurnEnginePorts, TurnSupervisor};

/// Shared state backing `BotsService` inside `sigo-bots`.
#[derive(Clone)]
pub struct BotsServiceState {
    pub(crate) core: Arc<BotCore>,
    pub environment_id: String,
    pub environment_name: Option<String>,
    pub activity: Arc<dyn ActivityPort>,
    pub turns: TurnEngine,
    pub tasks: Arc<TaskCoordinator>,
    pub proofs: Arc<ProofCoordinator>,
    /// The Local Tasks and the Attempts on them, or the migration drift that keeps them closed.
    local_tasks: Result<LocalTaskWork, DomainError>,
    /// Closed together with `local_tasks`.
    evidence: Result<EvidenceCapture, DomainError>,
    /// Set together with `local_tasks`.
    attempt_executor: Option<Arc<dyn AttemptExecutor>>,
    /// Ends the background work on Attempts.
    attempts_token: CancellationToken,
    pub(crate) skills: Option<Arc<dyn SkillsPort>>,
    pub(crate) routines: Option<Arc<dyn RoutinesPort>>,
    pub(crate) migration_blocked: Option<DomainError>,
}

impl BotsServiceState {
    pub fn open(config: Config) -> Result<Self, BotsOpenError> {
        let local_tasks = LocalTaskWork::open(config.store.sqlite(), Arc::clone(&config.clock))?;
        let core = BotCore::new(
            config.environment_id.clone(),
            config.environment_name.clone(),
            config.store,
            &config.state_dir,
            config.clock,
            Arc::clone(&config.activity),
        );
        let proofs = ProofCoordinator::new(Arc::clone(&core));
        let tasks = TaskCoordinator::new(Arc::clone(&core));
        let supervisor = TurnSupervisor::new(
            Arc::clone(&core),
            &config.tracker.clone(),
            config.active_turns_token.clone(),
        );
        let turns = TurnEngine::new(
            Arc::clone(&core),
            TurnEnginePorts {
                model_access: config.model_access,
                skills: config.skills.clone(),
                connectors: config.connectors,
                routines: config.routines.clone(),
                local_tasks: local_tasks.clone(),
                attempt_terminals: config.attempt_terminals.clone(),
            },
            supervisor,
            config.active_turns_token.clone(),
        );
        // After the engine: its start ends the turns a crash left behind, so that a wake-up handed
        // out again finds its turn ended and does not take the Bot for busy.
        let attempt_executor = match &local_tasks {
            Ok(work) => {
                let sigo_program = match config.sigo_program {
                    Some(program) => program,
                    None => lasting_executable(&std::env::current_exe().map_err(StoreError::from)?),
                };
                let report = (
                    sigo_program.to_string_lossy().into_owned(),
                    config.state_dir.to_string_lossy().into_owned(),
                );
                let stop = &config.attempts_token;
                let executor = if let Some(executor) = config.attempt_executor {
                    executor
                } else {
                    let cores = Arc::new(CoreSessions::new(config.state_dir.clone()));
                    let guard = TerminalGuard {
                        attempts: work.attempts.clone(),
                        cores: Arc::clone(&cores),
                    };
                    config.tracker.spawn(guard.run(stop.clone()));
                    let lender = Lender {
                        attempts: work.attempts.clone(),
                        bots: core.bot_store.clone(),
                        terminals: config.attempt_terminals.clone(),
                        state_dir: config.state_dir.clone(),
                        sigo_program: sigo_program.clone(),
                        next: Arc::new(BotWaker {
                            work: work.clone(),
                            turns: turns.clone(),
                            terminals: config.attempt_terminals.clone(),
                        }),
                    };
                    let messenger = Messenger {
                        attempts: work.attempts.clone(),
                        bots: core.bot_store.clone(),
                        terminals: config.attempt_terminals.clone(),
                        state_dir: config.state_dir.clone(),
                        sigo_program: sigo_program.clone(),
                        next: Arc::new(lender),
                    };
                    let answers = AnswerSender {
                        work: work.clone(),
                        bots: core.bot_store.clone(),
                        terminals: config.attempt_terminals.clone(),
                        next: Arc::new(messenger),
                    };
                    Arc::new(AttemptLauncher {
                        attempts: work.attempts.clone(),
                        bots: core.bot_store.clone(),
                        cores,
                        state_dir: config.state_dir.clone(),
                        sigo_program,
                        next: Arc::new(answers),
                    })
                };
                let runner = EffectRunner {
                    attempts: work.attempts.clone(),
                    executor: Arc::clone(&executor),
                    activity: Arc::clone(&config.activity),
                };
                config.tracker.spawn(runner.run(stop.clone()));
                if let Some(terminals) = &config.attempt_terminals {
                    let watcher = TerminalWatcher {
                        attempts: work.attempts.clone(),
                        terminals: Arc::clone(terminals),
                        patience: config.patience,
                        state_dir: config.state_dir.clone(),
                        requests: RequestIntake {
                            attempts: work.attempts.clone(),
                            bots: core.bot_store.clone(),
                            turns: turns.clone(),
                            report,
                        },
                    };
                    config.tracker.spawn(watcher.run(stop.clone()));
                }
                config.tracker.spawn(announce_changes(
                    work.attempts.watch_stored(),
                    Arc::clone(&core),
                    stop.clone(),
                ));
                Some(executor)
            }
            Err(_) => None,
        };
        let evidence = match &local_tasks {
            Ok(work) => Ok(EvidenceCapture {
                attempts: work.attempts.clone(),
                bots: core.bot_store.clone(),
                state_dir: config.state_dir,
                terminals: config.attempt_terminals,
            }),
            Err(drift) => Err(drift.clone()),
        };
        Ok(Self {
            environment_id: config.environment_id,
            environment_name: config.environment_name,
            core,
            activity: config.activity,
            turns,
            tasks,
            proofs,
            local_tasks,
            evidence,
            attempt_executor,
            attempts_token: config.attempts_token,
            skills: config.skills,
            routines: config.routines,
            migration_blocked: config.migration_blocked,
        })
    }

    pub fn close(&self) {
        self.core.store.close();
    }

    pub fn shutdown(&self) {
        self.turns.shutdown();
        self.attempts_token.cancel();
    }

    pub async fn wait_for_active_turns(&self) {
        self.turns.wait_for_active_turns().await;
    }

    pub fn has_pending_durable_work(&self) -> Result<bool, DomainError> {
        if self.core.store.has_pending_durable_work()? {
            return Ok(true);
        }
        match (&self.local_tasks, &self.attempt_executor) {
            (Ok(work), Some(executor)) => Ok(work
                .attempts
                .has_unfinished_work(&**executor)
                .map_err(DomainError::from)?),
            // Nothing can carry it on, so the Runtime need not wait for it.
            _ => Ok(false),
        }
    }

    /// Sees every change of Local Task work that can need this Runtime. `None` with migration drift
    /// in its tables.
    pub fn watch_local_work(&self) -> Option<tokio::sync::watch::Receiver<()>> {
        let work = self.local_tasks.as_ref().ok()?;
        Some(work.attempts.watch_changes())
    }

    /// The Local Tasks of this computer with the work on them.
    pub fn local_tasks(&self) -> Result<&LocalTaskWork, DomainError> {
        self.local_tasks.as_ref().map_err(Clone::clone)
    }

    pub(crate) fn evidence_capture(&self) -> Result<&EvidenceCapture, DomainError> {
        self.evidence.as_ref().map_err(Clone::clone)
    }

    /// Decision cards in the four pushable categories for the Runtime state snapshot.
    pub fn list_push_decision_cards(
        &self,
    ) -> Result<Vec<crate::turns::store::DecisionCardView>, StoreError> {
        self.core.turn_store.list_push_decision_cards()
    }

    pub fn publish_model_readiness(&self, bot_ids: Option<&[String]>) {
        self.turns.publish_model_readiness(bot_ids);
    }

    pub fn prepare_live_preview(
        &self,
        request: &sigo_protocol::runtime::v1::PrepareLivePreviewRequest,
    ) -> Result<sigo_protocol::runtime::v1::PrepareLivePreviewResponse, Trailer> {
        self.proofs.prepare_live_preview(request)
    }

    pub fn subscribe_events(
        &self,
    ) -> tokio::sync::broadcast::Receiver<crate::turns::StreamEventEnvelope> {
        self.core.subscribe()
    }

    pub(crate) fn build_documents(&self, bot: &BotSummary) -> Result<Vec<BotDocument>, Trailer> {
        let soul = self
            .core
            .files
            .read_document(&bot.id, "soul")
            .map_err(internal_err)?
            .unwrap_or_default();
        let memory = self
            .core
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

    pub fn current_revision(&self) -> i64 {
        self.core.current_revision()
    }

    pub fn list_bots(&self) -> Result<ListBotsResponse, Trailer> {
        let bots = self.core.bot_store.list_bots().map_err(internal_err)?;
        Ok(ListBotsResponse {
            environment_id: self.core.environment_id.clone(),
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
        let now_ms = self.core.now_ms();

        self.core
            .files
            .write_document(&bot_id, "soul", &soul_content)
            .map_err(internal_err)?;
        self.core
            .files
            .write_document(&bot_id, "memory", &memory_content)
            .map_err(internal_err)?;

        let opening_text = build_opening_assistant_message(name);
        let opening_preview = truncate_preview(&opening_text, 160);
        let created_notice_text =
            format_bot_created_notice(runtime, self.core.environment_name.as_deref());

        let record = InsertBotRecord {
            id: bot_id.clone(),
            environment_id: self.core.environment_id.clone(),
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

        let (bot, items) = match self.core.bot_store.insert_bot_with_opening(record) {
            Ok(pair) => pair,
            Err(err) => {
                let _ = self.core.files.delete_bot_files(&bot_id);
                return Err(internal_err(err));
            }
        };

        if let Some(skills) = self.skills.as_ref() {
            skills.bind_preset_official_skill(&bot.id, &bot.preset);
        }
        self.turns.auto_assign_ready_coding_plan(&bot.id);
        let (bot, items) = if bot.preset == "blank" {
            (bot, items)
        } else {
            let onboarding_payload = build_onboarding_connect_payload(&bot.preset);
            let _ = self.turns.open_decision_card(
                &bot.id,
                "setting",
                &format!("onboarding:connect:{}", bot.id),
                &onboarding_payload,
                true,
            );
            let refreshed_bot = self
                .core
                .bot_store
                .get_bot(&bot.id)
                .map_err(internal_err)?
                .unwrap_or(bot);
            let refreshed_items = self
                .core
                .bot_store
                .list_items(&refreshed_bot.id)
                .map_err(internal_err)?;
            (refreshed_bot, refreshed_items)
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

    pub fn get_bot(&self, req: &GetBotRequest) -> Result<GetBotResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        if req.protocol_version != BOT_CONVERSATION_PROTOCOL_VERSION {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::BOT_CONVERSATION_VERSION_MISMATCH,
                "Unsupported Bot conversation protocol version.",
            ));
        }
        let Some(bot) = self
            .core
            .bot_store
            .get_bot(&req.bot_id)
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };
        let items = self
            .core
            .bot_store
            .list_items(&req.bot_id)
            .map_err(internal_err)?;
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

    pub fn update_bot(&self, req: &UpdateBotRequest) -> Result<UpdateBotResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let now_ms = self.core.now_ms();
        let updated = match req.action.as_str() {
            "pause" => self
                .core
                .bot_store
                .set_status(&req.bot_id, "paused", now_ms)
                .map_err(internal_err)?,
            "resume" => self
                .core
                .bot_store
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
                self.core
                    .bot_store
                    .rename_bot(&req.bot_id, trimmed, now_ms)
                    .map_err(internal_err)?
            }
            _ => return Err(invalid_request("Invalid update action.")),
        };
        let Some(bot) = updated else {
            return Err(bot_not_found());
        };
        self.turns.emit_bots_updated();
        if let Ok(work) = &self.local_tasks {
            // A resumed Bot gets the wake-ups that waited.
            work.attempts.look_again();
        }
        Ok(UpdateBotResponse { bot: Some(bot) })
    }

    /// Ends the work of a Bot that is about to be deleted and stops the terminals it started.
    pub(crate) async fn stop_bot_terminals(&self, bot_id: &str) -> Result<(), Trailer> {
        let (Ok(work), Some(executor)) = (&self.local_tasks, &self.attempt_executor) else {
            return Ok(());
        };
        let bot =
            BotId::try_from(bot_id.to_owned()).map_err(|_| invalid_request("Invalid botId."))?;
        let ending = work.clone();
        let tasks = tokio::task::spawn_blocking(move || ending.end_work_of(&bot))
            .await
            .map_err(internal_err)??;
        for task in tasks {
            work.attempts
                .carry_out(&task, &**executor)
                .await
                .map_err(DomainError::from)?;
        }
        Ok(())
    }

    pub fn delete_bot(&self, req: DeleteBotRequest) -> Result<DeleteBotResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let bot =
            BotId::try_from(req.bot_id.clone()).map_err(|_| invalid_request("Invalid botId."))?;
        let deleted = match &self.local_tasks {
            Ok(work) => work.delete_bot(&bot)?,
            Err(_) => self
                .core
                .bot_store
                .delete_bot(&req.bot_id)
                .map_err(internal_err)?,
        };
        if !deleted {
            return Err(bot_not_found());
        }
        let _ = self.core.files.delete_bot_files(&req.bot_id);
        if let Some(skills) = self.skills.as_ref() {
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
        req: &GetBotDocumentRequest,
    ) -> Result<GetBotDocumentResponse, Trailer> {
        if !is_valid_bot_id(&req.bot_id) || !is_valid_document_kind(&req.kind) {
            return Err(invalid_request("Invalid botId or document kind."));
        }
        let Some(bot) = self
            .core
            .bot_store
            .get_bot(&req.bot_id)
            .map_err(internal_err)?
        else {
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
            .core
            .bot_store
            .get_bot(&req.bot_id)
            .map_err(internal_err)?
            .is_none()
        {
            return Err(bot_not_found());
        }

        let now_ms = self.core.now_ms();
        self.core
            .files
            .write_document(&req.bot_id, &req.kind, &req.content)
            .map_err(internal_err)?;

        let note_count = (req.kind == "memory").then(|| count_memory_notes(&req.content));
        let Some(updated) = self
            .core
            .bot_store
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

/// Tells every client that Local Tasks changed. Clients read the Tasks again when the Bots change,
/// since a Bot's counts come from them.
async fn announce_changes(
    mut stored: tokio::sync::watch::Receiver<()>,
    core: Arc<BotCore>,
    stop: CancellationToken,
) {
    loop {
        tokio::select! {
            biased;
            () = stop.cancelled() => return,
            changed = stored.changed() => {
                if changed.is_err() {
                    return;
                }
                core.emit_bots_updated();
            }
        }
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

pub(crate) fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

pub(crate) fn bot_not_found() -> Trailer {
    Trailer::error(StatusCode::NotFound, codes::BOT_NOT_FOUND, "Bot not found.")
}

pub(crate) fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}
