//! Construction-time configuration and narrow constructor-injected Ports for `sigo-bots`.
use sigo_types::id::{
    BotId, ConnectionId, CredentialId, DecisionCardId, EnvironmentId, ModelId, RoutineId,
    RoutineProposalId, TurnId,
};

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use rusqlite::Connection;
use serde_json::Value;
use sigo_connectors::{
    AccessStanding, CalledService, ConnectorsError, ConversationKind, MissingAccess, ProposalGrant,
    ProposalRequest, ToolSearch, WantedAccess,
};
use sigo_connectors::{ConnectorToolInput, ConnectorToolResult};
use sigo_model_access::ModelReadiness;
use sigo_model_access::{ModelTargetError, ResolvedModelTarget};
use sigo_routines::RoutineSummary;
use sigo_routines::{
    AutomationError, BotRoutinesMigrationBundle, PreparedWebhookKeys, RepointedWebhookRoute,
    WebhookEndpointRecord,
};
use sigo_skills::{ExecutedSkillTool, PreprocessedSkillMessage};
use sigo_store::StoreError;
use sigo_types::BoxFuture;
use sigo_types::error::DomainError;
use sigo_types::time::{Clock, SystemClock, UnixMs};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::attachments::PicturePort;
use crate::attempts::AttemptExecutor;
use crate::bots_rpc::AttemptWorkPort;
use crate::cli_sessions::CliSessionFolders;
use crate::foreman::{AttemptTerminalsPort, Patience};
use crate::store::BotsStore;
use crate::turns::adapters::kept::KeepCliProcesses;

pub use sigo_attempts::{ActivityLease, ActivityPort};

/// Reads the Host's current saved core socket for each discovery attempt.
pub trait SavedCoreSelectionPort: Send + Sync {
    fn saved_core_socket(
        &self,
    ) -> BoxFuture<'_, sigo_service_client::ServiceResult<Option<PathBuf>>>;
}

#[cfg(test)]
pub(crate) struct NoSavedCore;

#[cfg(test)]
impl SavedCoreSelectionPort for NoSavedCore {
    fn saved_core_socket(
        &self,
    ) -> BoxFuture<'_, sigo_service_client::ServiceResult<Option<PathBuf>>> {
        Box::pin(async { Ok(None) })
    }
}

/// Narrow port for Model Access readiness, target resolution, and quota reporting.
pub trait ModelAccessPort: Send + Sync + 'static {
    fn proposal_model_ready(
        &self,
        _tx: &rusqlite::Transaction<'_>,
        _requested: &ModelId,
    ) -> Result<bool, StoreError> {
        Ok(false)
    }

    /// Assign the chosen ready plan within the caller's Bot creation transaction.
    fn assign_proposal_model(
        &self,
        _tx: &rusqlite::Transaction<'_>,
        _bot_id: &BotId,
        _requested: Option<&ModelId>,
        _now_ms: i64,
    ) -> Result<Option<ModelId>, StoreError> {
        Ok(None)
    }
    fn auto_assign_ready_coding_plan<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, ()>;
    fn model_readiness<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, ModelReadiness>;
    fn resolve_model_target<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>>;
    /// `model`: only this one has used up its limit, and the plan goes on with others.
    fn report_cli_quota_exhausted<'a>(
        &'a self,
        cli_kind: &'a str,
        model: Option<&'a ModelId>,
        summary: &'a str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()>;
    fn report_credential_runtime_failure<'a>(
        &'a self,
        credential_id: &'a CredentialId,
        status: &'a str,
    ) -> BoxFuture<'a, ()>;
    /// The provider of an API key refuses more requests for now.
    fn report_credential_limit<'a>(
        &'a self,
        credential_id: &'a CredentialId,
        summary: &'a str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()>;
    /// A turn found the CLI signed out.
    fn report_cli_signed_out<'a>(&'a self, cli_kind: &'a str) -> BoxFuture<'a, ()>;
    fn refresh_host_runtimes(&self, fresh: bool) -> BoxFuture<'_, ()>;
}

