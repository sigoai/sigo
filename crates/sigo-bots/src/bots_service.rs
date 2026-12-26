//! Bots CRUD and Materials (`SOUL.md` / `MEMORY.md`).
use sigo_types::id::{BotId, EnvironmentId, ProofId};

use std::sync::Arc;

use crate::records::{BotAvatar, BotConversationItem, BotDocument, BotSummary};
use sigo_store::StoreError;
use uuid::Uuid;

use crate::config::{ActivityPort, Config, RoutinesPort, SkillsPort};
use crate::core::BotCore;
use crate::error::{BotError, BotsOpenError};
use crate::presets::{
    MAX_BOT_DOCUMENT_CHARS, MAX_BOT_IMPORT_CHARS, MAX_BOT_NAME_CHARS, MAX_BOT_RESPONSIBILITY_CHARS,
    build_initial_memory_markdown, build_initial_soul_markdown, build_opening_assistant_message,
    count_memory_notes, document_file_name, format_bot_created_notice, is_valid_agent_driver,
    is_valid_document_kind, is_valid_preset, is_valid_runtime_target, truncate_preview,
};
use crate::proofs::ProofCoordinator;
use crate::store::InsertBotRecord;
use crate::tasks::TaskCoordinator;
use crate::turns::{TurnEngine, TurnEnginePorts, TurnSupervisor};

pub(crate) struct BotDraft {
    pub name: String,
    pub preset: String,
    pub avatar: Option<BotAvatar>,
    pub responsibility: String,
    pub runtime: String,
    pub agent_driver: String,
    pub imports: Option<ImportedDocuments>,
}

pub(crate) struct ImportedDocuments {
    pub soul: String,
    pub memory: String,
    pub agents: String,
}

pub(crate) struct BotOverview {
    pub bot: BotSummary,
    pub items: Vec<BotConversationItem>,
    pub documents: Vec<BotDocument>,
    pub model_readiness_json: String,
}

pub(crate) struct BotDetails {
    pub overview: BotOverview,
    pub decision_cards_json: Vec<String>,
    pub active_turn_json: String,
    pub tasks_json: Vec<String>,
    pub delegated_answers_json: Vec<String>,
    pub proofs_json: Vec<String>,
}

/// Shared state backing `BotsService` inside `sigo-bots`.
#[derive(Clone)]
pub struct BotsServiceState {
    pub(crate) core: Arc<BotCore>,
    pub environment_id: EnvironmentId,
    pub environment_name: Option<String>,
    pub activity: Arc<dyn ActivityPort>,
    pub turns: TurnEngine,
    pub tasks: Arc<TaskCoordinator>,
    pub proofs: Arc<ProofCoordinator>,
    pub(crate) skills: Option<Arc<dyn SkillsPort>>,
    pub(crate) routines: Option<Arc<dyn RoutinesPort>>,
    pub(crate) migration_blocked: Option<sigo_types::error::DomainError>,
}

