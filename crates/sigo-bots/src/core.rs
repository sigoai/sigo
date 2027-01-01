//! Shared constructor-wired Bot aggregate state: stores, material files, clock, activity leases,
//! and the revisioned live stream event bus (ADR-0082).
use sigo_types::id::{AttachmentId, BotId, ConversationId, EnvironmentId};

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use crate::records::{BotConversationItem, BotDocument, BotSummary};
use serde_json::Value;
use sigo_types::time::Clock;
use tokio::sync::broadcast;

use crate::attachments::{
    Attachment, AttachmentBytes, AttachmentError, Attachments, PicturePort, PicturesSeen,
    StageAttachment,
};
use crate::cli_sessions::{CliSessionFolders, CliSessions, Left, SessionsOfTurn};
use crate::config::ActivityPort;
use crate::files::BotFileStore;
use crate::memory::BotMemory;
use crate::store::{BotStore, BotsStore};
use crate::turns::adapters::codex_server::CodexServers;
use crate::turns::adapters::kept::{KeepCliProcesses, KeptSessions};
use crate::turns::store::TurnStore;
use crate::turns::{
    StreamEventEnvelope, bot_document_to_json, bot_item_to_json, bot_summary_to_json,
};

pub(crate) struct BotCore {
    pub environment_id: EnvironmentId,
    pub environment_name: Option<String>,
    pub store: BotsStore,
    pub bot_store: BotStore,
    pub turn_store: TurnStore,
    pub files: BotFileStore,
    pub memory: BotMemory,
    pub attachments: Arc<Attachments>,
    pub cli_sessions: Arc<CliSessions>,
    pub kept_sessions: Arc<KeptSessions>,
    pub codex: Arc<CodexServers>,
    pub state_dir: PathBuf,
    pub clock: Arc<dyn Clock>,
    pub activity: Arc<dyn ActivityPort>,
    revision: AtomicI64,
    events_tx: broadcast::Sender<StreamEventEnvelope>,
}

impl BotCore {
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(crate) fn new(
        environment_id: EnvironmentId,
        environment_name: Option<String>,
        store: BotsStore,
        state_dir: &Path,
        clock: Arc<dyn Clock>,
        activity: Arc<dyn ActivityPort>,
        pictures: Arc<dyn PicturePort>,
        cli_session_folders: CliSessionFolders,
        keep_cli_processes: KeepCliProcesses,
    ) -> Arc<Self> {
        let sqlite = store.sqlite().clone();
        let bot_store = store.inner().clone();
        let turn_store = TurnStore::new(sqlite.clone());
        let files = BotFileStore::new(state_dir.join("bots"));
        let codex = Arc::new(CodexServers::new());
        let kept_sessions = Arc::new(KeptSessions::new(
            keep_cli_processes,
            Arc::clone(&activity),
            Arc::clone(&codex),
        ));
        let cli_sessions = CliSessions::new(
            sqlite.clone(),
            cli_session_folders,
            Arc::clone(&clock),
            Arc::clone(&kept_sessions),
        );
        let attachments = Arc::new(Attachments::new(sqlite, files.clone(), pictures));
        let memory = BotMemory::new(files.clone(), bot_store.clone());
        let (events_tx, _) = broadcast::channel(512);
        Arc::new(Self {
            environment_id,
            environment_name,
            store,
            bot_store,
            turn_store,
            files,
            memory,
            attachments,
            cli_sessions: Arc::new(cli_sessions),
            kept_sessions,
            codex,
            state_dir: state_dir.to_owned(),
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
        let mut payload = payload.clone();
        if bot_id.is_some()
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
                .cloned();
            if let Some(conversation_id) = conversation_id
                && let Some(fields) = payload.as_object_mut()
            {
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

    /// Stores an Attachment and tells the clients which older ones had to go for it.
    pub(crate) async fn stage_attachment(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        new: StageAttachment<'_>,
    ) -> Result<Attachment, AttachmentError> {
        let now_ms = self.now_ms();
        let staged = self.attachments.stage(bot, conversation, new, now_ms).await;
        let (attachment, changed) = staged?;
        if !changed.is_empty() {
            self.emit_changed_items(&changed).await;
        }
        Ok(attachment)
    }

    /// Deletes the files of Attachments and the session files of CLIs that conversations which are gone
    /// left on the disk. The next start does it otherwise.
    pub(crate) async fn forget_deleted_conversations(&self) {
        if let Err(error) = self.attachments.delete_unrecorded().await {
            tracing::warn!(%error, "Files of deleted conversations could not be deleted");
        }
        self.cli_sessions.sweep().await;
    }

    /// `pictures` from before the messages of the turn were read. `goes_on` when the next turn of the
    /// conversation goes on in the session of this one.
    pub(crate) fn sessions_of_turn(
        &self,
        conversation: &ConversationId,
        pictures: &PicturesSeen,
        goes_on: bool,
    ) -> SessionsOfTurn {
        SessionsOfTurn::new(&self.cli_sessions, conversation, pictures, goes_on)
    }

    /// The owner removes an Attachment, see [`Attachments::remove`]. Also returns the CLIs that may
    /// keep a copy of it in the files of their sessions.
    pub(crate) async fn remove_attachment(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        id: &AttachmentId,
    ) -> Result<(Option<BotConversationItem>, BTreeSet<&'static str>), AttachmentError> {
        // From before the removal, or another sweep could find first what this one has to report.
        let sweeper = self.cli_sessions.sweeper().await;
        let item = self.attachments.remove(bot, conversation, id).await?;
        let left = sweeper.sweep().await?.into_iter();
        let left = left.filter(|left| left.conversation == *conversation);
        Ok((item, left.map(|Left { agent, .. }| agent).collect()))
    }

    pub(crate) fn emit_card_updated(
        &self,
        card: &crate::turns::store::DecisionCardView,
        bot: &BotSummary,
    ) {
        let rev = self.next_revision();
        self.emit_event(
            "decision_card_updated",
            rev,
            Some(&card.bot_id),
            &serde_json::json!({
                "kind": "decision_card_updated",
                "revision": rev,
                "botId": card.bot_id,
                "card": card,
                "bot": bot_summary_to_json(bot),
            }),
        );
    }

    /// Items that are older than what they hold now, and the open proposals that name what changed.
    /// A client replaces the one of the Main conversation with the same id, and reads an open Outside
    /// conversation again.
    pub(crate) async fn emit_changed_items(&self, items: &[BotConversationItem]) {
        for item in items {
            let rev = self.next_revision();
            self.emit_event(
                "conversation_item",
                rev,
                Some(&item.bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": item.bot_id,
                    "item": bot_item_to_json(item),
                }),
            );
        }
        let gone: Vec<_> = items
            .iter()
            .flat_map(|item| &item.attachments)
            .filter(|attachment| matches!(attachment.bytes, AttachmentBytes::Removed { .. }))
            .map(|attachment| attachment.id.clone())
            .collect();
        match self.turn_store.open_proposals_naming(gone).await {
            Ok(changed) => {
                for (card, bot) in &changed {
                    self.emit_card_updated(card, bot);
                }
            }
            Err(error) => tracing::warn!(%error, "An open proposal was not sent again"),
        }
        self.emit_bots_updated().await;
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
