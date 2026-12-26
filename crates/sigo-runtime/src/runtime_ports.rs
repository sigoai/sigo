//! Port adapters wiring `sigo-bots` and the four capability crates to the Runtime shell.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use sigo_bots::{
    ActivityLease as BotActivityLease, ActivityPort as BotActivityPort, ConnectorsPort,
    ModelAccessPort, ProposalCardOpener, RoutinesPort, SkillsPort,
};
use sigo_connectors::{
    BotConnectorTools, ConnectorsError, ConnectorsServiceState, ConversationKind,
};
use sigo_model_access::{ModelAccessServiceState, ModelTargetError, ResolvedModelTarget};
use sigo_protocol::connectors::v2::{ExecuteConnectorToolRequest, ExecuteConnectorToolResponse};
use sigo_protocol::model_access::v1::ModelReadiness;
use sigo_protocol::routines::v1::RoutineSummary;
use sigo_routines::{
    ActivityLease as RoutineLease, AutomationError, BotDirectoryPort, BotRoutinesMigrationBundle,
    PreparedWebhookKeys, RepointedWebhookRoute, RoutineActivityPort, RoutinesServiceState,
    WebhookEndpointRecord,
};
use sigo_rpc::Trailer;
use sigo_skills::{
    ActivityLease as SkillLease, ActivityPort, ExecutedSkillTool, PreprocessedSkillMessage,
    SkillsServiceState,
};
use sigo_store::StoreError;
use sigo_types::error::DomainError;
use sigo_types::id::BotId;
use sigo_types::time::UnixMs;

use crate::namespace::Namespace;
use crate::wake::RuntimeActivityTracker;

impl RoutineActivityPort for RuntimeActivityTracker {
    fn acquire_lease(&self) -> RoutineLease {
        Box::new(RuntimeActivityTracker::acquire_lease(self))
    }

    fn set_next_wake_at_ms(&self, wake_at: Option<UnixMs>) {
        RuntimeActivityTracker::set_next_wake_at_ms(self, wake_at.map(|t| t.0));
    }
}

impl ActivityPort for RuntimeActivityTracker {
    fn acquire_lease(&self) -> SkillLease {
        Box::new(RuntimeActivityTracker::acquire_lease(self))
    }
}

impl BotActivityPort for RuntimeActivityTracker {
    fn acquire_lease(&self) -> BotActivityLease {
        Box::new(RuntimeActivityTracker::acquire_lease(self))
    }
}

/// Reads Bot activity through the Runtime-owned `BotsStore` without exposing store queries.
pub(crate) struct BotStoreDirectory {
    store: Namespace<sigo_bots::BotsStore>,
}

impl BotStoreDirectory {
    pub(crate) fn new(store: Namespace<sigo_bots::BotsStore>) -> Self {
        Self { store }
    }
}

impl BotDirectoryPort for BotStoreDirectory {
    fn is_bot_active(&self, bot_id: &BotId) -> Result<bool, DomainError> {
        self.store.require()?.is_bot_active(bot_id)
    }
}

/// Adapts `ModelAccessServiceState` to the Bots `ModelAccessPort`.
pub(crate) struct ModelAccessAdapter {
    state: Arc<ModelAccessServiceState>,
}

impl ModelAccessAdapter {
    pub(crate) fn new(state: Arc<ModelAccessServiceState>) -> Self {
        Self { state }
    }
}

impl ModelAccessPort for ModelAccessAdapter {
    fn auto_assign_ready_coding_plan(&self, bot_id: &BotId) {
        self.state.auto_assign_ready_coding_plan(bot_id);
    }

    fn model_readiness(&self, bot_id: &BotId) -> ModelReadiness {
        self.state.model_readiness(bot_id)
    }

    fn resolve_model_target(
        &self,
        bot_id: &BotId,
    ) -> Result<ResolvedModelTarget, ModelTargetError> {
        self.state.resolve_model_target(bot_id)
    }

    fn report_cli_quota_exhausted(
        &self,
        cli_kind: &str,
        summary: &str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<String>,
    ) {
        self.state
            .report_cli_quota_exhausted(cli_kind, summary, resets_at, affected_bot_ids);
    }

    fn report_credential_runtime_failure(&self, credential_id: &str, status: &str) {
        self.state
            .report_credential_runtime_failure(credential_id, status);
    }

    fn refresh_host_runtimes(&self, fresh: bool) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        Box::pin(async move {
            let _ = self.state.refresh_host_runtimes(fresh).await;
        })
    }
}

/// Adapts `SkillsServiceState` to the Bots `SkillsPort`.
pub(crate) struct SkillsAdapter {
    state: Arc<SkillsServiceState>,
}

impl SkillsAdapter {
    pub(crate) fn new(state: Arc<SkillsServiceState>) -> Self {
        Self { state }
    }
}

