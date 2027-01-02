//! Bots CRUD and Materials (`SOUL.md` / `MEMORY.md`).
use std::collections::HashSet;
use std::sync::Arc;

use sigo_store::StoreError;
use sigo_types::error::{DomainError, IntoDomainError};
use sigo_types::id::{BotId, ConversationId, EnvironmentId};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::attachments::ProgramPictures;
use crate::attempt_machine::AttemptId;
use crate::attempts::{AttemptExecutor, AttemptsError};
use crate::bots_rpc::AttemptWorkPort;
use crate::config::{ActivityPort, Config, RoutinesPort, SkillsPort};
use crate::core::BotCore;
use crate::earlier_tasks::soul_without_time_limit;
use crate::error::{BotError, BotsOpenError};
use crate::evidence::EvidenceCapture;
use crate::live_preview::{self, LivePreview};
use crate::local_tasks::LocalTaskWork;
use crate::presets::{
    MAX_BOT_DOCUMENT_CHARS, MAX_BOT_IMPORT_CHARS, MAX_BOT_NAME_CHARS, MAX_BOT_RESPONSIBILITY_CHARS,
    build_initial_memory_markdown, build_initial_soul_markdown, build_opening_assistant_message,
    count_memory_notes, format_bot_created_notice, is_valid_agent_driver, is_valid_document_kind,
    is_valid_preset, is_valid_runtime_target, truncate_preview,
};
use crate::records::{BotAvatar, BotConversationItem, BotDocument, BotSummary};
use crate::store::{BotStore, InsertBotRecord};
use crate::turns::adapters::launch::delete_left_directories;
use crate::turns::{TurnEngine, TurnEnginePorts, TurnSupervisor};

mod foreman_work;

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

/// A Bot without the content of its conversations.
pub(crate) struct BotDetails {
    pub bot: BotSummary,
    pub documents: Vec<BotDocument>,
    pub model_readiness_json: String,
    pub decision_cards_json: Vec<String>,
}

/// Shared state backing `BotsService` inside `sigo-bots`.
#[derive(Clone)]
pub struct BotsServiceState {
    pub(crate) core: Arc<BotCore>,
    pub environment_id: EnvironmentId,
    pub environment_name: Option<String>,
    pub activity: Arc<dyn ActivityPort>,
    pub turns: TurnEngine,
    /// The Local Tasks and the Attempts on them, or the migration drift that keeps them closed.
    local_tasks: Result<LocalTaskWork, DomainError>,
    /// Closed together with `local_tasks`.
    evidence: Result<EvidenceCapture, DomainError>,
    /// Set together with `local_tasks`.
    attempt_executor: Option<Arc<dyn AttemptExecutor>>,
    /// Ends the background work on Attempts.
    attempts_token: CancellationToken,
    pub(crate) attempt_work: Option<Arc<dyn AttemptWorkPort>>,
    pub(crate) skills: Option<Arc<dyn SkillsPort>>,
    pub(crate) routines: Option<Arc<dyn RoutinesPort>>,
    pub(crate) migration_blocked: Option<DomainError>,
    pub(crate) migration: Option<Arc<dyn crate::MigrationPort>>,
}

