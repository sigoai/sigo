//! E2E-encrypted Bot snapshot publisher (hot window + generational R2 cold archive pages +
//! offline migration snapshots) with zero plaintext on Service/Relay (ADR-0030, ADR-0072, SIGO-867).
use sigo_types::BoxFuture;
use sigo_types::id::{ArchivePageId, BotId, SnapshotKeyId};

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Value, json};
use sigo_service_client::{
    BotMigrationSnapshotUpload, BotPresenceSnapshotUpload, BotReadArchivePageUpload,
    BotReadSnapshotUpload,
};
use sigo_service_client::{RuntimeRelay, RuntimeRelayClient};
use sigo_store::StoreError;
use sigo_types::error::{DomainError, IntoDomainError};
use sigo_types::sync::MutexExt;
use thiserror::Error;
use tokio::sync::{Mutex as AsyncMutex, Notify, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::BOT_CONVERSATION_PROTOCOL_VERSION;
use crate::bots_service::BotsServiceState;
use crate::records::OutsideConversation;
use crate::snapshots::crypto::{
    MAX_READ_SNAPSHOT_JSON_BYTES, SnapshotCryptoError, SnapshotKeyMaterial, StoredSnapshotKey,
    bot_archive_page_aad, bot_migration_snapshot_aad, bot_presence_snapshot_aad,
    bot_read_snapshot_aad, encrypt_e2e_json, load_or_create_snapshot_key, sha256_hex_str,
    snapshot_read_token, write_snapshot_key,
};
use crate::snapshots::migration::build_migration_bundle;
use crate::turns::{bot_document_to_json, bot_item_to_json, bot_summary_to_json};
use sigo_types::id::{ConversationId, RoutineHitId, RoutineId, TurnId};

#[derive(Debug, Default)]
pub struct PublishResult {
    pub published: bool,
    pub presence_seq: Option<i64>,
    pub bots_published: u32,
}

pub const DEFAULT_HOT_WINDOW_SIZE: usize = 80;
pub const DEFAULT_ARCHIVE_PAGE_SIZE: usize = 40;
pub const DEFAULT_PUBLISH_DEBOUNCE_MS: u64 = 250;

pub(crate) const ENV_SNAPSHOT_HOT_WINDOW: &str = "SIGO_BOT_SNAPSHOT_HOT_WINDOW";
pub(crate) const ENV_SNAPSHOT_ARCHIVE_PAGE_SIZE: &str = "SIGO_BOT_SNAPSHOT_ARCHIVE_PAGE_SIZE";
pub(crate) const ENV_SNAPSHOT_DEBOUNCE_MS: &str = "SIGO_BOT_SNAPSHOT_DEBOUNCE_MS";

const SNAPSHOT_HTTP_TIMEOUT: Duration = Duration::from_secs(5);
/// Wait before the snapshots of a new key are uploaded again after a failed attempt.
const UNPUBLISHED_RETRY: Duration = Duration::from_secs(60);

/// Narrow port over Access: tells when a device lost its trust, so a key it holds is replaced.
pub trait RevocationEpochPort: Send + Sync + 'static {
    /// Changes with every revocation, also one made while the Runtime was not running.
    fn revocation_epoch(&self) -> BoxFuture<'_, Result<i64, DomainError>>;
}

