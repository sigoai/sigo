//! Construction-time configuration and narrow constructor-injected Ports for `sigo-bots`.

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use rusqlite::Connection;
use serde_json::Value;
use sigo_connectors::{BotConnectorTools, ConnectorsError};
use sigo_model_access::{ModelTargetError, ResolvedModelTarget};
use sigo_protocol::connectors::v1::{ExecuteConnectorToolRequest, ExecuteConnectorToolResponse};
use sigo_protocol::model_access::v1::ModelReadiness;
use sigo_protocol::routines::v1::RoutineSummary;
use sigo_routines::{
    AutomationError, BotRoutinesMigrationBundle, PreparedWebhookKeys, RepointedWebhookRoute,
    WebhookEndpointRecord,
};
use sigo_rpc::Trailer;
use sigo_skills::{ExecutedSkillTool, PreprocessedSkillMessage};
use sigo_store::StoreError;
use sigo_types::error::DomainError;
use sigo_types::id::BotId;
use sigo_types::time::{Clock, SystemClock, UnixMs};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::attempts::AttemptExecutor;
use crate::foreman::{AttemptTerminalsPort, QUIET_AFTER};
use crate::store::BotsStore;

/// RAII lease guard keeping the owning Runtime process from idle-exiting during Bot work.
pub type ActivityLease = Box<dyn Send + Sync + 'static>;

/// Narrow port for Runtime activity leases.
pub trait ActivityPort: Send + Sync + 'static {
    fn acquire_lease(&self) -> ActivityLease;
}

/// Narrow port for Model Access readiness, target resolution, and quota reporting.
pub trait ModelAccessPort: Send + Sync + 'static {
    fn auto_assign_ready_coding_plan(&self, bot_id: &BotId);
    fn model_readiness(&self, bot_id: &BotId) -> ModelReadiness;
    fn resolve_model_target(&self, bot_id: &BotId)
    -> Result<ResolvedModelTarget, ModelTargetError>;
    fn report_cli_quota_exhausted(
        &self,
        cli_kind: &str,
        summary: &str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<String>,
    );
    fn report_credential_runtime_failure(&self, credential_id: &str, status: &str);
    fn refresh_host_runtimes(&self, fresh: bool) -> Pin<Box<dyn Future<Output = ()> + Send + '_>>;
}

/// Narrow port for Skill bindings, message preprocessing, and skill tool execution.
pub trait SkillsPort: Send + Sync + 'static {
    fn bind_preset_official_skill(&self, bot_id: &str, preset: &str);
    fn delete_bot_bindings(&self, bot_id: &str);
    fn preprocess_user_message(&self, bot_id: &str, text: &str)
    -> Option<PreprocessedSkillMessage>;
    fn prompt_section_for_bot(&self, bot_id: &str) -> Option<String>;
    fn execute_read_skill(&self, bot_id: &str, args: &Value) -> ExecutedSkillTool;
    fn execute_save_skill(
        &self,
        bot_id: &str,
        turn_id: &str,
        tainted: bool,
        args: &Value,
    ) -> ExecutedSkillTool;
}

/// Narrow port for Connector tool discovery and execution on the Bot brain path.
pub trait ConnectorsPort: Send + Sync + 'static {
    fn bot_tools(&self, bot_id: &str) -> Result<BotConnectorTools, ConnectorsError>;
    fn execute_tool<'a>(
        &'a self,
        request: ExecuteConnectorToolRequest,
    ) -> Pin<Box<dyn Future<Output = Result<ExecuteConnectorToolResponse, Trailer>> + Send + 'a>>;
}

/// Callback invoked by Routine proposal tools to open a Settings Decision card.
pub type ProposalCardOpener<'a> =
    dyn Fn(&str, &Value) -> Result<String, AutomationError> + Send + Sync + 'a;

/// Narrow port for Routines listing, conversational automation proposals, and migration.
pub trait RoutinesPort: Send + Sync + 'static {
    fn list_routines_for_bot(&self, bot_id: &str) -> Result<Vec<RoutineSummary>, DomainError>;
    fn is_bot_routine_muted(&self, bot_id: &str) -> Result<bool, DomainError>;
    fn webhook_endpoint_for_routine(
        &self,
        routine_id: &str,
    ) -> Result<Option<WebhookEndpointRecord>, DomainError>;
    fn apply_proposal_by_card_id<'a>(
        &'a self,
        card_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), AutomationError>> + Send + 'a>>;
    fn reject_proposal_by_card_id(&self, card_id: &str);
    fn propose_create_from_tool(
        &self,
        bot_id: &str,
        args: &Value,
        open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError>;
    fn propose_update_from_tool(
        &self,
        args: &Value,
        open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError>;
    fn propose_delete_from_tool(
        &self,
        args: &Value,
        open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError>;
    fn import_migration_routines_tx(
        &self,
        tx: &Connection,
        env_id: &str,
        bot_id: &str,
        bundle: &BotRoutinesMigrationBundle,
        prepared_keys: &HashMap<String, PreparedWebhookKeys>,
        timestamp: i64,
    ) -> Result<Vec<RepointedWebhookRoute>, StoreError>;
    fn refresh_next_wake(&self);
}

/// Immutable dependencies and configuration for the Bots domain aggregate.
#[derive(Clone)]
pub struct Config {
    pub store: BotsStore,
    pub state_dir: PathBuf,
    pub environment_id: String,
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
    /// The `sigo` that agents report with. `None` for the running program.
    pub sigo_program: Option<PathBuf>,
    /// Carries out the effects of Attempts. `None` for real terminals in the local `herdr-core`.
    pub attempt_executor: Option<Arc<dyn AttemptExecutor>>,
    /// Reads and types in the terminals of Attempts. Without it a Bot does not see what they show.
    pub attempt_terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    /// How long an agent can do nothing before Sigo asks where its report is.
    pub quiet_after: Duration,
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
        environment_id: impl Into<String>,
        environment_name: Option<String>,
        store: BotsStore,
        activity: Arc<dyn ActivityPort>,
        active_turns_token: CancellationToken,
        attempts_token: CancellationToken,
        tracker: TaskTracker,
    ) -> Self {
        Self {
            state_dir: state_dir.into(),
            environment_id: environment_id.into(),
            environment_name,
            store,
            clock: Arc::new(SystemClock),
            activity,
            model_access: None,
            skills: None,
            connectors: None,
            routines: None,
            migration_blocked: None,
            sigo_program: None,
            attempt_executor: None,
            attempt_terminals: None,
            quiet_after: QUIET_AFTER,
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
    pub const fn with_quiet_after(mut self, quiet_after: Duration) -> Self {
        self.quiet_after = quiet_after;
        self
    }

    #[must_use]
    pub fn with_routines(mut self, routines: Arc<dyn RoutinesPort>) -> Self {
        self.routines = Some(routines);
        self
    }
}