impl SkillsPort for SkillsAdapter {
    fn bind_preset_official_skill(&self, bot_id: &str, preset: &str) {
        self.state.bind_preset_official_skill(bot_id, preset);
    }

    fn delete_bot_bindings(&self, bot_id: &str) {
        self.state.delete_bot_bindings(bot_id);
    }

    fn preprocess_user_message(
        &self,
        bot_id: &str,
        text: &str,
    ) -> Option<PreprocessedSkillMessage> {
        self.state.preprocess_user_message(bot_id, text)
    }

    fn prompt_section_for_bot(&self, bot_id: &str) -> Option<String> {
        self.state.prompt_section_for_bot(bot_id)
    }

    fn execute_read_skill(&self, bot_id: &str, args: &serde_json::Value) -> ExecutedSkillTool {
        self.state.execute_read_skill(bot_id, args)
    }

    fn execute_save_skill(
        &self,
        bot_id: &str,
        turn_id: &str,
        tainted: bool,
        args: &serde_json::Value,
    ) -> ExecutedSkillTool {
        self.state
            .execute_save_skill(bot_id, turn_id, tainted, args)
    }
}

/// Adapts `ConnectorsServiceState` to the Bots `ConnectorsPort`.
pub(crate) struct ConnectorsAdapter {
    state: Arc<ConnectorsServiceState>,
}

impl ConnectorsAdapter {
    pub(crate) fn new(state: Arc<ConnectorsServiceState>) -> Self {
        Self { state }
    }
}

impl ConnectorsPort for ConnectorsAdapter {
    fn bot_tools(&self, bot_id: &str) -> Result<BotConnectorTools, ConnectorsError> {
        self.state.bot_tools(bot_id)
    }

    fn execute_tool<'a>(
        &'a self,
        request: ExecuteConnectorToolRequest,
    ) -> Pin<Box<dyn Future<Output = Result<ExecuteConnectorToolResponse, Trailer>> + Send + 'a>>
    {
        // Every turn belongs to the owner's conversation until Outside conversations exist (SIGO-1338).
        Box::pin(self.state.execute_tool(ConversationKind::Owner, request))
    }
}

/// Adapts `RoutinesServiceState` to the Bots `RoutinesPort`.
pub(crate) struct RoutinesAdapter {
    state: Arc<RoutinesServiceState>,
}

impl RoutinesAdapter {
    pub(crate) fn new(state: Arc<RoutinesServiceState>) -> Self {
        Self { state }
    }
}

impl RoutinesPort for RoutinesAdapter {
    fn list_routines_for_bot(&self, bot_id: &str) -> Result<Vec<RoutineSummary>, DomainError> {
        self.state.list_routines_for_bot(bot_id)
    }

    fn is_bot_routine_muted(&self, bot_id: &str) -> Result<bool, DomainError> {
        self.state.is_bot_routine_muted(bot_id)
    }

    fn webhook_endpoint_for_routine(
        &self,
        routine_id: &str,
    ) -> Result<Option<WebhookEndpointRecord>, DomainError> {
        self.state.webhook_endpoint_for_routine(routine_id)
    }

    fn apply_proposal_by_card_id<'a>(
        &'a self,
        card_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), AutomationError>> + Send + 'a>> {
        Box::pin(async move { self.state.apply_proposal_by_card_id(card_id).await })
    }

    fn reject_proposal_by_card_id(&self, card_id: &str) {
        self.state.reject_proposal_by_card_id(card_id);
    }

    fn propose_create_from_tool(
        &self,
        bot_id: &str,
        args: &serde_json::Value,
        open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError> {
        self.state
            .propose_create_from_tool(bot_id, args, |proposal_id, payload| {
                open_card(proposal_id, payload)
            })
    }

    fn propose_update_from_tool(
        &self,
        args: &serde_json::Value,
        open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError> {
        self.state
            .propose_update_from_tool(args, |proposal_id, payload| open_card(proposal_id, payload))
    }

    fn propose_delete_from_tool(
        &self,
        args: &serde_json::Value,
        open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError> {
        self.state
            .propose_delete_from_tool(args, |proposal_id, payload| open_card(proposal_id, payload))
    }

    fn import_migration_routines_tx(
        &self,
        tx: &rusqlite::Connection,
        env_id: &str,
        bot_id: &str,
        bundle: &BotRoutinesMigrationBundle,
        prepared_keys: &std::collections::HashMap<String, PreparedWebhookKeys>,
        timestamp: i64,
    ) -> Result<Vec<RepointedWebhookRoute>, StoreError> {
        self.state.import_migration_routines_tx(
            tx,
            env_id,
            bot_id,
            bundle,
            prepared_keys,
            timestamp,
        )
    }

    fn refresh_next_wake(&self) {
        let _ = self.state.refresh_next_wake();
    }
}
