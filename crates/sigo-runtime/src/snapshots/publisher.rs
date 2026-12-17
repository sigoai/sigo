//! E2E-encrypted Bot snapshot publisher (hot window + generational R2 cold archive pages +
//! offline migration snapshots) with zero plaintext on Service/Relay (ADR-0030, ADR-0072, SIGO-867).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use sigo_protocol::bots::v1::PublishSnapshotsResponse;
use sigo_service_client::cloud::{
    BotMigrationSnapshotUpload, BotPresenceSnapshotUpload, BotReadArchivePageUpload,
    BotReadSnapshotUpload,
};
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::open_query_only_existing;
use sigo_types::secret::SecretBytes;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex as AsyncMutex, Notify, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::bots_service::BotsServiceState;
use crate::presets::BOT_CONVERSATION_PROTOCOL_VERSION;
use crate::routines::RoutinesServiceState;
use crate::snapshots::crypto::{
    SnapshotCryptoError, SnapshotKeyMaterial, bot_archive_page_aad, bot_migration_snapshot_aad,
    bot_presence_snapshot_aad, bot_read_snapshot_aad, encrypt_e2e_json,
    load_or_create_snapshot_key, sha256_hex_str,
};
use crate::snapshots::migration::{build_migration_bundle, list_proofs_json_for_bot};
use crate::turns::{bot_document_to_json, bot_item_to_json, bot_summary_to_json};

pub const DEFAULT_HOT_WINDOW_SIZE: usize = 80;
pub const DEFAULT_ARCHIVE_PAGE_SIZE: usize = 40;
pub const DEFAULT_PUBLISH_DEBOUNCE_MS: u64 = 250;

pub const ENV_SNAPSHOT_HOT_WINDOW: &str = "SIGO_BOT_SNAPSHOT_HOT_WINDOW";
pub const ENV_SNAPSHOT_ARCHIVE_PAGE_SIZE: &str = "SIGO_BOT_SNAPSHOT_ARCHIVE_PAGE_SIZE";
pub const ENV_SNAPSHOT_DEBOUNCE_MS: &str = "SIGO_BOT_SNAPSHOT_DEBOUNCE_MS";

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const SNAPSHOT_HTTP_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
pub struct ArchiveChunk {
    pub page_id: String,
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
    page_id: String,
    from_seq: u32,
    to_seq: u32,
    item_count: usize,
    content_hash: String,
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
    let cold_items = &items[..cold_count];
    let hot_items = items[cold_count..].to_vec();

    let mut archive_chunks = Vec::new();
    for chunk in cold_items.chunks(archive_page_size) {
        let (Some(first), Some(last)) = (chunk.first(), chunk.last()) else {
            continue;
        };
        let from_seq = first.get("seq").and_then(Value::as_u64).unwrap_or(1) as u32;
        let to_seq = last.get("seq").and_then(Value::as_u64).unwrap_or(1) as u32;
        archive_chunks.push(ArchiveChunk {
            page_id: format!("v{BOT_CONVERSATION_PROTOCOL_VERSION}-page-{from_seq}-{to_seq}"),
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
struct LinkedCredentials {
    environment_id: String,
    service_origin: ServiceOrigin,
    signer: Arc<EnvironmentSigner>,
}

fn read_linked_credentials(state_dir: &Path) -> Option<LinkedCredentials> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_millis(500)).ok()?;
    let environment_id: String = conn
        .query_row("SELECT id FROM environment WHERE singleton = 1", [], |r| {
            r.get(0)
        })
        .ok()?;
    let (service_origin_str, unlinked_at): (String, Option<i64>) = conn
        .query_row(
            "SELECT service, unlinked_at FROM account_link WHERE singleton = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    if unlinked_at.is_some() {
        return None;
    }
    let pkcs8 = conn
        .query_row(
            "SELECT secret FROM relay_identity WHERE singleton = 1",
            [],
            |r| r.get(0).map(SecretBytes::new),
        )
        .ok()?;
    let service_origin = ServiceOrigin::parse(&service_origin_str).ok()?;
    let signer = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()).ok()?;
    Some(LinkedCredentials {
        environment_id,
        service_origin,
        signer: Arc::new(signer),
    })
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
    read_seq_by_bot: HashMap<String, i64>,
    uploaded_archive_hashes: HashMap<String, String>,
}

struct PublisherInner {
    state_dir: PathBuf,
    key: SnapshotKeyMaterial,
    config: SnapshotPublisherConfig,
    bots: Arc<BotsServiceState>,
    routines: Arc<RoutinesServiceState>,
    seqs: Mutex<SequenceState>,
    publish_lock: AsyncMutex<()>,
    schedule_notify: Notify,
}

/// E2E-encrypted Bot snapshot publisher inside `sigo-runtime`.
#[derive(Clone)]
pub struct BotSnapshotPublisher {
    inner: Arc<PublisherInner>,
}

impl BotSnapshotPublisher {
    pub fn open(
        state_dir: PathBuf,
        bots: Arc<BotsServiceState>,
        routines: Arc<RoutinesServiceState>,
        config: SnapshotPublisherConfig,
    ) -> Result<Self, SnapshotCryptoError> {
        let key = load_or_create_snapshot_key(&state_dir)?;
        Ok(Self {
            inner: Arc::new(PublisherInner {
                state_dir,
                key,
                config,
                bots,
                routines,
                seqs: Mutex::new(SequenceState::default()),
                publish_lock: AsyncMutex::new(()),
                schedule_notify: Notify::new(),
            }),
        })
    }