impl BotsServiceState {
    pub async fn open(config: Config) -> Result<Self, BotsOpenError> {
        let local_tasks =
            LocalTaskWork::open(config.store.sqlite(), Arc::clone(&config.clock)).await?;
        let core = BotCore::new(
            config.environment_id.clone(),
            config.environment_name.clone(),
            config.store.clone(),
            &config.state_dir,
            Arc::clone(&config.clock),
            Arc::clone(&config.activity),
            config
                .pictures
                .clone()
                .unwrap_or_else(|| Arc::new(ProgramPictures::new(config.sigo_program.clone()))),
            config.cli_session_folders.clone(),
            config.keep_cli_processes.clone(),
        );
        if let Err(error) = core.attachments.clean_up(core.now_ms()).await {
            // They only take room until the next start.
            tracing::warn!(%error, "Files of attachments without a record could not be deleted");
        }
        core.cli_sessions.sweep().await;
        if let Err(error) = delete_left_directories(&core.state_dir) {
            tracing::warn!(%error, "The directories of earlier turns could not be deleted");
        }
        let runtime = config.active_turns_token.clone();
        core.kept_sessions.tend(&config.tracker, runtime);
        drop_time_limit_from_souls(&core).await;
        take_in_memories(&core).await;
        let supervisor = TurnSupervisor::new(
            Arc::clone(&core),
            &config.tracker.clone(),
            config.active_turns_token.clone(),
        );
        let turns = TurnEngine::new(
            Arc::clone(&core),
            TurnEnginePorts {
                model_access: config.model_access.clone(),
                skills: config.skills.clone(),
                connectors: config.connectors.clone(),
                routines: config.routines.clone(),
                local_tasks: local_tasks.clone(),
                attempt_terminals: config.attempt_terminals.clone(),
                relay: config.relay.clone(),
            },
            supervisor,
            config.active_turns_token.clone(),
        )
        .await;
        // After the engine: its start ends the turns a crash left behind, so that a wake-up handed
        // out again finds its turn ended and does not take the Bot for busy.
        let attempt_executor = match &local_tasks {
            Ok(work) => Some(foreman_work::start(&config, &core, &turns, work)?),
            Err(_) => None,
        };
        let evidence = match &local_tasks {
            Ok(work) => Ok(EvidenceCapture {
                attempts: work.attempts.clone(),
                profiles: Arc::new(core.bot_store.clone()),
                state_dir: config.state_dir,
                terminals: config.attempt_terminals,
                workspace_work: config.workspace_work,
            }),
            Err(drift) => Err(drift.clone()),
        };
        Ok(Self {
            environment_id: config.environment_id,
            environment_name: config.environment_name,
            core,
            activity: config.activity,
            turns,
            local_tasks,
            evidence,
            attempt_executor,
            attempts_token: config.attempts_token,
            attempt_work: config.attempt_work,
            skills: config.skills,
            routines: config.routines,
            migration_blocked: config.migration_blocked,
            migration: config.migration,
        })
    }

    /// Deletes what conversations that are gone left on the disk. The next start does it otherwise.
    pub async fn forget_deleted_conversations(&self) {
        self.core.forget_deleted_conversations().await;
    }

    pub async fn close(&self) {
        self.core.store.close().await;
    }

    pub fn shutdown(&self) {
        self.turns.shutdown();
        self.core.kept_sessions.shutdown();
        self.attempts_token.cancel();
    }

    pub async fn wait_for_active_turns(&self) {
        self.turns.wait_for_active_turns().await;
    }

    pub async fn has_unfinished_attempts(&self) -> Result<bool, DomainError> {
        let attempts = &self.local_tasks()?.attempts;
        Ok(attempts
            .sqlite()
            .read_async(crate::attempts::has_unfinished_attempts)
            .await?)
    }