/// Narrow port for Skill bindings, message preprocessing, and skill tool execution.
pub trait SkillsPort: Send + Sync + 'static {
    fn proposal_skill(
        &self,
        tx: &rusqlite::Transaction<'_>,
        slug: &str,
    ) -> Result<Option<sigo_skills::ProposalSkill>, StoreError>;

    fn bind_proposal_skills_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        skills: &[sigo_skills::ProposalSkill],
    ) -> Result<Vec<String>, StoreError>;

    fn bind_preset_official_skill_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        preset: &str,
    ) -> Result<(), StoreError>;

    fn delete_bot_bindings<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, ()>;
    fn preprocess_user_message<'a>(
        &'a self,
        bot_id: &'a BotId,
        text: &'a str,
    ) -> BoxFuture<'a, Option<PreprocessedSkillMessage>>;
    fn prompt_section_for_bot<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, Option<String>>;
    fn execute_read_skill<'a>(
        &'a self,
        bot_id: &'a BotId,
        args: &'a Value,
    ) -> BoxFuture<'a, ExecutedSkillTool>;
    fn execute_save_skill<'a>(
        &'a self,
        bot_id: &'a BotId,
        turn_id: &'a TurnId,
        tainted: bool,
        args: &'a Value,
    ) -> BoxFuture<'a, ExecutedSkillTool>;
}

/// Narrow port for Connector tool discovery and execution on the Bot brain path.
pub trait ConnectorsPort: Send + Sync + 'static {
    /// The service that a call of `tool` reaches, to tell the owner. `None` for no such connection.
    fn called_service<'a>(
        &'a self,
        connection: &'a ConnectionId,
        tool: &'a str,
    ) -> BoxFuture<'a, Option<CalledService>>;
    /// The connections of a Bot, as text for its model.
    fn describe_connections<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<String, ConnectorsError>>;
    fn describe_proposal_connections(&self) -> BoxFuture<'_, Result<String, ConnectorsError>>;
    fn resolve_proposal_grants<'a>(
        &'a self,
        requests: &'a [ProposalRequest],
    ) -> BoxFuture<'a, Result<Vec<ProposalGrant>, ConnectorsError>>;
    fn grant_proposal_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot: &BotId,
        grant: &ProposalGrant,
        now_ms: i64,
    ) -> Result<sigo_connectors::ProposalGrantResult, StoreError>;
    /// The tools that fit a search, as text for the model.
    fn search_tools(&self, search: ToolSearch) -> BoxFuture<'_, Result<String, ConnectorsError>>;
    fn execute_tool(
        &self,
        conversation: ConversationKind,
        request: ConnectorToolInput,
    ) -> BoxFuture<'_, Result<ConnectorToolResult, ConnectorsError>>;
    /// What the owner has to do before the Bot can use `wanted`, when asking them helps.
    fn missing_access<'a>(
        &'a self,
        bot_id: &'a BotId,
        wanted: &'a WantedAccess,
    ) -> BoxFuture<'a, Result<Option<MissingAccess>, ConnectorsError>>;
    /// Whether they did it.
    fn access_standing<'a>(
        &'a self,
        bot_id: &'a BotId,
        missing: &'a MissingAccess,
    ) -> BoxFuture<'a, Result<AccessStanding, ConnectorsError>>;
}

/// Callback invoked by Routine proposal tools to open a Settings Decision card.
pub type ProposalCardOpener<'a> = dyn for<'b> Fn(
        &'b RoutineProposalId,
        &'b Value,
    ) -> BoxFuture<'b, Result<DecisionCardId, AutomationError>>
    + Send
    + Sync
    + 'a;

