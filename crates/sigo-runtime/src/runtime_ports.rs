//! Port adapters wiring `sigo-bots` and the four capability crates to the Runtime shell.
use sigo_types::id::{
    BotId, ConnectionId, CredentialId, DecisionCardId, EnvironmentId, ModelId, RoutineId,
    RoutineProposalId, TurnId,
};

use std::sync::Arc;

use sigo_bots::{
    ActivityLease as BotActivityLease, ActivityPort as BotActivityPort, ConnectorsPort,
    ModelAccessPort, ProposalCardOpener, RoutinesPort, SkillsPort,
};
use sigo_connectors::{
    AccessStanding, CalledService, ConnectorToolInput, ConnectorToolResult, ConnectorsError,
    ConnectorsServiceState, ConversationKind, MissingAccess, ProposalGrant, ProposalRequest,
    ToolSearch, WantedAccess,
};
use sigo_model_access::ModelReadiness;
use sigo_model_access::{ModelAccessServiceState, ModelTargetError, ResolvedModelTarget};
use sigo_routines::RoutineSummary;
use sigo_routines::{
    ActivityLease as RoutineLease, AutomationError, BotDirectoryPort, BotRoutinesMigrationBundle,
    PreparedWebhookKeys, RepointedWebhookRoute, RoutineActivityPort, RoutinesServiceState,
    WebhookEndpointRecord,
};
use sigo_skills::{
    ActivityLease as SkillLease, ActivityPort, ExecutedSkillTool, PreprocessedSkillMessage,
    SkillsServiceState,
};
use sigo_store::StoreError;
use sigo_types::BoxFuture;
use sigo_types::error::DomainError;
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
    fn is_bot_active<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, Result<bool, DomainError>> {
        Box::pin(async move { self.store.require()?.is_bot_active(bot_id).await })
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
    fn proposal_model_ready(
        &self,
        tx: &rusqlite::Transaction<'_>,
        requested: &ModelId,
    ) -> Result<bool, StoreError> {
        self.state.proposal_model_ready(tx, requested)
    }

    fn assign_proposal_model(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        requested: Option<&ModelId>,
        now_ms: i64,
    ) -> Result<Option<ModelId>, StoreError> {
        self.state
            .assign_proposal_model(tx, bot_id, requested, now_ms)
    }
    fn auto_assign_ready_coding_plan<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(self.state.auto_assign_ready_coding_plan(bot_id))
    }

    fn model_readiness<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        Box::pin(self.state.model_readiness(bot_id))
    }

    fn resolve_model_target<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        Box::pin(self.state.resolve_model_target(bot_id))
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        cli_kind: &'a str,
        model: Option<&'a ModelId>,
        summary: &'a str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(self.state.report_cli_quota_exhausted(
            cli_kind,
            model,
            summary,
            resets_at,
            affected_bot_ids,
        ))
    }

    fn report_credential_runtime_failure<'a>(
        &'a self,
        credential_id: &'a CredentialId,
        status: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(
            self.state
                .report_credential_runtime_failure(credential_id, status),
        )
    }

    fn report_credential_limit<'a>(
        &'a self,
        credential_id: &'a CredentialId,
        summary: &'a str,
        resets_at: Option<UnixMs>,
        affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(self.state.report_credential_limit(
            credential_id,
            summary,
            resets_at,
            affected_bot_ids,
        ))
    }

    fn report_cli_signed_out<'a>(&'a self, cli_kind: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(self.state.report_cli_signed_out(cli_kind))
    }

    fn refresh_host_runtimes(&self, fresh: bool) -> BoxFuture<'_, ()> {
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
    fn proposal_skill(
        &self,
        tx: &rusqlite::Transaction<'_>,
        slug: &str,
    ) -> Result<Option<sigo_skills::ProposalSkill>, StoreError> {
        self.state.proposal_skill(tx, slug)
    }

    fn bind_proposal_skills_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        skills: &[sigo_skills::ProposalSkill],
    ) -> Result<Vec<String>, StoreError> {
        self.state.bind_proposal_skills_tx(tx, bot_id, skills)
    }

    fn bind_preset_official_skill_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        preset: &str,
    ) -> Result<(), StoreError> {
        self.state.bind_preset_official_skill_tx(tx, bot_id, preset)
    }

    fn delete_bot_bindings<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(self.state.delete_bot_bindings(bot_id))
    }

    fn preprocess_user_message<'a>(
        &'a self,
        bot_id: &'a BotId,
        text: &'a str,
    ) -> BoxFuture<'a, Option<PreprocessedSkillMessage>> {
        Box::pin(self.state.preprocess_user_message(bot_id, text))
    }

    fn prompt_section_for_bot<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, Option<String>> {
        Box::pin(self.state.prompt_section_for_bot(bot_id))
    }

    fn execute_read_skill<'a>(
        &'a self,
        bot_id: &'a BotId,
        args: &'a serde_json::Value,
    ) -> BoxFuture<'a, ExecutedSkillTool> {
        Box::pin(self.state.execute_read_skill(bot_id, args))
    }

    fn execute_save_skill<'a>(
        &'a self,
        bot_id: &'a BotId,
        turn_id: &'a TurnId,
        tainted: bool,
        args: &'a serde_json::Value,
    ) -> BoxFuture<'a, ExecutedSkillTool> {
        Box::pin(
            self.state
                .execute_save_skill(bot_id, turn_id, tainted, args),
        )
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
    fn called_service<'a>(
        &'a self,
        connection: &'a ConnectionId,
        tool: &'a str,
    ) -> BoxFuture<'a, Option<CalledService>> {
        Box::pin(self.state.called_service(connection, tool))
    }

    fn describe_connections<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<String, ConnectorsError>> {
        Box::pin(self.state.describe_connections(bot_id))
    }

    fn describe_proposal_connections(&self) -> BoxFuture<'_, Result<String, ConnectorsError>> {
        Box::pin(self.state.describe_proposal_connections())
    }
    fn resolve_proposal_grants<'a>(
        &'a self,
        requests: &'a [ProposalRequest],
    ) -> BoxFuture<'a, Result<Vec<ProposalGrant>, ConnectorsError>> {
        Box::pin(self.state.resolve_proposal_grants(requests))
    }
    fn grant_proposal_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot: &BotId,
        grant: &ProposalGrant,
        now_ms: i64,
    ) -> Result<sigo_connectors::ProposalGrantResult, StoreError> {
        self.state.grant_proposal_tx(tx, bot, grant, now_ms)
    }
    fn search_tools(&self, search: ToolSearch) -> BoxFuture<'_, Result<String, ConnectorsError>> {
        Box::pin(self.state.search_tools(search))
    }

    fn execute_tool(
        &self,
        conversation: ConversationKind,
        request: ConnectorToolInput,
    ) -> BoxFuture<'_, Result<ConnectorToolResult, ConnectorsError>> {
        Box::pin(self.state.execute_tool(conversation, request))
    }

    fn missing_access<'a>(
        &'a self,
        bot_id: &'a BotId,
        wanted: &'a WantedAccess,
    ) -> BoxFuture<'a, Result<Option<MissingAccess>, ConnectorsError>> {
        Box::pin(self.state.missing_access(bot_id, wanted))
    }

    fn access_standing<'a>(
        &'a self,
        bot_id: &'a BotId,
        missing: &'a MissingAccess,
    ) -> BoxFuture<'a, Result<AccessStanding, ConnectorsError>> {
        Box::pin(self.state.access_standing(bot_id, missing))
    }
}