    pub async fn has_pending_durable_work(&self) -> Result<bool, DomainError> {
        if self.core.store.has_pending_durable_work().await? {
            return Ok(true);
        }
        match (&self.local_tasks, &self.attempt_executor) {
            (Ok(work), Some(executor)) => {
                Ok(work.attempts.has_unfinished_work(&**executor).await?)
            }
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

    pub fn evidence_capture(&self) -> Result<&EvidenceCapture, DomainError> {
        self.evidence.as_ref().map_err(Clone::clone)
    }

    /// Decision cards of the kinds that are pushed for the Runtime state snapshot.
    pub async fn list_push_decision_cards(
        &self,
    ) -> Result<Vec<crate::turns::store::DecisionCardView>, StoreError> {
        self.core.turn_store.list_push_decision_cards().await
    }

    /// The answers that came after `since` and that no device of the owner has shown yet.
    pub async fn unread_replies(&self, since: i64) -> Result<Vec<crate::UnreadReply>, StoreError> {
        self.core.turn_store.unread_replies(since).await
    }

    /// The Side conversations of every Bot, which a push about a card in one of them names.
    pub async fn side_conversations(&self) -> Result<HashSet<ConversationId>, StoreError> {
        self.core.turn_store.side_conversations().await
    }

    /// Something changed in Model access: a limit, a sign-in, a key or the model of a Bot. Messages may
    /// have waited for it.
    pub async fn model_access_changed(&self) {
        self.turns.publish_model_readiness(None).await;
        self.turns.start_all_waiting().await;
    }

    pub async fn publish_model_readiness(&self, bot_ids: Option<&[BotId]>) {
        self.turns.publish_model_readiness(bot_ids).await;
    }

    pub async fn prepare_live_preview(
        &self,
        bot_id: &BotId,
        attempt: &AttemptId,
        wake: bool,
    ) -> Result<LivePreview, StoreError> {
        live_preview::prepare(&self.core, bot_id, attempt, wake).await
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
        let bot_id: BotId = format!("bot_{}", short_hex_12()).parse()?;
        let opening = build_opening_assistant_message(req.name.trim());
        let skills = self.skills.clone();
        let preset = req.preset.clone();
        let id = bot_id.clone();
        let (bot, items) = self
            .core
            .create_bot(bot_id.clone(), req, opening, move |tx| {
                if let Some(skills) = skills {
                    skills.bind_preset_official_skill_tx(tx, &id, &preset)?;
                }
                Ok(())
            })
            .await?;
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
        let documents = self.build_documents(bot_id, &bot).await?;
        let cards = self.turns.turn_store().list_decision_cards(bot_id).await?;
        let decision_cards_json: Vec<String> = cards
            .iter()
            .filter_map(|c| serde_json::to_string(c).ok())
            .collect();
        let model_readiness_json = self.turns.model_readiness_json(bot_id).await;
        Ok(BotDetails {
            bot,
            documents,
            model_readiness_json,
            decision_cards_json,
        })
    }

    pub(crate) async fn update(
        &self,
        bot_id: &BotId,
        action: &str,
        name: &str,
        avatar: Option<BotAvatar>,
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
            "change_avatar" => {
                let avatar = valid_avatar(avatar)?;
                self.core
                    .bot_store
                    .change_avatar(bot_id, &avatar, now_ms)
                    .await?
            }
            _ => return Err(BotError::InvalidRequest("Invalid update action.")),
        };
        let Some(bot) = updated else {
            return Err(BotError::NotFound);
        };
        self.turns.emit_bots_updated().await;
        if let Ok(work) = &self.local_tasks {
            // A resumed Bot gets the wake-ups that waited.
            work.attempts.look_again();
        }
        self.turns.go_on_later(bot_id).await;
        // A pause is something to wait for, and a resume ends that.
        self.turns.start_waiting(bot_id).await;
        Ok(bot)
    }

    pub(crate) async fn delete(&self, bot_id: &BotId) -> Result<(), AttemptsError> {
        let deleted = self
            .local_tasks()?
            .delete_bot(bot_id, self.migration.clone())
            .await?;
        if !deleted {
            return Err(AttemptsError::Task(BotError::NotFound.into_domain_error()));
        }
        if let Some(port) = &self.migration {
            port.committed();
        }
        let _ = self.core.files.delete_bot_files(bot_id).await;
        self.core.cli_sessions.sweep().await;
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
        let updated = if kind == "memory" {
            self.core.memory.save(bot_id, &content, now_ms).await?
        } else {
            self.core
                .files
                .write_document(bot_id, &kind, &content)
                .await?;
            self.core
                .bot_store
                .record_soul_saved(bot_id, now_ms)
                .await?
        };
        self.document_saved(bot_id, &kind, updated).await
    }

    /// Takes back a change that the Bot made in its memory.
    pub(crate) async fn undo_memory_change(
        &self,
        bot_id: &BotId,
        change: &str,
    ) -> Result<(BotDocument, BotSummary), BotError> {
        let now_ms = self.core.now_ms();
        if self.core.bot_store.get_bot(bot_id).await?.is_none() {
            return Err(BotError::NotFound);
        }
        let updated = self.core.memory.undo(bot_id, change, now_ms).await?;
        self.document_saved(bot_id, "memory", updated).await
    }

    async fn document_saved(
        &self,
        bot_id: &BotId,
        kind: &str,
        updated: Option<BotSummary>,
    ) -> Result<(BotDocument, BotSummary), BotError> {
        let Some(updated) = updated else {
            return Err(BotError::NotFound);
        };
        let all_docs = self.build_documents(bot_id, &updated).await?;
        self.turns
            .emit_documents_updated(bot_id, &updated, &all_docs);
        self.turns.emit_bots_updated().await;

        let document = all_docs.into_iter().find(|doc| doc.kind == kind);
        Ok((document.ok_or(BotError::NotFound)?, updated))
    }
}

impl BotCore {
    /// Create a Bot with its opening conversation and any caller-owned writes in one transaction.
    /// The writer also owns file replacement and cleanup, even if the caller stops waiting.
    pub(crate) async fn create_bot(
        &self,
        bot_id: BotId,
        req: BotDraft,
        opening_text: String,
        extras: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<(), StoreError> + Send + 'static,
    ) -> Result<(BotSummary, Vec<BotConversationItem>), BotError> {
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
        let avatar = valid_avatar(req.avatar)?;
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

        let now_ms = self.now_ms();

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
            notice_item_id: format!("item_{}", short_hex_12()).parse()?,
            created_notice_text,
            greeting_item_id: format!("item_{}", short_hex_12()).parse()?,
            opening_turn_id: format!("turn_{}", short_hex_12()).parse()?,
            opening_text,
            opening_preview,
        };

