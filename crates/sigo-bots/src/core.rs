//! Shared constructor-wired Bot aggregate state: stores, material files, clock, activity leases,
//! and the revisioned live stream event bus (ADR-0082).
use sigo_types::id::{BotId, EnvironmentId};

use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use serde_json::Value;
use sigo_protocol::bots::v1::{BotDocument, BotSummary};
use sigo_types::time::Clock;
use tokio::sync::broadcast;

use crate::config::ActivityPort;
use crate::files::BotFileStore;
use crate::proofs::store::ProofStore;
use crate::store::{BotStore, BotsStore};
use crate::tasks::store::TaskStore;
use crate::turns::store::TurnStore;
use crate::turns::{StreamEventEnvelope, bot_document_to_json, bot_summary_to_json};

pub(crate) struct BotCore {
    pub state_dir: std::path::PathBuf,
    pub environment_id: EnvironmentId,
    pub environment_name: Option<String>,
    pub store: BotsStore,
    pub bot_store: BotStore,
    pub turn_store: TurnStore,
    pub task_store: TaskStore,
    pub proof_store: ProofStore,
    pub files: BotFileStore,
    pub clock: Arc<dyn Clock>,
    pub activity: Arc<dyn ActivityPort>,
    revision: AtomicI64,
    events_tx: broadcast::Sender<StreamEventEnvelope>,
}

impl BotCore {
    pub(crate) fn new(
        environment_id: EnvironmentId,
        environment_name: Option<String>,
        store: BotsStore,
        state_dir: &std::path::Path,
        clock: Arc<dyn Clock>,
        activity: Arc<dyn ActivityPort>,
    ) -> Arc<Self> {
        let sqlite = store.sqlite().clone();
        let bot_store = store.inner().clone();
        let turn_store = TurnStore::new(sqlite.clone());
        let task_store = TaskStore::new(sqlite.clone(), environment_id.clone());
        let proof_store = ProofStore::new(sqlite, environment_id.clone());
        let files = BotFileStore::new(state_dir.join("bots"));
        let (events_tx, _) = broadcast::channel(512);
        Arc::new(Self {
            state_dir: state_dir.to_path_buf(),
            environment_id,
            environment_name,
            store,
            bot_store,
            turn_store,
            task_store,
            proof_store,
            files,
            clock,
            activity,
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
        if let Ok(event_json) = serde_json::to_string(payload) {
            let _ = self.events_tx.send(StreamEventEnvelope {
                kind: kind.to_owned(),
                revision,
                bot_id: bot_id.map(ToOwned::to_owned),
                event_json,
            });
        }
    }

    pub(crate) fn emit_raw_event(
        &self,
        kind: &str,
        revision: i64,
        bot_id: Option<&BotId>,
        payload: &Value,
    ) {
        self.emit_event(kind, revision, bot_id, payload);
    }

    pub(crate) async fn emit_bots_updated(&self) {
        if let Ok(bots) = self.bot_store.list_bots().await {
            let rev = self.next_revision();
            let bots_json: Vec<Value> = bots.iter().map(bot_summary_to_json).collect();
            self.emit_event(
                "bots_updated",
                rev,
                None,
                &serde_json::json!({
                    "kind": "bots_updated",
                    "revision": rev,
                    "bots": bots_json,
                }),
            );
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