/// Narrow port for Routines listing, conversational automation proposals, and migration.
pub trait RoutinesPort: Send + Sync + 'static {
    fn recent_reports<'a>(
        &'a self,
        bot: &'a BotId,
        name: Option<String>,
    ) -> BoxFuture<'a, Result<Vec<sigo_routines::RecentReport>, DomainError>>;

    /// The conversations of the newest Routine hits of a Bot, newest first, each with the name
    /// of its Routine.
    fn hit_conversations<'a>(
        &'a self,
        bot: &'a BotId,
        limit: u32,
    ) -> BoxFuture<'a, Result<Vec<sigo_routines::HitConversation>, DomainError>>;

    fn list_routines_for_bot<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<Vec<RoutineSummary>, DomainError>>;
    fn is_bot_routine_muted<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<bool, DomainError>>;
    fn webhook_endpoint_for_routine<'a>(
        &'a self,
        routine_id: &'a RoutineId,
    ) -> BoxFuture<'a, Result<Option<WebhookEndpointRecord>, DomainError>>;
    fn apply_proposal_by_card_id<'a>(
        &'a self,
        card_id: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<(), AutomationError>>;
    fn reject_proposal_by_card_id<'a>(&'a self, card_id: &'a DecisionCardId) -> BoxFuture<'a, ()>;
    fn propose_create_from_tool<'a>(
        &'a self,
        bot_id: &'a BotId,
        args: &'a Value,
        open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>>;
    fn propose_update_from_tool<'a>(
        &'a self,
        args: &'a Value,
        open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>>;
    fn propose_delete_from_tool<'a>(
        &'a self,
        args: &'a Value,
        open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>>;
    fn insert_bot_proposal_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        trigger: sigo_routines::RoutineTrigger,
        name: &str,
        instructions: &str,
        now_ms: i64,
    ) -> Result<(), StoreError>;
    fn import_migration_routines_tx(
        &self,
        tx: &Connection,
        env_id: &EnvironmentId,
        bot_id: &BotId,
        bundle: &BotRoutinesMigrationBundle,
        prepared_keys: &HashMap<RoutineId, PreparedWebhookKeys>,
        timestamp: i64,
    ) -> Result<Vec<RepointedWebhookRoute>, StoreError>;
    fn refresh_next_wake(&self) -> BoxFuture<'_, ()>;
}

/// What the Runtime keeps still while a Bot moves. It goes on at once when this is dropped.
pub trait Held: Send + Sync {
    /// The bundle is on its way. It goes on only if the Bot is still here after a while.
    fn until_moved(self: Box<Self>);
}

/// Runtime-owned data that must move in the same transaction as the Bot.
pub trait MigrationPort: Send + Sync {
    /// Stops what brings the Bot messages from elsewhere, so that the export has all of them and
    /// nothing is answered here that the other computer answers too.
    fn hold<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, Result<Box<dyn Held>, DomainError>>;
    fn export(&self, conn: &Connection, bot: &BotId) -> Result<Option<Value>, StoreError>;
    fn import(&self, conn: &Connection, bot: &BotId, data: Option<Value>)
    -> Result<(), StoreError>;
    fn remove(&self, conn: &Connection, bot: &BotId) -> Result<(), StoreError>;
    fn committed(&self);
}

/// Immutable dependencies and configuration for the Bots domain aggregate.
#[derive(Clone)]
pub struct Config {
    pub store: BotsStore,
    pub state_dir: PathBuf,
    pub saved_core: Arc<dyn SavedCoreSelectionPort>,
    pub environment_id: EnvironmentId,
    pub environment_name: Option<String>,
    pub clock: Arc<dyn Clock>,
    pub activity: Arc<dyn ActivityPort>,
    pub model_access: Option<Arc<dyn ModelAccessPort>>,
    pub skills: Option<Arc<dyn SkillsPort>>,
    pub connectors: Option<Arc<dyn ConnectorsPort>>,
    pub routines: Option<Arc<dyn RoutinesPort>>,
    /// Why Bots cannot move to or from this computer: the store of a capability that travels
    /// with a Bot is unavailable, and a bundle without it would lose that data.
    pub migration_blocked: Option<DomainError>,
    pub migration: Option<Arc<dyn MigrationPort>>,
    /// The `sigo` that agents report with, and that reads pictures. `None` for the running program.
    pub sigo_program: Option<PathBuf>,
    /// Reads the pictures that people send. `None` for a program of its own for each one.
    pub pictures: Option<Arc<dyn PicturePort>>,
    /// Where Sigo deletes the session files that the turns of its Bots left. None are known without it.
    pub cli_session_folders: CliSessionFolders,
    /// How long the process of a CLI waits for the next turn of its conversation.
    pub keep_cli_processes: KeepCliProcesses,
    /// Carries out the effects of Attempts. `None` for real terminals in the local `herdr-core`.
    pub attempt_executor: Option<Arc<dyn AttemptExecutor>>,
    /// Reads and types in the terminals of Attempts. Without it a Bot does not see what they show.
    pub attempt_terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    /// Reads what an agent wrote down, once it has no terminal.
    pub attempt_work: Option<Arc<dyn AttemptWorkPort>>,
    pub workspace_work: Option<Arc<dyn sigo_attempts::WorkspaceWorkObserver>>,
    /// Tells where the Web app is. Without it a Bot names a conversation and has no link to it.
    pub relay: Option<Arc<dyn sigo_service_client::RuntimeRelay>>,
    pub patience: Patience,
    pub active_turns_token: CancellationToken,
    pub attempts_token: CancellationToken,
    pub tracker: TaskTracker,
}