pub(crate) struct RoutineStarter {
    pub bots: std::sync::Weak<sigo_bots::BotsServiceState>,
    pub state_dir: std::path::PathBuf,
}

impl sigo_routines::RoutineTurnPort for RoutineStarter {
    fn report_text(
        &self,
        db: &rusqlite::Connection,
        bot: &BotId,
        conversation: &sigo_types::id::ConversationId,
        turn: &TurnId,
    ) -> Result<String, StoreError> {
        sigo_bots::TurnStore::routine_report(db, bot, conversation, turn)
    }

    fn awaits_decision(
        &self,
        db: &rusqlite::Connection,
        bot: &BotId,
        turn: &TurnId,
    ) -> Result<bool, StoreError> {
        sigo_bots::TurnStore::awaits_decision(db, bot, turn)
    }
    fn remove_conversation_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        conversation: &sigo_types::id::ConversationId,
        deleting: bool,
    ) -> Result<bool, StoreError> {
        sigo_bots::TurnStore::remove_routine_conversation_tx(tx, conversation, deleting)
    }
    fn require_recovery(&self) -> std::io::Result<()> {
        sigo_host_state::set_routine_recovery(&self.state_dir, true)
    }

    fn conversations_removed(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if let Some(bots) = self.bots.upgrade() {
                bots.forget_deleted_conversations().await;
            }
        })
    }

    fn start(&self, turn: sigo_routines::RoutineTurn) -> BoxFuture<'_, Result<(), DomainError>> {
        Box::pin(async move {
            let bots = self.bots.upgrade().ok_or_else(|| {
                DomainError::new(
                    sigo_types::error::ErrorKind::Unavailable,
                    "runtime_unavailable",
                    "Restart Sigo to resume this Routine.",
                )
            })?;
            bots.turns.start_routine_turn(turn).await
        })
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
    fn recent_reports<'a>(
        &'a self,
        bot: &'a BotId,
        name: Option<String>,
    ) -> BoxFuture<'a, Result<Vec<sigo_routines::RecentReport>, DomainError>> {
        Box::pin(self.state.recent_reports(bot, name))
    }

    fn hit_conversations<'a>(
        &'a self,
        bot: &'a BotId,
        limit: u32,
    ) -> BoxFuture<'a, Result<Vec<sigo_routines::HitConversation>, DomainError>> {
        Box::pin(self.state.hit_conversations(bot, limit))
    }

    fn list_routines_for_bot<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<Vec<RoutineSummary>, DomainError>> {
        Box::pin(self.state.list_routines_for_bot(bot_id))
    }

    fn is_bot_routine_muted<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<bool, DomainError>> {
        Box::pin(self.state.is_bot_routine_muted(bot_id))
    }

    fn webhook_endpoint_for_routine<'a>(
        &'a self,
        routine_id: &'a RoutineId,
    ) -> BoxFuture<'a, Result<Option<WebhookEndpointRecord>, DomainError>> {
        Box::pin(self.state.webhook_endpoint_for_routine(routine_id))
    }

    fn apply_proposal_by_card_id<'a>(
        &'a self,
        card_id: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<(), AutomationError>> {
        Box::pin(async move { self.state.apply_proposal_by_card_id(card_id).await })
    }

    fn reject_proposal_by_card_id<'a>(&'a self, card_id: &'a DecisionCardId) -> BoxFuture<'a, ()> {
        Box::pin(self.state.reject_proposal_by_card_id(card_id))
    }

    fn propose_create_from_tool<'a>(
        &'a self,
        bot_id: &'a BotId,
        args: &'a serde_json::Value,
        open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>> {
        Box::pin(self.state.propose_create_from_tool(bot_id, args, open_card))
    }

    fn propose_update_from_tool<'a>(
        &'a self,
        args: &'a serde_json::Value,
        open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>> {
        Box::pin(self.state.propose_update_from_tool(args, open_card))
    }

    fn propose_delete_from_tool<'a>(
        &'a self,
        args: &'a serde_json::Value,
        open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>> {
        Box::pin(self.state.propose_delete_from_tool(args, open_card))
    }

    fn insert_bot_proposal_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        trigger: sigo_routines::RoutineTrigger,
        name: &str,
        instructions: &str,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        self.state
            .insert_bot_proposal_tx(tx, bot_id, trigger, name, instructions, now_ms)
    }

    fn import_migration_routines_tx(
        &self,
        tx: &rusqlite::Connection,
        env_id: &EnvironmentId,
        bot_id: &BotId,
        bundle: &BotRoutinesMigrationBundle,
        prepared_keys: &std::collections::HashMap<RoutineId, PreparedWebhookKeys>,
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

    fn refresh_next_wake(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.state.routine_created().await;
        })
    }
}