    pub fn key(&self) -> &SnapshotKeyMaterial {
        &self.inner.key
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
                _ = async { let _ = shutdown.wait_for(|&v| v).await; } => {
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
        let mut events_rx = self.inner.bots.turns.subscribe();
        let debounce = Duration::from_millis(self.inner.config.debounce_ms);

        tracker.spawn(async move {
            loop {
                let triggered = tokio::select! {
                    biased;
                    () = snapshot_publisher_token.cancelled() => false,
                    _ = publisher.inner.schedule_notify.notified() => true,
                    evt = events_rx.recv() => match evt {
                        Ok(env) => matches!(
                            env.kind.as_str(),
                            "turn_finished"
                                | "bots_updated"
                                | "task_updated"
                                | "decision_card_updated"
                                | "documents_updated"
                                | "proof_updated"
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
                    _ = tokio::time::sleep(debounce) => {}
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
    pub async fn publish_all_now(&self) -> PublishSnapshotsResponse {
        let _guard = self.inner.publish_lock.lock().await;
        let state_dir = self.inner.state_dir.clone();
        let creds = tokio::task::spawn_blocking(move || read_linked_credentials(&state_dir))
            .await
            .ok()
            .flatten();
        let Some(creds) = creds else {
            return PublishSnapshotsResponse {
                published: false,
                has_presence_seq: false,
                presence_seq: 0,
                bots_published: 0,
            };
        };
        let Ok(client) =
            ServiceClient::with_timeout(creds.service_origin.clone(), SNAPSHOT_HTTP_TIMEOUT)
        else {
            return PublishSnapshotsResponse {
                published: false,
                has_presence_seq: false,
                presence_seq: 0,
                bots_published: 0,
            };
        };

        let presence_seq = self.publish_presence(&client, &creds).await;
        let bots_list = self.inner.bots.store.list_bots().unwrap_or_default();
        let mut bots_published = 0u32;
        for bot in bots_list {
            if self.publish_for_bot(&client, &creds, &bot.id).await {
                bots_published += 1;
            }
        }

        PublishSnapshotsResponse {
            published: presence_seq.is_some(),
            has_presence_seq: presence_seq.is_some(),
            presence_seq: presence_seq.unwrap_or(0),
            bots_published,
        }
    }

    async fn publish_presence(
        &self,
        client: &ServiceClient,
        creds: &LinkedCredentials,
    ) -> Option<i64> {
        let updated_at = SystemClock.now().0;
        let seq = {
            let mut st = self.inner.seqs.lock_unpoisoned();
            st.presence_seq = (st.presence_seq + 1).max(updated_at);
            st.presence_seq
        };
        let bots = self.inner.bots.store.list_bots().ok()?;
        let bots_json: Vec<Value> = bots.iter().map(bot_summary_to_json).collect();
        let env_id = if creds.environment_id.is_empty() {
            self.inner.bots.environment_id.clone()
        } else {
            creds.environment_id.clone()
        };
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
        let ciphertext = encrypt_e2e_json(
            self.inner.key.key_base64_url.expose_secret(),
            &aad,
            &plaintext,
        )
        .ok()?;

        let upload = BotPresenceSnapshotUpload {
            snapshot_seq: seq,
            key_id: self.inner.key.key_id.clone(),
            ciphertext,
            updated_at,
        };
        let ok = client
            .put_bot_presence_snapshot(&creds.signer, &env_id, &upload)
            .await
            .unwrap_or(false);
        ok.then_some(seq)
    }

    async fn publish_for_bot(
        &self,
        client: &ServiceClient,
        creds: &LinkedCredentials,
        bot_id: &str,
    ) -> bool {
        if self.inner.bots.turns.is_bot_busy(bot_id) {
            return false;
        }
        let Ok(Some(bot)) = self.inner.bots.store.get_bot(bot_id) else {
            return false;
        };
        let Ok(items_proto) = self.inner.bots.store.list_items(bot_id) else {
            return false;
        };
        let Ok(docs_proto) = self.inner.bots.build_documents(&bot) else {
            return false;
        };
        let tasks = self
            .inner
            .bots
            .tasks
            .task_store()
            .list_tasks(Some(bot_id))
            .unwrap_or_default();
        let cards = self
            .inner
            .bots
            .turns
            .turn_store()
            .list_decision_cards(bot_id)
            .unwrap_or_default();
        let delegated = self
            .inner
            .bots
            .tasks
            .task_store()
            .list_delegated_answers(bot_id)
            .unwrap_or_default();
        let bid_for_proofs = bot_id.to_owned();
        let proofs = self
            .inner
            .bots
            .store
            .sqlite()
            .read(move |conn| list_proofs_json_for_bot(conn, &bid_for_proofs))
            .unwrap_or_default();

        let env_id = if creds.environment_id.is_empty() {
            self.inner.bots.environment_id.clone()
        } else {
            creds.environment_id.clone()
        };
        let env_name = self
            .inner
            .bots
            .environment_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("This computer");
        let updated_at = SystemClock.now().0;

        let items_json: Vec<Value> = items_proto.iter().map(bot_item_to_json).collect();
        let split = split_conversation_archive_pages(
            &items_json,
            self.inner.config.hot_window_size,
            self.inner.config.archive_page_size,
        );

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
            let Ok(page_ct) = encrypt_e2e_json(
                self.inner.key.key_base64_url.expose_secret(),
                &aad,
                &archive_payload,
            ) else {
                continue;
            };
            let page_hash = sha256_hex_str(&page_ct);
            let upload = BotReadArchivePageUpload {
                content_hash: page_hash.clone(),
                ciphertext: page_ct,
                updated_at,
            };
            let uploaded = client
                .put_bot_read_archive_page(&creds.signer, &env_id, bot_id, &chunk.page_id, &upload)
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
            }
        }

        let next_seq = {
            let mut st = self.inner.seqs.lock_unpoisoned();
            let prev = st.read_seq_by_bot.get(bot_id).copied().unwrap_or(0);
            let next = (prev + 1).max(updated_at);
            st.read_seq_by_bot.insert(bot_id.to_owned(), next);
            next
        };

        let docs_json: Vec<Value> = docs_proto.iter().map(bot_document_to_json).collect();
        let snapshot_payload = json!({
            "version": BOT_CONVERSATION_PROTOCOL_VERSION,
            "environmentId": env_id,
            "environmentName": env_name,
            "updatedAt": updated_at,
            "bot": bot_summary_to_json(&bot),
            "items": split.hot_items,
            "archivePages": archive_pages,
            "documents": docs_json,
            "tasks": tasks,
            "decisionCards": cards,
            "delegatedAnswers": delegated,
            "proofs": proofs,
        });
        let aad = bot_read_snapshot_aad(&env_id, bot_id, next_seq);
        let Ok(ciphertext) = encrypt_e2e_json(
            self.inner.key.key_base64_url.expose_secret(),
            &aad,
            &snapshot_payload,
        ) else {
            return false;
        };
        let content_hash = sha256_hex_str(&ciphertext);
        let read_upload = BotReadSnapshotUpload {
            snapshot_seq: next_seq,
            content_hash,
            ciphertext,
            updated_at,
        };
        let read_ok = client
            .put_bot_read_snapshot(&creds.signer, &env_id, bot_id, &read_upload)
            .await
            .unwrap_or(false);

        // Also publish E2E-encrypted Bot migration snapshot for zero-wake offline migration.
        let bots_ref = Arc::clone(&self.inner.bots);
        let routines_ref = Arc::clone(&self.inner.routines);
        let bid = bot_id.to_owned();
        if let Ok(Ok(Some(mig_bundle))) = tokio::task::spawn_blocking(move || {
            build_migration_bundle(&bots_ref, &routines_ref, &bid, updated_at)
        })
        .await
        {
            let mig_aad = bot_migration_snapshot_aad(&env_id, bot_id, next_seq);
            if let Ok(mig_ct) = encrypt_e2e_json(
                self.inner.key.key_base64_url.expose_secret(),
                &mig_aad,
                &mig_bundle,
            ) {
                let mig_hash = sha256_hex_str(&mig_ct);
                let mig_upload = BotMigrationSnapshotUpload {
                    snapshot_seq: next_seq,
                    content_hash: mig_hash,
                    ciphertext: mig_ct,
                    updated_at,
                };
                let _ = client
                    .put_bot_migration_snapshot(&creds.signer, &env_id, bot_id, &mig_upload)
                    .await;
            }
        }

        read_ok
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
        assert_eq!(res.archive_chunks[0].page_id, "v2-page-1-2");
        assert_eq!(res.archive_chunks[0].from_seq, 1);
        assert_eq!(res.archive_chunks[0].to_seq, 2);
        assert_eq!(res.archive_chunks[1].page_id, "v2-page-3-4");
        assert_eq!(res.archive_chunks[2].page_id, "v2-page-5-5");
    }
}