impl Config {
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub fn new(
        state_dir: impl Into<PathBuf>,
        environment_id: EnvironmentId,
        environment_name: Option<String>,
        store: BotsStore,
        activity: Arc<dyn ActivityPort>,
        active_turns_token: CancellationToken,
        attempts_token: CancellationToken,
        tracker: TaskTracker,
        saved_core: Arc<dyn SavedCoreSelectionPort>,
    ) -> Self {
        Self {
            state_dir: state_dir.into(),
            saved_core,
            environment_id,
            environment_name,
            store,
            clock: Arc::new(SystemClock),
            activity,
            model_access: None,
            skills: None,
            connectors: None,
            routines: None,
            migration_blocked: None,
            migration: None,
            sigo_program: None,
            pictures: None,
            cli_session_folders: CliSessionFolders::default(),
            keep_cli_processes: KeepCliProcesses::default(),
            attempt_executor: None,
            attempt_terminals: None,
            attempt_work: None,
            workspace_work: None,
            relay: None,
            patience: Patience::default(),
            active_turns_token,
            attempts_token,
            tracker,
        }
    }

    #[must_use]
    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    #[must_use]
    pub fn with_model_access(mut self, model_access: Arc<dyn ModelAccessPort>) -> Self {
        self.model_access = Some(model_access);
        self
    }

    #[must_use]
    pub fn with_skills(mut self, skills: Arc<dyn SkillsPort>) -> Self {
        self.skills = Some(skills);
        self
    }

    #[must_use]
    pub fn with_connectors(mut self, connectors: Arc<dyn ConnectorsPort>) -> Self {
        self.connectors = Some(connectors);
        self
    }

    #[must_use]
    pub fn with_migration_blocked(mut self, reason: Option<DomainError>) -> Self {
        self.migration_blocked = reason;
        self
    }

    #[must_use]
    pub fn with_sigo_program(mut self, program: PathBuf) -> Self {
        self.sigo_program = Some(program);
        self
    }

    #[must_use]
    pub fn with_pictures(mut self, pictures: Arc<dyn PicturePort>) -> Self {
        self.pictures = Some(pictures);
        self
    }

    #[must_use]
    pub fn with_cli_session_folders(mut self, folders: CliSessionFolders) -> Self {
        self.cli_session_folders = folders;
        self
    }

    #[must_use]
    pub fn with_kept_cli_processes(mut self, keep: KeepCliProcesses) -> Self {
        self.keep_cli_processes = keep;
        self
    }

    #[must_use]
    pub fn with_attempt_executor(mut self, executor: Arc<dyn AttemptExecutor>) -> Self {
        self.attempt_executor = Some(executor);
        self
    }

    #[must_use]
    pub fn with_attempt_terminals(mut self, terminals: Arc<dyn AttemptTerminalsPort>) -> Self {
        self.attempt_terminals = Some(terminals);
        self
    }

    #[must_use]
    pub fn with_attempt_work(mut self, work: Arc<dyn AttemptWorkPort>) -> Self {
        self.attempt_work = Some(work);
        self
    }

    #[must_use]
    pub const fn with_patience(mut self, patience: Patience) -> Self {
        self.patience = patience;
        self
    }

    #[must_use]
    pub fn with_routines(mut self, routines: Arc<dyn RoutinesPort>) -> Self {
        self.routines = Some(routines);
        self
    }
}