/// Why the current snapshot key could not be determined. Nothing is published then.
#[derive(Debug, Error)]
enum SnapshotKeyError {
    #[error("read the revocation epoch: {0}")]
    Epoch(DomainError),
    #[error(transparent)]
    Crypto(#[from] SnapshotCryptoError),
}

#[derive(Debug, Clone)]
pub struct ArchiveChunk {
    pub page_id: ArchivePageId,
    pub from_seq: u32,
    pub to_seq: u32,
    pub items: Vec<Value>,
}

#[derive(Debug, Clone)]
pub struct ArchiveSplitResult {
    pub hot_items: Vec<Value>,
    pub archive_chunks: Vec<ArchiveChunk>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BotReadArchivePageRef {
    page_id: ArchivePageId,
    from_seq: u32,
    to_seq: u32,
    item_count: usize,
    content_hash: String,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Summary {
    Outside(OutsideConversation),
    #[serde(rename_all = "camelCase")]
    Routine {
        scope: crate::OwnerScope,
        id: ConversationId,
        hit_id: RoutineHitId,
        routine_id: RoutineId,
        turn_id: TurnId,
        read_seq: u32,
        webhook_verified: Option<bool>,
    },
    Side(crate::records::BotConversationSummary),
}

impl Summary {
    fn id(&self) -> &ConversationId {
        match self {
            Self::Outside(summary) => &summary.id,
            Self::Routine { id, .. } => id,
            Self::Side(summary) => &summary.id,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    #[serde(flatten)]
    summary: Summary,
    compacted_through_seq: u32,
    items: Vec<Value>,
    #[serde(skip)]
    before_seq: i64,
}

impl Window {
    fn new(conn: &Connection, summary: Summary) -> Result<Self, StoreError> {
        let compacted_through_seq =
            crate::turns::store::query_compaction_mirror(conn, summary.id())?
                .map_or(0, |mirror| mirror.compacted_through_seq);
        Ok(Self {
            summary,
            compacted_through_seq,
            items: Vec::new(),
            before_seq: i64::MAX,
        })
    }
}

/// Reserve the owner transcript and every summary first. Read one newest remaining item
/// per conversation per pass so a long transcript cannot crowd out other conversations.
fn add_conversation_windows(
    conn: &Connection,
    bot_id: &BotId,
    limit: usize,
    snapshot: &mut Value,
) -> Result<(), StoreError> {
    snapshot["decisionCards"] = json!(crate::turns::store::query_bot_cards(conn, bot_id)?);
    let mut windows = Vec::new();
    for mut summary in crate::store::query_outside_conversations(conn, bot_id)? {
        summary.working = false;
        windows.push(Window::new(conn, Summary::Outside(summary))?);
    }
    let outside_count = windows.len();
    let mut stmt = conn.prepare(
        "SELECT id,read_seq,webhook_verified FROM bot_conversations
        WHERE bot_id=?1 AND scope='routine' ORDER BY last_activity_at DESC,id",
    )?;
    let mut rows = stmt.query([bot_id.as_str()])?;
    while let Some(row) = rows.next()? {
        let id: ConversationId = sigo_store::row_id(row, 0)?;
        let (hit_id, routine_id, turn_id) = sigo_routines::snapshot_hit(conn, bot_id, &id)?;
        windows.push(Window::new(
            conn,
            Summary::Routine {
                scope: crate::OwnerScope::Routine,
                id,
                hit_id,
                routine_id,
                turn_id,
                read_seq: row.get(1)?,
                webhook_verified: row.get(2)?,
            },
        )?);
    }
    drop(rows);
    let side_from = windows.len();
    for summary in crate::turns::store::owner_conversations_conn(conn, bot_id)? {
        if summary.scope == crate::OwnerScope::Side {
            windows.push(Window::new(conn, Summary::Side(summary))?);
        }
    }
    let save_windows = |snapshot: &mut Value, windows: &[Window]| -> Result<(), StoreError> {
        let (rest, side) = windows
            .split_at_checked(side_from)
            .ok_or(rusqlite::Error::InvalidQuery)?;
        let (outside, routine) = rest
            .split_at_checked(outside_count)
            .ok_or(rusqlite::Error::InvalidQuery)?;
        snapshot["outsideConversations"] = json!(outside);
        snapshot["routineConversations"] = json!(routine);
        snapshot["sideConversations"] = json!(side);
        Ok(())
    };
    save_windows(snapshot, &windows)?;
    let base = serde_json::to_vec(snapshot).map_err(std::io::Error::other)?;
    let mut remaining = MAX_READ_SNAPSHOT_JSON_BYTES.saturating_sub(base.len());
    let mut stmt = conn.prepare(
        "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at, conversation_id
         FROM bot_conversation_items WHERE conversation_id = ?1 AND seq < ?2
         ORDER BY seq DESC LIMIT ?3",
    )?;
    for _ in 0..limit {
        let mut added = false;
        for window in &mut windows {
            if window.before_seq == 0 {
                continue;
            }
            let mut rows = stmt.query(rusqlite::params![
                window.summary.id().as_str(),
                window.before_seq,
                u32::try_from(limit).unwrap_or(u32::MAX),
            ])?;
            window.before_seq = 0;
            while let Some(row) = rows.next()? {
                let item = crate::store::map_item_row(row)?;
                let value = bot_item_to_json(&item);
                let bytes = serde_json::to_vec(&value)
                    .map_err(std::io::Error::other)?
                    .len()
                    + usize::from(!window.items.is_empty());
                if bytes > remaining {
                    // Try an older item before giving up on an empty window. Once a
                    // window starts, keep its items contiguous.
                    if window.items.is_empty() {
                        continue;
                    }
                    break;
                }
                remaining -= bytes;
                window.before_seq = i64::from(item.seq);
                window.items.push(value);
                added = true;
                break;
            }
        }
        if !added {
            break;
        }
    }
    for window in &mut windows {
        window.items.reverse();
    }
    save_windows(snapshot, &windows)
}

/// Splits ordered conversation item JSON objects into immutable generational cold-archive pages
/// plus a bounded hot window kept in the main `EncryptedBotReadSnapshot`.
pub fn split_conversation_archive_pages(
    items: &[Value],
    hot_window_size: usize,
    archive_page_size: usize,
) -> ArchiveSplitResult {
    let hot_window_size = hot_window_size.max(1);
    let archive_page_size = archive_page_size.max(1);
    if items.len() <= hot_window_size {
        return ArchiveSplitResult {
            hot_items: items.to_vec(),
            archive_chunks: Vec::new(),
        };
    }

    let cold_count = items.len() - hot_window_size;
    let (cold_items, hot_items) = items.split_at_checked(cold_count).unwrap_or((&[], items));
    let hot_items = hot_items.to_vec();

    let mut archive_chunks = Vec::new();
    for chunk in cold_items.chunks(archive_page_size) {
        let (Some(first), Some(last)) = (chunk.first(), chunk.last()) else {
            continue;
        };
        let from_seq = first
            .get("seq")
            .and_then(Value::as_u64)
            .and_then(|seq| u32::try_from(seq).ok())
            .unwrap_or(1);
        let to_seq = last
            .get("seq")
            .and_then(Value::as_u64)
            .and_then(|seq| u32::try_from(seq).ok())
            .unwrap_or(1);
        let Ok(page_id) =
            format!("v{BOT_CONVERSATION_PROTOCOL_VERSION}-page-{from_seq}-{to_seq}").parse()
        else {
            continue;
        };
        archive_chunks.push(ArchiveChunk {
            page_id,
            from_seq,
            to_seq,
            items: chunk.to_vec(),
        });
    }

    ArchiveSplitResult {
        hot_items,
        archive_chunks,
    }
}

#[derive(Debug, Clone)]
pub struct SnapshotPublisherConfig {
    pub hot_window_size: usize,
    pub archive_page_size: usize,
    pub debounce_ms: u64,
}

impl SnapshotPublisherConfig {
    pub fn from_env() -> Self {
        let hot_window_size = std::env::var(ENV_SNAPSHOT_HOT_WINDOW)
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_HOT_WINDOW_SIZE);
        let archive_page_size = std::env::var(ENV_SNAPSHOT_ARCHIVE_PAGE_SIZE)
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_ARCHIVE_PAGE_SIZE);
        let debounce_ms = std::env::var(ENV_SNAPSHOT_DEBOUNCE_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v >= 10)
            .unwrap_or(DEFAULT_PUBLISH_DEBOUNCE_MS);
        Self {
            hot_window_size,
            archive_page_size,
            debounce_ms,
        }
    }
}

#[derive(Default)]
struct SequenceState {
    presence_seq: i64,
    read_seq_by_bot: HashMap<BotId, i64>,
    uploaded_archive_hashes: HashMap<String, String>,
}

/// What the Service accepted for one Bot. A busy Bot is left for the end of its turn.
#[derive(Clone, Copy, Default)]
struct BotPublished {
    read: bool,
    pages: bool,
    migration: bool,
}

/// Outcome of uploading every Bot under one key.
enum BotsPublished {
    /// A device was revoked meanwhile; start again under the new key.
    KeyReplaced,
    Done {
        count: u32,
        complete: bool,
    },
}

struct PublisherInner {
    state_dir: PathBuf,
    key: Mutex<StoredSnapshotKey>,
    revocations: Arc<dyn RevocationEpochPort>,
    relay: Arc<dyn RuntimeRelay>,
    config: SnapshotPublisherConfig,
    bots: Arc<BotsServiceState>,
    seqs: Mutex<SequenceState>,
    publish_lock: AsyncMutex<()>,
    schedule_notify: Notify,
}

/// E2E-encrypted Bot snapshot publisher inside `sigo-bots`.
#[derive(Clone)]
pub struct BotSnapshotPublisher {
    inner: Arc<PublisherInner>,
}

impl BotSnapshotPublisher {
    pub async fn open(
        state_dir: PathBuf,
        bots: Arc<BotsServiceState>,
        config: SnapshotPublisherConfig,
        revocations: Arc<dyn RevocationEpochPort>,
        relay: Arc<dyn RuntimeRelay>,
    ) -> Result<Self, DomainError> {
        let key = load_or_create_snapshot_key(&state_dir, revocations.revocation_epoch().await?)
            .await
            .map_err(IntoDomainError::into_domain_error)?;
        Ok(Self {
            inner: Arc::new(PublisherInner {
                state_dir,
                key: Mutex::new(key),
                revocations,
                relay,
                config,
                bots,
                seqs: Mutex::new(SequenceState::default()),
                publish_lock: AsyncMutex::new(()),
                schedule_notify: Notify::new(),
            }),
        })
    }

    /// The key handed to Trusted devices. Only publishing replaces it.
    pub fn key(&self) -> SnapshotKeyMaterial {
        self.inner.key.lock_unpoisoned().material.clone()
    }

    /// Whether the Service may still hold snapshots under an earlier key.
    fn is_unpublished(&self) -> bool {
        !self.inner.key.lock_unpoisoned().published
    }

    /// Schedules a publish when a revocation made the key stale, or its snapshots are not all
    /// uploaded yet.
    pub async fn schedule_publish_if_key_changed(&self) {
        let epoch = self.inner.key.lock_unpoisoned().revocation_epoch;
        let current = self.inner.revocations.revocation_epoch().await;
        if self.is_unpublished() || current.is_ok_and(|current| current != epoch) {
            self.schedule_publish();
        }
    }

    /// Returns the key of the current revocation epoch, replacing the one a revoked device holds.
    async fn current_key(&self) -> Result<SnapshotKeyMaterial, SnapshotKeyError> {
        let inner = &self.inner;
        let epoch = inner
            .revocations
            .revocation_epoch()
            .await
            .map_err(SnapshotKeyError::Epoch)?;
        if let Some(material) = {
            let key = inner.key.lock_unpoisoned();
            (key.revocation_epoch == epoch).then(|| key.material.clone())
        } {
            return Ok(material);
        }
        // publish_all_now holds publish_lock throughout key rotation and upload.
        let replacement = load_or_create_snapshot_key(&inner.state_dir, epoch).await?;
        let material = replacement.material.clone();
        *inner.key.lock_unpoisoned() = replacement;
        // Pages under the earlier key have to be uploaded again.
        inner.seqs.lock_unpoisoned().uploaded_archive_hashes.clear();
        // Connected devices fetch the key again when the Bot list changes.
        inner.bots.core.emit_bots_updated().await;
        Ok(material)
    }

    /// Records that the Service holds every snapshot under `key_id`.
    async fn mark_published(&self, key_id: &SnapshotKeyId) {
        let published = {
            let mut key = self.inner.key.lock_unpoisoned();
            if key.published || &key.material.key_id != key_id {
                return;
            }
            key.published = true;
            key.clone()
        };
        if let Err(error) = write_snapshot_key(&self.inner.state_dir, &published).await {
            tracing::warn!(%error, "Could not record the published snapshot key");
        }
    }

    pub fn schedule_publish(&self) {
        self.inner.schedule_notify.notify_one();
    }

    /// Spawns the event-driven debounced snapshot publishing loop (exits when `shutdown` fires).
    pub fn spawn_background_loop(&self, mut shutdown: watch::Receiver<bool>) {
        let token = CancellationToken::new();
        let tracker = TaskTracker::new();
        self.spawn_background_loop_tracked(&tracker, token.clone());
        tracker.spawn(async move {
            tokio::select! {
                biased;
                () = token.cancelled() => {}
                () = async { let _ = shutdown.wait_for(|&v| v).await; } => {
                    token.cancel();
                }
            }
        });
        tracker.close();
    }

    /// Spawns the event-driven debounced snapshot publishing loop onto `tracker`, terminating
    /// cleanly when `snapshot_publisher_token` (`runtime_token -> snapshot_publisher_token`) fires.
    pub fn spawn_background_loop_tracked(
        &self,
        tracker: &TaskTracker,
        snapshot_publisher_token: CancellationToken,
    ) {
        let publisher = self.clone();
        let mut events_rx = self.inner.bots.subscribe_events();
        let debounce = Duration::from_millis(self.inner.config.debounce_ms);

        tracker.spawn(async move {
            publisher.schedule_publish_if_key_changed().await;
            loop {
                let triggered = tokio::select! {
                    biased;
                    () = snapshot_publisher_token.cancelled() => false,
                    () = publisher.inner.schedule_notify.notified() => true,
                    () = tokio::time::sleep(UNPUBLISHED_RETRY), if publisher.is_unpublished() => true,
                    evt = events_rx.recv() => match evt {
                        Ok(env) => matches!(
                            env.kind.as_str(),
                            "turn_finished"
                                | "bots_updated"
                                | "conversation_updated"
                                | "conversation_deleted"
                                | "decision_card_updated"
                                | "documents_updated"
                                | "bot_deleted"
                        ),
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => true,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => false,
                    },
                };
                if !triggered {
                    if snapshot_publisher_token.is_cancelled() {
                        break;
                    }
                    continue;
                }
                // Debounce burst updates before publishing once.
                tokio::select! {
                    biased;
                    () = snapshot_publisher_token.cancelled() => break,
                    () = tokio::time::sleep(debounce) => {}
                }
                tokio::select! {
                    biased;
                    () = snapshot_publisher_token.cancelled() => break,
                    _ = publisher.publish_all_now() => {}
                }
            }
        });
    }

    /// Publishes presence, hot-window read snapshots, cold-archive pages, and migration snapshots
    /// for all Bots immediately.
    pub async fn publish_all_now(&self) -> PublishResult {
        let _guard = self.inner.publish_lock.lock().await;
        let unpublished = PublishResult::default();
        // Also without an account link: the next one must not start with a key that was revoked.
        if let Err(error) = self.current_key().await {
            tracing::warn!(%error, "Bot snapshots were not published");
            return unpublished;
        }

        let Ok(Some(client)) =
            RuntimeRelayClient::linked(self.inner.relay.as_ref(), SNAPSHOT_HTTP_TIMEOUT).await
        else {
            return unpublished;
        };
        // A new key has to reach the Service before the Runtime goes idle.
        let _lease = self
            .is_unpublished()
            .then(|| self.inner.bots.core.activity.acquire_lease());
        loop {
            let Ok(key) = self.current_key().await else {
                return unpublished;
            };
            // The presence upload also names who may read the other snapshots, so it goes first.
            let Some(presence_seq) = self.publish_presence(&client, &key).await else {
                return unpublished;
            };
            match self.publish_bots(&client, &key).await {
                BotsPublished::KeyReplaced => {}
                BotsPublished::Done { count, complete } => {
                    if complete {
                        self.mark_published(&key.key_id).await;
                    }
                    return PublishResult {
                        published: true,
                        presence_seq: Some(presence_seq),
                        bots_published: count,
                    };
                }
            }
        }
    }

    async fn publish_bots(
        &self,
        client: &RuntimeRelayClient<'_>,
        key: &SnapshotKeyMaterial,
    ) -> BotsPublished {
        let bots = self.inner.bots.core.bot_store.list_bots().await;
        let mut complete = bots.is_ok();
        let mut count = 0u32;
        for bot in bots.unwrap_or_default() {
            // A revocation during this pass must not put newer content under the earlier key.
            if !matches!(self.current_key().await, Ok(current) if current.key_id == key.key_id) {
                return BotsPublished::KeyReplaced;
            }
            let bot_id = bot.id;
            let published = self.publish_for_bot(client, key, &bot_id).await;
            count += u32::from(published.read);
            complete &= published.read && published.pages && published.migration;
        }
        BotsPublished::Done { count, complete }
    }

    async fn publish_presence(
        &self,
        client: &RuntimeRelayClient<'_>,
        key: &SnapshotKeyMaterial,
    ) -> Option<i64> {
        let updated_at = self.inner.bots.core.now_ms();
        let seq = {
            let mut st = self.inner.seqs.lock_unpoisoned();
            st.presence_seq = (st.presence_seq + 1).max(updated_at);
            st.presence_seq
        };
        let bots = self.inner.bots.core.bot_store.list_bots().await.ok()?;
        let bots_json: Vec<Value> = bots.iter().map(bot_summary_to_json).collect();
        let env_id = client.environment_id().clone();
        let env_name = self
            .inner
            .bots
            .environment_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("This computer");

        let plaintext = json!({
            "version": 1,
            "environmentId": env_id,
            "environmentName": env_name,
            "updatedAt": updated_at,
            "bots": bots_json,
        });
        let aad = bot_presence_snapshot_aad(&env_id, seq);
        let secret = key.key_base64_url.expose_secret();
        let ciphertext = encrypt_e2e_json(secret, &aad, &plaintext).ok()?;
        let read_token = snapshot_read_token(secret, &env_id).ok()?;

        let upload = BotPresenceSnapshotUpload {
            snapshot_seq: seq,
            key_id: key.key_id.clone(),
            read_token_hash: sha256_hex_str(read_token.expose_secret()),
            ciphertext,
            updated_at,
        };
        let ok = client
            .put_bot_presence_snapshot(&upload)
            .await
            .unwrap_or(false);
        ok.then_some(seq)
    }

    fn publish_for_bot<'a>(
        &'a self,
        client: &'a RuntimeRelayClient<'a>,
        key: &'a SnapshotKeyMaterial,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, BotPublished> {
        Box::pin(async move {
            let mut published = BotPublished::default();
            if !self.inner.bots.turns.active_turn_json(bot_id).is_empty() {
                return published;
            }
            let Ok(Some(bot)) = self.inner.bots.core.bot_store.get_bot(bot_id).await else {
                return published;
            };
            let Ok(items) = self.inner.bots.core.bot_store.list_items(bot_id).await else {
                return published;
            };
            let Ok(docs) = self.inner.bots.build_documents(bot_id, &bot).await else {
                return published;
            };
            let env_id = client.environment_id().clone();
            let env_name = self
                .inner
                .bots
                .environment_name
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("This computer");
            let updated_at = self.inner.bots.core.now_ms();

            let items_json: Vec<Value> = items.iter().map(bot_item_to_json).collect();
            let split = split_conversation_archive_pages(
                &items_json,
                self.inner.config.hot_window_size,
                self.inner.config.archive_page_size,
            );

            published.pages = true;
            let mut archive_pages = Vec::new();
            for chunk in split.archive_chunks {
                let cache_key = format!("{bot_id}:{}", chunk.page_id);
                let cached_hash = {
                    self.inner
                        .seqs
                        .lock_unpoisoned()
                        .uploaded_archive_hashes
                        .get(&cache_key)
                        .cloned()
                };
                if let Some(existing_hash) = cached_hash {
                    archive_pages.push(BotReadArchivePageRef {
                        page_id: chunk.page_id,
                        from_seq: chunk.from_seq,
                        to_seq: chunk.to_seq,
                        item_count: chunk.items.len(),
                        content_hash: existing_hash,
                    });
                    continue;
                }

                let archive_payload = json!({
                    "version": BOT_CONVERSATION_PROTOCOL_VERSION,
                    "environmentId": env_id,
                    "botId": bot_id,
                    "pageId": chunk.page_id,
                    "fromSeq": chunk.from_seq,
                    "toSeq": chunk.to_seq,
                    "items": chunk.items,
                });
                let aad = bot_archive_page_aad(&env_id, bot_id, &chunk.page_id);
                let Ok(page_ct) =
                    encrypt_e2e_json(key.key_base64_url.expose_secret(), &aad, &archive_payload)
                else {
                    published.pages = false;
                    continue;
                };
                let page_hash = sha256_hex_str(&page_ct);
                let upload = BotReadArchivePageUpload {
                    content_hash: page_hash.clone(),
                    ciphertext: page_ct,
                    updated_at,
                };
                let uploaded = client
                    .put_bot_read_archive_page(bot_id, &chunk.page_id, &upload)
                    .await
                    .unwrap_or(false);
                if uploaded {
                    self.inner
                        .seqs
                        .lock_unpoisoned()
                        .uploaded_archive_hashes
                        .insert(cache_key, page_hash.clone());
                    archive_pages.push(BotReadArchivePageRef {
                        page_id: chunk.page_id,
                        from_seq: chunk.from_seq,
                        to_seq: chunk.to_seq,
                        item_count: chunk.items.len(),
                        content_hash: page_hash,
                    });
                } else {
                    published.pages = false;
                }
            }

            let next_seq = {
                let mut st = self.inner.seqs.lock_unpoisoned();
                let prev = st.read_seq_by_bot.get(bot_id).copied().unwrap_or(0);
                let next = (prev + 1).max(updated_at);
                st.read_seq_by_bot.insert(bot_id.clone(), next);
                next
            };

            let docs_json: Vec<Value> = docs.iter().map(bot_document_to_json).collect();
            let mut snapshot_payload = json!({
                "version": BOT_CONVERSATION_PROTOCOL_VERSION,
                "environmentId": env_id,
                "environmentName": env_name,
                "updatedAt": updated_at,
                "bot": bot_summary_to_json(&bot),
                "items": split.hot_items,
                "archivePages": archive_pages,
                "documents": docs_json,
            });
            let id = bot_id.clone();
            let limit = self.inner.config.hot_window_size.max(1);
            let Ok(snapshot_payload) = self
                .inner
                .bots
                .core
                .store
                .sqlite()
                .read_async(move |conn| {
                    let tx = conn.unchecked_transaction()?;
                    add_conversation_windows(&tx, &id, limit, &mut snapshot_payload)?;
                    Ok(snapshot_payload)
                })
                .await
            else {
                return published;
            };
            let aad = bot_read_snapshot_aad(&env_id, bot_id, next_seq);
            let Ok(ciphertext) =
                encrypt_e2e_json(key.key_base64_url.expose_secret(), &aad, &snapshot_payload)
            else {
                return published;
            };
            let content_hash = sha256_hex_str(&ciphertext);
            let read_upload = BotReadSnapshotUpload {
                snapshot_seq: next_seq,
                content_hash,
                ciphertext,
                updated_at,
            };
            published.read = client
                .put_bot_read_snapshot(bot_id, &read_upload)
                .await
                .unwrap_or(false);

            // Also publish E2E-encrypted Bot migration snapshot for zero-wake offline migration.

            if let Ok(Some(mig_bundle)) =
                build_migration_bundle(&self.inner.bots, bot_id, updated_at).await
            {
                let mig_aad = bot_migration_snapshot_aad(&env_id, bot_id, next_seq);
                if let Ok(mig_ct) =
                    encrypt_e2e_json(key.key_base64_url.expose_secret(), &mig_aad, &mig_bundle)
                {
                    let mig_hash = sha256_hex_str(&mig_ct);
                    let mig_upload = BotMigrationSnapshotUpload {
                        snapshot_seq: next_seq,
                        content_hash: mig_hash,
                        ciphertext: mig_ct,
                        updated_at,
                    };
                    published.migration = client
                        .put_bot_migration_snapshot(bot_id, &mig_upload)
                        .await
                        .unwrap_or(false);
                }
            }

            published
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_conversation_archive_pages_preserves_hot_window_and_immutable_chunks() {
        let items: Vec<Value> = (1..=7)
            .map(|seq| json!({ "kind": "user_message", "id": format!("m{seq}"), "seq": seq }))
            .collect();
        let res = split_conversation_archive_pages(&items, 2, 2);
        assert_eq!(res.hot_items.len(), 2);
        assert_eq!(res.hot_items[0]["seq"], 6);
        assert_eq!(res.hot_items[1]["seq"], 7);
        assert_eq!(res.archive_chunks.len(), 3);
        // A page is named after the protocol version, so that a client never reads a page of
        // another one.
        let page = |range: &str| format!("v{BOT_CONVERSATION_PROTOCOL_VERSION}-page-{range}");
        assert_eq!(res.archive_chunks[0].page_id.as_str(), page("1-2"));
        assert_eq!(res.archive_chunks[0].from_seq, 1);
        assert_eq!(res.archive_chunks[0].to_seq, 2);
        assert_eq!(res.archive_chunks[1].page_id.as_str(), page("3-4"));
        assert_eq!(res.archive_chunks[2].page_id.as_str(), page("5-5"));
    }
}
