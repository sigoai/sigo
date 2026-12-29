//! Shared constructor-wired Bot aggregate state: stores, material files, clock, activity leases,
//! and the revisioned live stream event bus (ADR-0082).
use sigo_types::id::{BotId, EnvironmentId};

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use crate::records::{BotDocument, BotSummary};
use serde_json::Value;
use sigo_coding_plans::model_readiness_to_json;
use sigo_types::time::Clock;
use tokio::sync::broadcast;

use crate::config::{ActivityPort, ModelAccessPort};
use crate::conversions::first_bot_to_json;
use crate::files::BotFileStore;
use crate::store::{BotStore, BotsStore};
use crate::turns::store::TurnStore;
use crate::turns::{StreamEventEnvelope, bot_document_to_json, bot_summary_to_json};

pub(crate) struct BotCore {
    pub environment_id: EnvironmentId,
    pub environment_name: Option<String>,
    pub store: BotsStore,
    pub bot_store: BotStore,
    pub turn_store: TurnStore,
    pub files: BotFileStore,
    pub state_dir: PathBuf,
    pub clock: Arc<dyn Clock>,
    pub activity: Arc<dyn ActivityPort>,
    pub model_access: Option<Arc<dyn ModelAccessPort>>,
    revision: AtomicI64,
    events_tx: broadcast::Sender<StreamEventEnvelope>,
}

impl BotCore {
    pub(crate) fn new(
        environment_id: EnvironmentId,
        environment_name: Option<String>,
        store: BotsStore,
        state_dir: &Path,
        clock: Arc<dyn Clock>,
        activity: Arc<dyn ActivityPort>,
        model_access: Option<Arc<dyn ModelAccessPort>>,
    ) -> Arc<Self> {
        let sqlite = store.sqlite().clone();
        let bot_store = store.inner().clone();
        let turn_store = TurnStore::new(sqlite);
        let files = BotFileStore::new(state_dir.join("bots"));
        let (events_tx, _) = broadcast::channel(512);
        Arc::new(Self {
            environment_id,
            environment_name,
            store,
            bot_store,
            turn_store,
            files,
            state_dir: state_dir.to_owned(),
            clock,
            activity,
            model_access,
            revision: AtomicI64::new(1),
            events_tx,
        })
    }

    pub(crate) fn now_ms(&self) -> i64 {
        self.clock.now().0
    }

    pub(crate) fn next_revision(&self) -> i64 {
        self.revision.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub(crate) fn current_revision(&self) -> i64 {
        self.revision.load(Ordering::Acquire)
    }

    pub(crate) fn subscribe(&self) -> broadcast::Receiver<StreamEventEnvelope> {
        self.events_tx.subscribe()
    }

    pub(crate) fn emit_event(
        &self,
        kind: &str,
        revision: i64,
        bot_id: Option<&BotId>,
        payload: &Value,
    ) {
        let mut payload = payload.clone();
        if let Some(bot_id) = bot_id
            && matches!(
                kind,
                "conversation_item"
                    | "decision_card_updated"
                    | "turn_finished"
                    | "part_started"
                    | "part_delta"
                    | "part_reset"
                    | "part_completed"
            )
        {
            let conversation_id = payload
                .get("item")
                .or_else(|| payload.get("card"))
                .and_then(|entry| entry.get("conversationId"))
                .or_else(|| payload.get("conversationId"))
                .cloned()
                .unwrap_or_else(|| {
                    serde_json::json!(sigo_types::id::ConversationId::owner(bot_id))
                });
            if let Some(fields) = payload.as_object_mut() {
                fields.insert("conversationId".to_owned(), conversation_id);
            }
        }
        if let Ok(event_json) = serde_json::to_string(&payload) {
            let _ = self.events_tx.send(StreamEventEnvelope {
                kind: kind.to_owned(),
                revision,
                bot_id: bot_id.map(ToOwned::to_owned),
                event_json,
            });
        }
    }

    pub(crate) async fn emit_bots_updated(&self) {
        if let Ok(bots) = self.bot_store.list_bots().await {
            let rev = self.next_revision();
            let bots_json: Vec<Value> = bots.iter().map(bot_summary_to_json).collect();
            let mut event = serde_json::json!({
                "kind": "bots_updated",
                "revision": rev,
                "bots": bots_json,
            });
            self.describe_first_bot(&bots, &mut event).await;
            self.emit_event("bots_updated", rev, None, &event);
        }
    }

    /// The model readiness of the first Bot; `None` while it is not known.
    pub(crate) async fn first_bot_readiness(&self) -> Option<Value> {
        let readiness = self.model_access.as_ref()?.first_bot_model().await?;
        Some(model_readiness_to_json(&readiness))
    }

    /// A computer without a Bot has a first one that does not exist yet (ADR-0118).
    pub(crate) async fn describe_first_bot(&self, bots: &[BotSummary], event: &mut Value) {
        if bots.is_empty()
            && let Some(fields) = event.as_object_mut()
        {
            let first = first_bot_to_json(self.first_bot_readiness().await);
            fields.insert("firstBot".to_owned(), first);
        }
    }

    pub(crate) fn emit_documents_updated(
        &self,
        bot_id: &BotId,
        bot: &BotSummary,
        documents: &[BotDocument],
    ) {
        let rev = self.next_revision();
        let docs_json: Vec<Value> = documents.iter().map(bot_document_to_json).collect();
        self.emit_event(
            "documents_updated",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "documents_updated",
                "revision": rev,
                "botId": bot.id,
                "documents": docs_json,
                "bot": bot_summary_to_json(bot),
            }),
        );
    }

    pub(crate) async fn emit_bot_deleted(&self, bot_id: &BotId) {
        let rev = self.next_revision();
        self.emit_event(
            "bot_deleted",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "bot_deleted",
                "revision": rev,
                "botId": bot_id,
            }),
        );
        self.emit_bots_updated().await;
    }
}