impl BotsServiceState {
    pub async fn open(config: Config) -> Result<Self, BotsOpenError> {
        let core = BotCore::new(
            config.environment_id.clone(),
            config.environment_name.clone(),
            config.store,
            &config.state_dir,
            config.clock,
            Arc::clone(&config.activity),
        );
        let proofs = ProofCoordinator::new(Arc::clone(&core));
        let tasks = TaskCoordinator::new(
            Arc::clone(&core),
            Arc::<ProofCoordinator>::clone(&proofs),
            config.run_supervisor_token.clone(),
            config.tracker.clone(),
            config.saved_core,
        );
        tasks.recover_on_startup().await;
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
                tasks: Arc::<TaskCoordinator>::clone(&tasks),
                proofs: Arc::<ProofCoordinator>::clone(&proofs),
            },
            supervisor,
            config.active_turns_token.clone(),
        )
        .await;
        Ok(Self {
            environment_id: config.environment_id,
            environment_name: config.environment_name,
            core,
            activity: config.activity,
            turns,
            tasks,
            proofs,
            skills: config.skills,
            routines: config.routines,
            migration_blocked: config.migration_blocked,
        })
    }

    pub async fn close(&self) {
        self.core.store.close().await;
    }

    pub fn shutdown(&self) {
        self.turns.shutdown();
        self.tasks.shutdown();
    }

    pub async fn wait_for_active_turns(&self) {
        self.turns.wait_for_active_turns().await;
    }

    pub async fn has_pending_durable_work(&self) -> Result<bool, StoreError> {
        self.core.store.has_pending_durable_work().await
    }

    /// Exposes the read-only Task store handle to Runtime command adapters.
    pub fn task_store(&self) -> crate::tasks::TaskStoreHandle {
        crate::tasks::TaskStoreHandle::new(self.core.task_store.clone())
    }

    /// Decision cards in the four pushable categories for the Runtime state snapshot.
    pub async fn list_push_decision_cards(
        &self,
    ) -> Result<Vec<crate::turns::store::DecisionCardView>, StoreError> {
        self.core.turn_store.list_push_decision_cards().await
    }

    pub async fn publish_model_readiness(&self, bot_ids: Option<&[BotId]>) {
        self.turns.publish_model_readiness(bot_ids).await;
    }

    pub async fn prepare_live_preview(
        &self,
        bot_id: &BotId,
        proof_id: &ProofId,
        wake: bool,
    ) -> Result<crate::LivePreview, crate::ProofError> {
        self.proofs
            .prepare_live_preview(bot_id, proof_id, wake)
            .await
    }

    pub fn subscribe_events(
        &self,
    ) -> tokio::sync::broadcast::Receiver<crate::turns::StreamEventEnvelope> {
        self.core.subscribe()
    }

    pub(crate) async fn build_documents(
        &self,
        bot_id: &BotId,
        bot: &BotSummary,
    ) -> Result<Vec<BotDocument>, BotError> {
        Ok(self.turns.load_documents(bot_id, bot).await?)
    }

    pub fn current_revision(&self) -> i64 {
        self.core.current_revision()
    }

    pub async fn summaries(&self) -> Result<Vec<BotSummary>, StoreError> {
        self.core.bot_store.list_bots().await
    }

    pub(crate) async fn create(&self, req: BotDraft) -> Result<BotOverview, BotError> {
        let name = req.name.trim();
        let name_len = name.chars().count();
        if name_len == 0 || name_len > MAX_BOT_NAME_CHARS {
            return Err(BotError::InvalidRequest(
                "Bot name must be 1..=80 characters.",
            ));
        }
        if !is_valid_preset(&req.preset) {
            return Err(BotError::InvalidRequest("Invalid Bot preset."));
        }
        let avatar = req
            .avatar
            .ok_or_else(|| BotError::InvalidRequest("Bot avatar is required."))?;
        if !(1..=9999).contains(&avatar.seed) || !(1..=5).contains(&avatar.tone) {
            return Err(BotError::InvalidRequest("Invalid Bot avatar seed or tone."));
        }
        if req.responsibility.chars().count() > MAX_BOT_RESPONSIBILITY_CHARS {
            return Err(BotError::InvalidRequest(
                "Bot responsibility exceeds 2000 characters.",
            ));
        }
        let runtime = if req.runtime.is_empty() {
            "local"
        } else {
            req.runtime.as_str()
        };
        if !is_valid_runtime_target(runtime) {
            return Err(BotError::InvalidRequest("Invalid Bot runtime target."));
        }
        let agent_driver = if req.agent_driver.is_empty() {
            "claude-code"
        } else {
            req.agent_driver.as_str()
        };
        if !is_valid_agent_driver(agent_driver) {
            return Err(BotError::InvalidRequest("Invalid Bot agent driver."));
        }

        let (imported_soul, imported_memory, imported_agents) = match req.imports.as_ref() {
            Some(imp) => {
                if imp.soul.chars().count() > MAX_BOT_IMPORT_CHARS
                    || imp.memory.chars().count() > MAX_BOT_IMPORT_CHARS
                    || imp.agents.chars().count() > MAX_BOT_IMPORT_CHARS
                {
                    return Err(BotError::InvalidRequest(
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

        let bot_id: BotId = format!("bot_{}", short_hex_12()).parse()?;
        let now_ms = self.core.now_ms();

        self.core
            .files
            .write_document(&bot_id, "soul", &soul_content)
            .await?;
        self.core
            .files
            .write_document(&bot_id, "memory", &memory_content)
            .await?;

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
            notice_item_id: format!("item_{}", short_hex_12()).parse()?,
            created_notice_text,
            greeting_item_id: format!("item_{}", short_hex_12()).parse()?,
            opening_turn_id: format!("turn_{}", short_hex_12()).parse()?,
            opening_text,
            opening_preview,
        };

        let (bot, items) = match self.core.bot_store.insert_bot_with_opening(record).await {
            Ok(pair) => pair,
            Err(err) => {
                let _ = self.core.files.delete_bot_files(&bot_id).await;
                return Err(err.into());
            }
        };

        if let Some(skills) = self.skills.as_ref() {
            skills
                .bind_preset_official_skill(&bot_id, &bot.preset)
                .await;
        }
        self.turns.auto_assign_ready_coding_plan(&bot_id).await;
        let (bot, items) = if bot.preset == "blank" {
            (bot, items)
        } else {
            let onboarding_payload = build_onboarding_connect_payload(&bot.preset);
            let _ = self
                .turns
                .open_decision_card(
                    &bot_id,
                    "setting",
                    &format!("onboarding:connect:{}", bot.id),
                    &onboarding_payload,
                    true,
                )
                .await;
            let refreshed_bot = self.core.bot_store.get_bot(&bot_id).await?.unwrap_or(bot);
            let refreshed_items = self.core.bot_store.list_items(&bot_id).await?;
            (refreshed_bot, refreshed_items)
        };
        self.turns.emit_bots_updated().await;
        let documents = self.build_documents(&bot_id, &bot).await?;
        let model_readiness_json = self.turns.model_readiness_json(&bot_id).await;
        Ok(BotOverview {
            bot,
            items,
            documents,
            model_readiness_json,
        })
    }

    pub(crate) async fn details(&self, bot_id: &BotId) -> Result<BotDetails, BotError> {
        let Some(bot) = self.core.bot_store.get_bot(bot_id).await? else {
            return Err(BotError::NotFound);
        };
        let items = self.core.bot_store.list_items(bot_id).await?;
        let documents = self.build_documents(bot_id, &bot).await?;
        let cards = self.turns.turn_store().list_decision_cards(bot_id).await?;
        let decision_cards_json: Vec<String> = cards
            .iter()
            .filter_map(|c| serde_json::to_string(c).ok())
            .collect();
        let active_turn_json = self.turns.active_turn_json(bot_id);
        let model_readiness_json = self.turns.model_readiness_json(bot_id).await;
        let tasks_json: Vec<String> = self
            .tasks
            .task_store()
            .list_tasks(Some(bot_id))
            .await?
            .iter()
            .filter_map(|t| serde_json::to_string(t).ok())
            .collect();
        let delegated_answers_json: Vec<String> = self
            .tasks
            .task_store()
            .list_delegated_answers(bot_id)
            .await?
            .iter()
            .filter_map(|d| serde_json::to_string(d).ok())
            .collect();
        let proofs_json: Vec<String> = self
            .proofs
            .proof_store()
            .list_proofs(bot_id, None)
            .await?
            .iter()
            .filter_map(|p| serde_json::to_string(p).ok())
            .collect();
        Ok(BotDetails {
            overview: BotOverview {
                bot,
                items,
                documents,
                model_readiness_json,
            },
            decision_cards_json,
            active_turn_json,
            tasks_json,
            delegated_answers_json,
            proofs_json,
        })
    }

    pub(crate) async fn update(
        &self,
        bot_id: &BotId,
        action: &str,
        name: &str,
    ) -> Result<BotSummary, BotError> {
        let now_ms = self.core.now_ms();
        let updated = match action {
            "pause" => {
                self.core
                    .bot_store
                    .set_status(bot_id, "paused", now_ms)
                    .await?
            }
            "resume" => {
                self.core
                    .bot_store
                    .set_status(bot_id, "active", now_ms)
                    .await?
            }
            "rename" => {
                let trimmed = name.trim();
                let len = trimmed.chars().count();
                if len == 0 || len > MAX_BOT_NAME_CHARS {
                    return Err(BotError::InvalidRequest(
                        "Rename requires a name of 1..=80 characters.",
                    ));
                }
                self.core
                    .bot_store
                    .rename_bot(bot_id, trimmed, now_ms)
                    .await?
            }
            _ => return Err(BotError::InvalidRequest("Invalid update action.")),
        };
        let Some(bot) = updated else {
            return Err(BotError::NotFound);
        };
        self.turns.emit_bots_updated().await;
        Ok(bot)
    }

    pub(crate) async fn delete(&self, bot_id: &BotId) -> Result<(), BotError> {
        let deleted = self.core.bot_store.delete_bot(bot_id).await?;
        if !deleted {
            return Err(BotError::NotFound);
        }
        let _ = self.core.files.delete_bot_files(bot_id).await;
        if let Some(skills) = self.skills.as_ref() {
            skills.delete_bot_bindings(bot_id).await;
        }
        self.turns.emit_bot_deleted(bot_id).await;
        Ok(())
    }

    pub(crate) async fn document(
        &self,
        bot_id: &BotId,
        kind: &str,
    ) -> Result<BotDocument, BotError> {
        if !is_valid_document_kind(kind) {
            return Err(BotError::InvalidRequest("Invalid botId or document kind."));
        }

        let Some(bot) = self.core.bot_store.get_bot(bot_id).await? else {
            return Err(BotError::NotFound);
        };
        let docs = self.build_documents(bot_id, &bot).await?;
        let doc = docs
            .into_iter()
            .find(|d| d.kind == kind)
            .ok_or(BotError::NotFound)?;
        Ok(doc)
    }

    pub(crate) async fn write_document(
        &self,
        bot_id: &BotId,
        kind: String,
        content: String,
    ) -> Result<(BotDocument, BotSummary), BotError> {
        if !is_valid_document_kind(&kind) {
            return Err(BotError::InvalidRequest("Invalid botId or document kind."));
        }

        if content.chars().count() > MAX_BOT_DOCUMENT_CHARS {
            return Err(BotError::InvalidRequest(
                "Document content exceeds 256,000 characters.",
            ));
        }
        if self.core.bot_store.get_bot(bot_id).await?.is_none() {
            return Err(BotError::NotFound);
        }

        let now_ms = self.core.now_ms();
        self.core
            .files
            .write_document(bot_id, &kind, &content)
            .await?;

        let note_count = (kind == "memory").then(|| count_memory_notes(&content));
        let Some(updated) = self
            .core
            .bot_store
            .record_document_saved(bot_id, &kind, "user", now_ms, note_count)
            .await?
        else {
            return Err(BotError::NotFound);
        };
        let all_docs = self.build_documents(bot_id, &updated).await?;
        self.turns
            .emit_documents_updated(bot_id, &updated, &all_docs);
        self.turns.emit_bots_updated().await;

        let file_name = document_file_name(&kind).unwrap_or("SOUL.md").to_owned();
        let (updated_at, updated_by) = if kind == "soul" {
            (updated.soul_updated_at, updated.soul_updated_by.clone())
        } else {
            (updated.memory_updated_at, updated.memory_updated_by.clone())
        };

        Ok((
            BotDocument {
                kind,
                file_name,
                content,
                updated_at,
                updated_by,
            },
            updated,
        ))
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