        let files = self.files.clone();
        Ok(self
            .store
            .sqlite()
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                // Reserve the ID before touching files. A duplicate must never overwrite a live Bot.
                let created = BotStore::insert_bot_with_opening_tx(&tx, record)?;
                files.prepare_initial_documents(&bot_id)?;
                let result = (|| {
                    files.write_initial_documents(&bot_id, &soul_content, &memory_content)?;
                    extras(&tx)?;
                    tx.commit()?;
                    Ok(created)
                })();
                if result.is_err() {
                    files.discard_initial_documents(&bot_id);
                }
                result
            })
            .await?)
    }
}

fn build_onboarding_connect_payload(preset: &str) -> serde_json::Value {
    let mut connector_ids: Vec<&str> = sigo_connectors::catalog_ids().collect();
    let wanted: Option<&[&str]> = match preset {
        "issue-to-pr" => Some(&["github", "linear"]),
        "sentry-hotfix" => Some(&["sentry", "github"]),
        "pr-acceptance" => Some(&["github"]),
        _ => None,
    };
    // A preset may want a service that this release does not list yet.
    if let Some(wanted) = wanted {
        connector_ids.retain(|id| wanted.contains(id));
    }
    let prompt = match preset {
        "sentry-hotfix" => {
            "Connect the services below so I can triage alerts and open verified hotfix PRs. Credentials stay encrypted on this computer."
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

fn valid_avatar(avatar: Option<BotAvatar>) -> Result<BotAvatar, BotError> {
    let avatar = avatar.ok_or(BotError::InvalidRequest("Bot avatar is required."))?;
    if !(1..=9999).contains(&avatar.seed) || !(1..=5).contains(&avatar.tone) {
        return Err(BotError::InvalidRequest("Invalid Bot avatar seed or tone."));
    }
    Ok(avatar)
}

/// Sessions have no time limit any more (ADR-0104), so the sentence that Sigo wrote about it into
/// `SOUL.md` goes. A file that cannot be read or written now is tried again at the next start.
async fn drop_time_limit_from_souls(core: &BotCore) {
    let bots = match core.bot_store.list_bots().await {
        Ok(bots) => bots,
        Err(error) => {
            tracing::warn!(%error, "The SOUL.md files could not be looked at");
            return;
        }
    };
    for bot in bots {
        if let Err(error) = drop_time_limit(core, &bot.id).await {
            tracing::warn!(bot_id = %bot.id, %error, "The time limit in SOUL.md could not be dropped");
        }
    }
}

/// Every note of a `MEMORY.md` gets its place in the history of the memory: once for the files from
/// before that history, and after an edit by hand. A file that cannot be read now is taken in before
/// its next change.
async fn take_in_memories(core: &BotCore) {
    let bots = match core.bot_store.list_bots().await {
        Ok(bots) => bots,
        Err(error) => {
            tracing::warn!(%error, "The MEMORY.md files could not be looked at");
            return;
        }
    };
    for bot in bots {
        if let Err(error) = core.memory.take_in(&bot.id, core.now_ms()).await {
            tracing::warn!(bot_id = %bot.id, %error, "The notes in MEMORY.md could not be taken in");
        }
    }
}

async fn drop_time_limit(core: &BotCore, bot: &BotId) -> std::io::Result<()> {
    let soul = core.files.read_document(bot, "soul").await?;
    match soul.as_deref().and_then(soul_without_time_limit) {
        Some(soul) => core.files.write_document(bot, "soul", &soul).await,
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ActivityLease;
    use crate::store::BotsStore;
    use sigo_types::time::SystemClock;

    struct NoActivity;

    impl ActivityPort for NoActivity {
        fn acquire_lease(&self) -> ActivityLease {
            Box::new(())
        }
    }

    #[tokio::test]
    async fn a_fixed_id_retry_replaces_interrupted_documents_and_preserves_a_live_bot() {
        let dir = std::env::temp_dir().join(format!("sigo-create-{}", Uuid::new_v4()));
        let core = BotCore::new(
            "env".parse().unwrap(),
            None,
            BotsStore::open_in_state_dir(&dir).await.unwrap(),
            &dir,
            Arc::new(SystemClock),
            Arc::new(NoActivity),
            Arc::new(ProgramPictures::new(None)),
            crate::cli_sessions::CliSessionFolders::default(),
            crate::KeepCliProcesses::default(),
        );
        let id: BotId = "bot_fixed".parse().unwrap();
        let materials = dir.join("bots").join(id.as_str());
        sigo_store::ensure_private_dir(&materials).unwrap();
        let soul = materials.join("SOUL.md");
        let memory = materials.join("MEMORY.md");
        std::fs::write(&soul, "Interrupted").unwrap();
        std::fs::write(&memory, "Interrupted").unwrap();

        let draft = || BotDraft {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            responsibility: "Watch deploys.".to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            imports: None,
        };
        let (bot, items) = core
            .create_bot(id.clone(), draft(), "Ready.".to_owned(), |_| Ok(()))
            .await
            .unwrap();
        assert_eq!(bot.id, id);
        assert_eq!(items.len(), 2);
        assert_eq!(items[1].parts[0].text, "Ready.");
        assert!(
            std::fs::read_to_string(&soul)
                .unwrap()
                .contains("Watch deploys.")
        );
        assert_eq!(
            std::fs::read_to_string(&memory).unwrap(),
            "# Memory\n\nNo saved notes yet.\n"
        );

        std::fs::write(&memory, "Keep this note").unwrap();
        let duplicate = core
            .create_bot(id, draft(), "Again.".to_owned(), |_| Ok(()))
            .await;
        assert!(duplicate.is_err());
        assert_eq!(std::fs::read_to_string(&memory).unwrap(), "Keep this note");
        assert_eq!(core.bot_store.list_bots().await.unwrap().len(), 1);
        core.store.close().await;
        std::fs::remove_dir_all(dir).unwrap();
    }
}
