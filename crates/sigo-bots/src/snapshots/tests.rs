//! Snapshot key rotation and migration bundles, observed at the Service and at the destination.
use sigo_types::id::{BotId, DecisionCardId, EnvironmentId, RoutineId, RoutineProposalId, TurnId};

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    BotAvatar, CreateBotRequest, ExportMigrationRequest, ImportMigrationRequest,
    ListLocalTasksRequest, LocalTask, LocalTaskState, StartCleanBotContextRequest,
    TaskAttemptState,
};
use sigo_routines::{
    AutomationError, BotRoutinesMigrationBundle, PreparedWebhookKeys, RepointedWebhookRoute,
    RoutineSummary, RoutineTrigger, WebhookEndpointRecord, WebhookTrigger,
};
use sigo_service_client::EnvironmentSigner;
use sigo_service_client::{RelayIdentity, RelayOperation, RuntimeRelay, sign_relay_request};
use sigo_service_client::{ServiceError, ServiceOrigin, ServiceResult};
use sigo_store::StoreError;
use sigo_types::BoxFuture;
use sigo_types::error::DomainError;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::crypto::{
    bot_archive_page_aad, bot_migration_bundle_aad, bot_migration_snapshot_aad,
    bot_presence_snapshot_aad, bot_read_snapshot_aad, decrypt_e2e_json, encrypt_e2e_json,
    generate_snapshot_key, sha256_hex_str, snapshot_read_token,
};
use super::migration::{build_migration_bundle, import_bot_migration};
use super::publisher::{BotSnapshotPublisher, RevocationEpochPort, SnapshotPublisherConfig};
use super::rpc::{export_migration, import_migration};
use crate::config::{ActivityLease, ActivityPort, Config, ProposalCardOpener, RoutinesPort};
use crate::turns::store::InsertUserTurnInput;
use crate::{BotsServiceState, BotsStore};

const HMAC_SECRET: &str = "sentinel-webhook-signing-secret";

struct NoActivity;

impl ActivityPort for NoActivity {
    fn acquire_lease(&self) -> ActivityLease {
        Box::new(())
    }
}

/// One webhook routine whose deliveries are signed.
struct SignedWebhookRoutine;

impl RoutinesPort for SignedWebhookRoutine {
    fn recent_reports<'a>(
        &'a self,
        _bot: &'a BotId,
        _name: Option<String>,
    ) -> BoxFuture<'a, Result<Vec<sigo_routines::RecentReport>, DomainError>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn hit_conversations<'a>(
        &'a self,
        _bot: &'a BotId,
        _limit: u32,
    ) -> BoxFuture<'a, Result<Vec<sigo_routines::HitConversation>, DomainError>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn list_routines_for_bot<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<Vec<RoutineSummary>, DomainError>> {
        Box::pin(async move {
            Ok(vec![RoutineSummary {
                id: "rtn_deploy".parse().unwrap(),
                environment_id: "env".parse().unwrap(),
                bot_id: bot_id.clone(),
                name: "Deploy Hook".to_owned(),
                instructions: "Check the deploy.".to_owned(),
                trigger: RoutineTrigger::Webhook(WebhookTrigger {
                    route_id: "route-1".parse().unwrap(),
                    masked_url: "https://hooks.example.test/wh/masked".to_owned(),
                    hmac_header: None,
                    hmac_algorithm: "sha256".to_owned(),
                    has_hmac_secret: true,
                    relay_registered: true,
                }),
                enabled: true,
                cooldown_ms: 0,
                last_notified_at: None,
                last_fired_at: None,
                next_run_at: None,
                version: 1,
                condition_state: None,
                created_at: 0,
                updated_at: 0,
                disabled_reason: None,
            }])
        })
    }

    fn is_bot_routine_muted<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<bool, DomainError>> {
        Box::pin(async move { Ok(false) })
    }

    fn webhook_endpoint_for_routine<'a>(
        &'a self,
        routine_id: &'a RoutineId,
    ) -> BoxFuture<'a, Result<Option<WebhookEndpointRecord>, DomainError>> {
        Box::pin(async move {
            Ok(Some(WebhookEndpointRecord {
                route_id: "route-1".parse().unwrap(),
                routine_id: routine_id.clone(),
                bot_id: "bot".parse().unwrap(),
                environment_id: "env".parse().unwrap(),
                token_hash: "hash".to_owned(),
                url_origin: "https://hooks.example.test".to_owned(),
                ingress_public_key: "public".to_owned(),
                ingress_private_key_pkcs8_b64: "private".to_owned().into(),
                hmac_secret: Some(HMAC_SECRET.to_owned().into()),
                hmac_header: None,
                hmac_algorithm: "sha256".to_owned(),
                relay_registered: true,
            }))
        })
    }

    fn apply_proposal_by_card_id<'a>(
        &'a self,
        _card_id: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<(), AutomationError>> {
        unreachable!("no proposal is made")
    }

    fn reject_proposal_by_card_id<'a>(&'a self, _card_id: &'a DecisionCardId) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn propose_create_from_tool<'a>(
        &'a self,
        _bot_id: &'a BotId,
        _args: &'a Value,
        _open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>> {
        Box::pin(async move { unreachable!("no proposal is made") })
    }

    fn propose_update_from_tool<'a>(
        &'a self,
        _args: &'a Value,
        _open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>> {
        Box::pin(async move { unreachable!("no proposal is made") })
    }

    fn propose_delete_from_tool<'a>(
        &'a self,
        _args: &'a Value,
        _open_card: &'a ProposalCardOpener<'_>,
    ) -> BoxFuture<'a, Result<(RoutineProposalId, Option<DecisionCardId>), AutomationError>> {
        Box::pin(async move { unreachable!("no proposal is made") })
    }

    fn insert_bot_proposal_tx(
        &self,
        _: &rusqlite::Transaction<'_>,
        _: &BotId,
        _: RoutineTrigger,
        _: &str,
        _: &str,
        _: i64,
    ) -> Result<(), StoreError> {
        unreachable!("snapshot fixture")
    }

    fn import_migration_routines_tx(
        &self,
        tx: &Connection,
        env_id: &EnvironmentId,
        bot_id: &BotId,
        bundle: &BotRoutinesMigrationBundle,
        _prepared_keys: &HashMap<RoutineId, PreparedWebhookKeys>,
        _timestamp: i64,
    ) -> Result<Vec<RepointedWebhookRoute>, StoreError> {
        for entry in &bundle.routines {
            tx.execute("INSERT OR REPLACE INTO routine_routines (id,environment_id,bot_id,name,instructions,
                trigger_kind,trigger_json,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,'webhook',?6,1,1)",
                params![entry.id.as_str(),env_id.as_str(),bot_id.as_str(),entry.name,entry.instructions,entry.trigger.to_string()])?;
        }
        Ok(Vec::new())
    }

    fn refresh_next_wake(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {})
    }
}

struct Computer {
    dir: PathBuf,
    bots: Arc<BotsServiceState>,
    host: Arc<Host>,
}

impl Computer {
    async fn new(environment_id: &EnvironmentId) -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-snapshots-{}", uuid::Uuid::new_v4()));
        let store = BotsStore::open_in_state_dir(&dir).await.unwrap();
        let path = store.sqlite().path().to_path_buf();
        store
            .sqlite()
            .write_async(move |conn| {
                sigo_store::rehearse_and_apply(&path, conn, &sigo_routines::schema_plan())?;
                Ok(())
            })
            .await
            .unwrap();
        let config = Config::new(
            &dir,
            environment_id.clone(),
            Some("Studio Mac".to_owned()),
            store,
            Arc::new(NoActivity),
            CancellationToken::new(),
            CancellationToken::new(),
            TaskTracker::new(),
            Arc::new(crate::config::NoSavedCore),
        )
        .with_routines(Arc::new(SignedWebhookRoutine));
        let bots = Arc::new(BotsServiceState::open(config).await.unwrap());
        Self {
            dir,
            bots,
            host: Arc::new(Host::new()),
        }
    }

    async fn create_bot(&self) -> BotId {
        self.bots
            .create_bot(CreateBotRequest {
                name: "Iris".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 1, tone: 1 }),
                responsibility: "Watch deploys".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            })
            .await
            .unwrap()
            .bot
            .unwrap()
            .id
            .parse()
            .unwrap()
    }

    async fn taint_context(&self, bot_id: &BotId) {
        let bot_id = bot_id.to_owned();
        self.bots
            .core
            .store
            .sqlite()
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO bot_compaction_mirror (bot_id, conversation_id, compaction_epoch, summary,
                        constraints_json, compacted_through_seq, tainted, updated_at)
                     VALUES (?1, ?1, 1, 'Read a web page', '[]', 1, 1, 1)",
                    params![bot_id.as_str()],
                )?;
                Ok(())
            })
            .await
            .unwrap();
    }

    /// The user writes `text` and the Bot answers `reply`. `tainted` as if it read text from outside.
    async fn talk(&self, bot_id: &BotId, turn_id: &TurnId, text: &str, reply: &str, tainted: bool) {
        let turns = &self.bots.core.turn_store;
        let admission = turns
            .insert_user_turn_and_message(InsertUserTurnInput {
                unanswerable: crate::turns::store::Unanswerable::Refuse,
                wanted_at: None,
                opens: None,
                conversation_id: sigo_types::id::ConversationId::owner(bot_id),
                speaker: None,
                bot_id: bot_id.clone(),
                turn_id: turn_id.to_owned(),
                operation_id: format!("op_{turn_id}").parse().unwrap(),
                display_text: text.to_owned(),
                source: crate::MessageSource::TrustedDevice,
                quote: None,
                attachments: crate::MessageAttachments::default(),
                staged_in: None,
                prompt_text: text.to_owned(),
                tainted,
                taint_source: None,
                reply_to_card_id: None,
                reply_to_title: None,
                reply: crate::turns::TurnReply::Always,
                now_ms: 2_000,
            })
            .await
            .unwrap();
        assert!(matches!(
            admission,
            crate::turns::store::UserTurnAdmission::Accepted(_)
        ));
        turns
            .settle_turn_done(bot_id, turn_id, reply, &[], 10, 2_010)
            .await
            .unwrap()
            .unwrap();
    }

    /// Everything the model gets with the next message `text`.
    async fn next_prompt(&self, bot_id: &BotId, text: &str) -> String {
        self.talk(bot_id, &"turn_next".parse().unwrap(), text, "Ok.", false)
            .await;
        let (system, messages, _) = self
            .bots
            .turns
            .build_turn_prompt(
                bot_id,
                &sigo_types::id::ConversationId::owner(bot_id),
                crate::ConversationKind::MAIN,
                &"turn_next".parse().unwrap(),
            )
            .await
            .unwrap();
        let texts: Vec<&str> = messages
            .iter()
            .map(|message| message.text.as_str())
            .collect();
        format!("{system}\n{}", texts.join("\n"))
    }

    async fn bundle(&self, bot_id: &BotId) -> Value {
        let bundle = build_migration_bundle(&self.bots, bot_id, 1)
            .await
            .unwrap()
            .unwrap();
        serde_json::to_value(bundle).unwrap()
    }

    /// Imports `bundle` as it arrives from `source`.
    async fn import(&self, bundle: &Value, bot_id: &BotId) -> Result<(), String> {
        import_migration(&self.bots, self.import_request(bundle, bot_id))
            .await
            .map(|_| ())
            .map_err(|trailer| trailer.domain_code)
    }

    fn import_request(&self, bundle: &Value, bot_id: &BotId) -> ImportMigrationRequest {
        let key = generate_snapshot_key().unwrap();
        let aad = bot_migration_bundle_aad(
            &"mig".parse().unwrap(),
            &"env-source".parse().unwrap(),
            &self.bots.environment_id,
            bot_id,
        );
        let secret = key.key_base64_url.expose_secret();
        let ciphertext = encrypt_e2e_json(secret, &aad, bundle).unwrap();
        ImportMigrationRequest {
            migration_id: "mig".to_owned(),
            bot_id: bot_id.to_string(),
            source_environment_id: "env-source".to_owned(),
            target_runtime: "local".to_owned(),
            content_hash: sha256_hex_str(&ciphertext),
            ciphertext,
            key_base64_url: secret.to_owned(),
        }
    }
}

impl Drop for Computer {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[derive(Clone, Default)]
struct Revocations(Arc<AtomicI64>);

impl RevocationEpochPort for Revocations {
    fn revocation_epoch(&self) -> BoxFuture<'_, Result<i64, DomainError>> {
        Box::pin(async move { Ok(self.0.load(Ordering::SeqCst)) })
    }
}

/// Uploads that the Service accepted, by path. `Service::reject` makes it refuse one kind of path.
#[derive(Clone, Default)]
struct Service {
    uploads: Arc<Mutex<HashMap<String, Value>>>,
    reject: Arc<Mutex<Option<&'static str>>>,
}

impl Service {
    async fn start(&self) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let service = self.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let mut stream = BufReader::new(stream);
                let mut request_line = String::new();
                stream.read_line(&mut request_line).await.unwrap();
                let mut length = 0;
                loop {
                    let mut header = String::new();
                    stream.read_line(&mut header).await.unwrap();
                    if header.trim().is_empty() {
                        break;
                    }
                    let header = header.to_ascii_lowercase();
                    if let Some(value) = header.strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0; length];
                stream.read_exact(&mut body).await.unwrap();
                let path = request_line.split(' ').nth(1).unwrap().to_owned();
                let reject = *service.reject.lock_unpoisoned();
                let status = if reject.is_some_and(|part| path.contains(part)) {
                    "503 Service Unavailable"
                } else {
                    let body = serde_json::from_slice(&body).unwrap();
                    service.uploads.lock_unpoisoned().insert(path, body);
                    "200 OK"
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nconnection: close\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{{}}"
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        origin
    }

    fn upload(&self, path: &str) -> Value {
        self.uploads
            .lock_unpoisoned()
            .get(path)
            .cloned()
            .unwrap_or_else(|| panic!("no upload at {path}"))
    }
}

struct Host {
    identity: Mutex<Option<RelayIdentity>>,
    signer: EnvironmentSigner,
}

impl Host {
    fn new() -> Self {
        Self {
            identity: Mutex::new(None),
            signer: EnvironmentSigner::generate().unwrap(),
        }
    }

    fn link(&self, origin: &str) -> EnvironmentId {
        let environment_id: EnvironmentId = "env-source".parse().unwrap();
        *self.identity.lock_unpoisoned() = Some(RelayIdentity {
            environment_id: environment_id.clone(),
            service_origin: ServiceOrigin::parse(origin).unwrap(),
        });
        environment_id
    }
}

impl RuntimeRelay for Host {
    fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
        Box::pin(async { Ok(self.identity.lock_unpoisoned().clone()) })
    }

    fn authorize(
        &self,
        identity: RelayIdentity,
        operation: RelayOperation,
        digest: [u8; 32],
    ) -> BoxFuture<'_, ServiceResult<SecretString>> {
        Box::pin(async move {
            if self.identity.lock_unpoisoned().as_ref() != Some(&identity) {
                return Err(ServiceError::Unauthorized);
            }
            sign_relay_request(&self.signer, &identity.environment_id, &operation, digest)
        })
    }
}

async fn open_publisher(computer: &Computer, revocations: &Revocations) -> BotSnapshotPublisher {
    open_publisher_with_window(computer, revocations, 1).await
}

async fn open_publisher_with_window(
    computer: &Computer,
    revocations: &Revocations,
    hot_window_size: usize,
) -> BotSnapshotPublisher {
    BotSnapshotPublisher::open(
        computer.dir.clone(),
        Arc::clone(&computer.bots),
        SnapshotPublisherConfig {
            hot_window_size,
            archive_page_size: 1,
            debounce_ms: 10,
        },
        Arc::new(revocations.clone()),
        Arc::<Host>::clone(&computer.host),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_publisher_refreshes_the_link_between_batches_and_stops_when_unlinked() {
    let computer = Computer::new(&"env-source".parse().unwrap()).await;
    let publisher = open_publisher(&computer, &Revocations::default()).await;
    assert!(!publisher.publish_all_now().await.published);
    let first = Service::default();
    computer.host.link(&first.start().await);
    assert!(publisher.publish_all_now().await.published);
    let second = Service::default();
    computer.host.link(&second.start().await);
    assert!(publisher.publish_all_now().await.published);
    assert!(!second.uploads.lock_unpoisoned().is_empty());
    *computer.host.identity.lock_unpoisoned() = None;
    assert!(!publisher.publish_all_now().await.published);
}

#[tokio::test]
async fn a_revocation_uploads_every_snapshot_again_under_a_new_key() {
    let computer = Computer::new(&"env-source".parse().unwrap()).await;
    let service = Service::default();
    let env = computer.host.link(&service.start().await);
    let bot = computer.create_bot().await;
    let revocations = Revocations::default();
    let publisher = open_publisher(&computer, &revocations).await;

    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    let revoked = publisher.key();
    let revoked_token = snapshot_read_token(revoked.key_base64_url.expose_secret(), &env).unwrap();
    let presence_path = format!("/v1/environments/{env}/bot-presence");
    assert_eq!(
        service.upload(&presence_path)["readTokenHash"],
        sha256_hex_str(revoked_token.expose_secret())
    );

    revocations.0.fetch_add(1, Ordering::SeqCst);
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);

    let key = publisher.key();
    assert_ne!(key.key_id, revoked.key_id);
    let presence = service.upload(&presence_path);
    assert_eq!(presence["keyId"], key.key_id.as_str());
    assert_ne!(
        presence["readTokenHash"],
        sha256_hex_str(revoked_token.expose_secret())
    );
    let read_path = format!("/v1/environments/{env}/bots/{bot}/read-snapshot");
    let read = service.upload(&read_path);
    let migration = service.upload(&format!(
        "/v1/environments/{env}/bots/{bot}/migration-snapshot"
    ));
    let seq = |upload: &Value| upload["snapshotSeq"].as_i64().unwrap();
    let mut sealed = vec![
        (bot_presence_snapshot_aad(&env, seq(&presence)), presence),
        (bot_read_snapshot_aad(&env, &bot, seq(&read)), read),
        (
            bot_migration_snapshot_aad(&env, &bot, seq(&migration)),
            migration,
        ),
    ];
    let uploads = service.uploads.lock_unpoisoned().clone();
    assert!(uploads.keys().any(|path| path.contains("/pages/")));
    for (path, upload) in uploads {
        if let Some(page) = path.strip_prefix(&format!("{read_path}/pages/")) {
            sealed.push((
                bot_archive_page_aad(&env, &bot, &page.parse().unwrap()),
                upload,
            ));
        }
    }
    for (aad, upload) in sealed {
        let ciphertext = upload["ciphertext"].as_str().unwrap();
        decrypt_e2e_json(key.key_base64_url.expose_secret(), &aad, ciphertext).unwrap();
        assert!(
            decrypt_e2e_json(revoked.key_base64_url.expose_secret(), &aad, ciphertext).is_err()
        );
    }
}

#[tokio::test]
async fn a_revocation_while_the_runtime_was_stopped_replaces_the_key_at_the_next_start() {
    let computer = Computer::new(&"env-source".parse().unwrap()).await;
    let revocations = Revocations::default();
    let first = open_publisher(&computer, &revocations).await.key();
    assert_eq!(
        open_publisher(&computer, &revocations).await.key().key_id,
        first.key_id
    );
    revocations.0.fetch_add(1, Ordering::SeqCst);
    assert_ne!(
        open_publisher(&computer, &revocations).await.key().key_id,
        first.key_id
    );
}

#[tokio::test]
async fn a_new_key_counts_as_published_only_after_every_upload() {
    let published = |dir: &Path| {
        let raw = std::fs::read_to_string(dir.join("snapshot-key.json")).unwrap();
        serde_json::from_str::<Value>(&raw).unwrap()["published"].clone()
    };
    let computer = Computer::new(&"env-source".parse().unwrap()).await;
    let service = Service::default();
    computer.host.link(&service.start().await);
    computer.create_bot().await;
    let publisher = open_publisher(&computer, &Revocations::default()).await;

    *service.reject.lock_unpoisoned() = Some("migration-snapshot");
    publisher.publish_all_now().await;
    assert_eq!(published(&computer.dir), json!(false));

    *service.reject.lock_unpoisoned() = None;
    publisher.publish_all_now().await;
    assert_eq!(published(&computer.dir), json!(true));
}

#[tokio::test]
async fn a_migration_bundle_leaves_the_webhook_secret_behind() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let bundle = source.bundle(&bot).await;
    assert!(!bundle.to_string().contains(HMAC_SECRET));
    let route = &bundle["routines"]["routines"][0];
    assert_eq!(route["webhookRoute"]["routeId"], "route-1");
    assert_eq!(
        route["trigger"],
        json!({
            "kind": "webhook",
            "routeId": "route-1",
            "maskedUrl": "https://hooks.example.test/wh/masked",
            "hmacAlgorithm": "sha256",
            "hasHmacSecret": true,
            "relayRegistered": true,
        })
    );

    // The destination says what the user has to do before deliveries are accepted again.
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    target.import(&bundle, &bot).await.unwrap();
    let items = target.bundle(&bot).await["core"]["items"].to_string();
    assert!(
        items.contains("Enter the webhook secret of Deploy Hook again"),
        "{items}"
    );
}

#[tokio::test]
async fn a_moved_bot_does_not_remember_what_it_forgot() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    source
        .talk(
            &bot,
            &"turn_1".parse().unwrap(),
            "Read the page",
            "OUTSIDE TEXT says hi",
            true,
        )
        .await;
    source
        .bots
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            conversation_id: bot.to_string(),
            bot_id: bot.to_string(),
        })
        .await
        .unwrap();
    source
        .talk(
            &bot,
            &"turn_2".parse().unwrap(),
            "Use pnpm",
            "Noted.",
            false,
        )
        .await;

    target
        .import(&source.bundle(&bot).await, &bot)
        .await
        .unwrap();

    let prompt = target.next_prompt(&bot, "And now?").await;
    assert!(!prompt.contains("OUTSIDE TEXT"), "{prompt}");
    assert!(prompt.contains("Use pnpm"), "{prompt}");
    assert!(prompt.contains("And now?"), "{prompt}");
    assert_eq!(
        target.bundle(&bot).await["core"]["context"]["tainted"],
        json!(false)
    );
    // The person still reads all of it.
    let items = target.bundle(&bot).await["core"]["items"].to_string();
    assert!(items.contains("OUTSIDE TEXT"), "{items}");
}

#[tokio::test]
async fn a_moved_bot_keeps_the_summary_of_its_compacted_conversation() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    source
        .talk(
            &bot,
            &"turn_1".parse().unwrap(),
            "Rule: use pnpm",
            "Long answer",
            false,
        )
        .await;
    // The last complete turn stays verbatim even when it fills the retention budget.
    source
        .talk(
            &bot,
            &"turn_2".parse().unwrap(),
            "Show the latest changes",
            &"a".repeat(64_000),
            false,
        )
        .await;
    source
        .bots
        .core
        .store
        .sqlite()
        .write_async(|conn| {
            conn.execute_batch(
                "INSERT INTO bot_compaction_mirror (bot_id, conversation_id, compaction_epoch,
                    summary, constraints_json, compacted_through_seq, tainted, updated_at)
                 SELECT bot_id, conversation_id, 1, 'The owner said: Rule: use pnpm', '[]', MAX(seq),
                    0, 5 FROM bot_conversation_items WHERE turn_id = 'turn_1' GROUP BY bot_id;",
            )?;
            Ok(())
        })
        .await
        .unwrap();
    target
        .import(&source.bundle(&bot).await, &bot)
        .await
        .unwrap();
    let prompt = target.next_prompt(&bot, "And now?").await;
    assert!(prompt.contains("<compaction>"), "{prompt}");
    assert!(prompt.contains("Rule: use pnpm"));
    assert!(prompt.contains("Show the latest changes"));
}

#[tokio::test]
async fn a_moved_bot_waits_for_no_connection() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let turn: TurnId = "turn_linear".parse().unwrap();
    source
        .talk(&bot, &turn, "List issues", "Please sign in.", false)
        .await;
    let payload = json!({ "title": "Linear needs you to sign in again", "turnId": turn });
    source
        .bots
        .turns
        .open_decision_card(&bot, "connector", "linear", &payload, false)
        .await
        .unwrap();
    target
        .import(&source.bundle(&bot).await, &bot)
        .await
        .unwrap();
    let cards = target.bots.turns.turn_store().list_decision_cards(&bot);
    let card = cards.await.unwrap().remove(0);
    assert_eq!(card.turn_id, Some(turn));
    assert_eq!(card.status, "superseded");
    assert!(card.settled_at.is_some());
    assert_eq!(
        card.stale_reason.as_deref(),
        Some("The Bot moved to another computer. Ask it again.")
    );
    let moved = target.bots.core.bot_store.get_bot(&bot).await.unwrap();
    assert_eq!(moved.unwrap().needs_you_count, 0);
}

#[tokio::test]
async fn a_moved_bot_keeps_its_context_taint() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let clean = source.create_bot().await;
    let tainted = source.create_bot().await;
    source.taint_context(&tainted).await;
    let bundle = source.bundle(&clean).await;
    target.import(&bundle, &clean).await.unwrap();
    target
        .import(&source.bundle(&tainted).await, &tainted)
        .await
        .unwrap();
    assert_eq!(
        target.bundle(&clean).await["core"]["context"]["tainted"],
        json!(false)
    );
    assert_eq!(
        target.bundle(&tainted).await["core"]["context"]["tainted"],
        json!(true)
    );
}

#[tokio::test]
async fn a_bundle_of_another_version_is_refused_and_says_which_computer_to_update() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    assert_eq!(bundle["version"], 16);
    for (version, says) in [
        (
            15,
            "This Bot comes from an older version of Sigo. Update Sigo on the computer it comes \
             from, then move it again.",
        ),
        (
            17,
            "This Bot comes from a newer version of Sigo. Update Sigo on this computer, then move \
             it again.",
        ),
    ] {
        bundle["version"] = json!(version);
        let refused = import_migration(&target.bots, target.import_request(&bundle, &bot)).await;
        let refused = refused.unwrap_err();
        assert_eq!(
            (refused.domain_code.as_str(), refused.message.as_str()),
            ("invalid_bundle", says)
        );
    }
    assert_eq!(
        target.bots.core.bot_store.get_bot(&bot).await.unwrap(),
        None
    );
}

impl Computer {
    /// What the Bot said in Main, as another conversation reads it, and whether that is untrusted.
    async fn read_by_another(&self, bot: &BotId) -> Vec<(String, bool)> {
        let main = sigo_types::id::ConversationId::owner(bot);
        let store = &self.bots.core.turn_store;
        let read = store.read_part(bot, &main, None, 8_192).await.unwrap();
        let messages = read.unwrap().messages.into_iter();
        messages
            .filter(|message| !message.from_owner)
            .map(|message| (message.text, message.untrusted))
            .collect()
    }
}

/// The turns stay behind, and only they say what a message was based on (ADR-0116).
#[tokio::test]
async fn what_a_moved_bot_said_before_is_read_as_untrusted() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let greeting = source.read_by_another(&bot).await;
    let [(hello, false)] = greeting.as_slice() else {
        panic!("{greeting:?}");
    };
    let turn = "turn_web".parse().unwrap();
    let page = "The page says: OUTSIDE TEXT";
    source.talk(&bot, &turn, "Read it", page, true).await;

    target
        .import(&source.bundle(&bot).await, &bot)
        .await
        .unwrap();
    // Sigo wrote the greeting, so a Bot that only greeted is as clean as a new one.
    assert_eq!(
        target.read_by_another(&bot).await,
        [(hello.clone(), false), (page.to_owned(), true)]
    );
    // What it says here from an empty context is known again.
    let clean = StartCleanBotContextRequest {
        conversation_id: bot.to_string(),
        bot_id: bot.to_string(),
    };
    let turns = &target.bots.turns;
    turns.start_clean_context(clean).await.unwrap();
    let turn = "turn_here".parse().unwrap();
    target.talk(&bot, &turn, "Thanks", "Noted.", false).await;
    let read = target.read_by_another(&bot).await;
    assert_eq!(read.last().unwrap(), &("Noted.".to_owned(), false));
}

#[tokio::test]
async fn main_of_a_moved_bot_has_the_time_of_the_line_about_the_move() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let bundle = source.bundle(&bot).await;
    target.import(&bundle, &bot).await.unwrap();
    let moved = target.bundle(&bot).await;
    let line = moved["core"]["items"].as_array().unwrap().last().unwrap();
    let store = &target.bots.core.turn_store;
    let listed = store.owner_conversations(&bot).await.unwrap();
    assert_eq!(listed[0].last_activity_at, line["createdAt"]);
}

fn outside_conversation(bot: &BotId) -> Value {
    json!({
        "id": "group_1", "title": "Engineering", "sourceLabel": "#eng", "ended": true,
        "accessLevel": "answer_only", "lastActivityAt": 110, "readSeq": 0,
        "items": [{
            "botId": bot, "conversationId": "group_1", "id": "item_group_1", "seq": 1,
            "kind": "user_message", "turnId": "turn_group_1", "createdAt": 110,
            "speaker": "Mei", "source": {"kind": "untrusted", "label": "#eng"}, "text": "Hello"
        }],
        "context": {
            "compactedThroughSeq": 1, "summary": "A greeting", "constraints": [], "tainted": true
        }
    })
}

#[tokio::test]
async fn a_move_keeps_an_independently_identified_main_conversation() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    bundle["core"]["bot"]["ownerConversationId"] = json!("separate_main");
    for item in bundle["core"]["items"].as_array_mut().unwrap() {
        item["conversationId"] = json!("separate_main");
    }
    target.import(&bundle, &bot).await.unwrap();
    let moved = target.bundle(&bot).await;
    assert_eq!(moved["core"]["bot"]["ownerConversationId"], "separate_main");
    assert!(
        moved["core"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["conversationId"] == "separate_main")
    );
}

#[tokio::test]
async fn a_move_rejects_wrong_owner_and_unattributed_outside_messages_before_import() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    target.import(&bundle, &bot).await.unwrap();
    let before = target.bundle(&bot).await;
    bundle["core"]["outsideConversations"] = json!([outside_conversation(&bot)]);

    assert_eq!(bundle["core"]["bot"]["ownerConversationScope"], "main");
    let mut wrong_scope = bundle.clone();
    wrong_scope["core"]["bot"]["ownerConversationScope"] = json!("unknown");
    let mut wrong_owner = bundle.clone();
    wrong_owner["core"]["bot"]["ownerConversationId"] = json!("group_1");
    let mut missing_source = bundle.clone();
    missing_source["core"]["outsideConversations"][0]["items"][0]
        .as_object_mut()
        .unwrap()
        .remove("source");
    let mut trusted_source = bundle.clone();
    trusted_source["core"]["outsideConversations"][0]["items"][0]["source"] =
        json!({"kind": "trusted_device"});
    let mut missing_speaker = bundle;
    missing_speaker["core"]["outsideConversations"][0]["items"][0]
        .as_object_mut()
        .unwrap()
        .remove("speaker");
    for invalid in [
        wrong_scope,
        wrong_owner,
        missing_source,
        trusted_source,
        missing_speaker,
    ] {
        assert_eq!(
            target.import(&invalid, &bot).await.unwrap_err(),
            "invalid_bundle"
        );
        assert_eq!(target.bundle(&bot).await, before);
    }
}

#[tokio::test]
async fn large_outside_transcripts_share_the_encrypted_read_snapshot_with_the_owner() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut outside = Vec::new();
    for group in 1..=5 {
        let mut conversation = outside_conversation(&bot);
        let id = format!("group_{group}");
        conversation["id"] = json!(id);
        let mut items = Vec::new();
        for seq in 1..=80 {
            let mut item = conversation["items"][0].clone();
            item["id"] = json!(format!("item_{group}_{seq}"));
            item["conversationId"] = json!(id);
            item["seq"] = json!(seq);
            item["text"] = json!("x".repeat(32_000));
            items.push(item);
        }
        conversation["items"] = Value::Array(items);
        outside.push(conversation);
    }
    let windows = published_outside_windows(&source, &target, &bot, outside).await;
    assert_eq!(windows.len(), 5);
    for window in windows {
        let items = window["items"].as_array().unwrap();
        assert!(items.len() >= 48);
        for (index, item) in items.iter().rev().enumerate() {
            assert_eq!(item["seq"], 80 - index);
        }
    }
}

#[tokio::test]
async fn a_shorter_message_can_fill_a_window_when_the_newest_does_not_fit() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut outside = Vec::new();
    for group in 1..=250 {
        let mut conversation = outside_conversation(&bot);
        let id = format!("group_{group:03}");
        conversation["id"] = json!(id);
        let mut short = conversation["items"][0].clone();
        short["conversationId"] = json!(id);
        short["id"] = json!(format!("item_{group}_1"));
        let mut long = short.clone();
        long["id"] = json!(format!("item_{group}_2"));
        long["seq"] = json!(2);
        long["text"] = json!("x".repeat(32_000));
        conversation["items"] = json!([short, long]);
        outside.push(conversation);
    }
    let windows = published_outside_windows(&source, &target, &bot, outside).await;
    assert_eq!(windows.len(), 250);
    assert_eq!(windows.last().unwrap()["items"][0]["text"], "Hello");
}

async fn published_outside_windows(
    source: &Computer,
    target: &Computer,
    bot: &BotId,
    outside: Vec<Value>,
) -> Vec<Value> {
    let mut bundle = source.bundle(bot).await;
    let owner_items = bundle["core"]["items"].clone();
    bundle["core"]["outsideConversations"] = Value::Array(outside);
    // The history is larger than a single RPC import. Seed the local Bot through the
    // migration service so the publisher sees the same history as a long-running Bot.
    let request = target.import_request(&bundle, bot);
    import_bot_migration(
        &target.bots,
        super::migration::ImportMigration {
            migration_id: request.migration_id.parse().unwrap(),
            bot_id: bot.clone(),
            source_environment_id: request.source_environment_id.parse().unwrap(),
            target_runtime: request.target_runtime,
            ciphertext: request.ciphertext,
            content_hash: request.content_hash,
            key: request.key_base64_url.into(),
        },
    )
    .await
    .unwrap();

    let service = Service::default();
    let env = target.host.link(&service.start().await);
    let publisher = open_publisher_with_window(target, &Revocations::default(), 80).await;
    *service.reject.lock_unpoisoned() = Some("migration-snapshot");
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    assert!(
        !crate::load_or_create_snapshot_key(&target.dir, 0)
            .await
            .unwrap()
            .published
    );
    let read = service.upload(&format!("/v1/environments/{env}/bots/{bot}/read-snapshot"));
    let ciphertext = read["ciphertext"].as_str().unwrap();
    assert!(
        ciphertext.len() <= 10 * 1024 * 1024,
        "encoded bytes: {}",
        ciphertext.len()
    );
    let aad = bot_read_snapshot_aad(&env, bot, read["snapshotSeq"].as_i64().unwrap());
    let snapshot = decrypt_e2e_json(
        publisher.key().key_base64_url.expose_secret(),
        &aad,
        ciphertext,
    )
    .unwrap();
    // The destination appends its own migration receipt to the original history.
    assert_eq!(snapshot["bot"]["ownerConversationScope"], "main");
    let owner = snapshot["items"].as_array().unwrap();
    assert!(owner.starts_with(owner_items.as_array().unwrap()));
    assert_eq!(owner.last().unwrap()["kind"], "activity_summary");
    snapshot["outsideConversations"].as_array().unwrap().clone()
}

#[tokio::test]
async fn a_move_preserves_outside_transcripts_and_their_own_checkpoints() {
    use sigo_protocol::bots::v1::{GetBotConversationRequest, GetBotRequest};
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    let outside = outside_conversation(&bot);
    bundle["core"]["outsideConversations"] = json!([outside]);
    target.import(&bundle, &bot).await.unwrap();
    let moved = target.bundle(&bot).await;
    assert_eq!(moved["core"]["outsideConversations"], json!([outside]));
    assert_eq!(moved["core"]["context"], bundle["core"]["context"]);
    let details = target
        .bots
        .get_bot(&GetBotRequest {
            bot_id: bot.to_string(),
            protocol_version: crate::BOT_CONVERSATION_PROTOCOL_VERSION,
        })
        .await
        .unwrap();
    assert_eq!(details.outside_conversations[0].title, "Engineering");
    assert!(details.outside_conversations[0].ended);
    let mut request = GetBotConversationRequest {
        bot_id: bot.to_string(),
        conversation_id: "group_1".to_owned(),
    };
    let transcript = target.bots.get_bot_conversation(&request).await.unwrap();
    assert_eq!(transcript.items[0].text, "Hello");
    assert_eq!(transcript.compacted_through_seq, 1);
    let service = Service::default();
    let env = target.host.link(&service.start().await);
    let publisher = open_publisher(&target, &Revocations::default()).await;
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    let read = service.upload(&format!("/v1/environments/{env}/bots/{bot}/read-snapshot"));
    let aad = bot_read_snapshot_aad(&env, &bot, read["snapshotSeq"].as_i64().unwrap());
    let snapshot = decrypt_e2e_json(
        publisher.key().key_base64_url.expose_secret(),
        &aad,
        read["ciphertext"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(snapshot["items"].as_array().unwrap().len(), 1);
    assert_eq!(
        snapshot["outsideConversations"][0]["items"],
        outside["items"]
    );
    assert_eq!(
        snapshot["outsideConversations"][0]["compactedThroughSeq"],
        1
    );
    // The same call reads the Main conversation, and each read holds its own items only.
    let owner_id = bot.to_string();
    request.conversation_id = owner_id.clone();
    let main = target.bots.get_bot_conversation(&request).await.unwrap();
    assert_ne!(main.items, []);
    assert!(
        main.items
            .iter()
            .all(|item| item.conversation_id == bot.as_str())
    );
    request.conversation_id = String::new();
    assert!(target.bots.get_bot_conversation(&request).await.is_err());
    request.conversation_id = "group_1".to_owned();
    let refused = target
        .bots
        .turns
        .send_message(sigo_protocol::bots::v1::SendBotMessageRequest {
            wanted_at: None,
            bot_id: owner_id.clone(),
            conversation_id: request.conversation_id.clone(),
            operation_id: "op_attempt".to_owned(),
            text: "Try to write here".to_owned(),
            untrusted_source: String::new(),
            opens_conversation: false,
            attachment_ids: Vec::new(),
        })
        .await
        .unwrap_err();
    assert_eq!(refused.status_code(), sigo_rpc::StatusCode::InvalidArgument);
    request.bot_id = target.create_bot().await.to_string();
    assert!(target.bots.get_bot_conversation(&request).await.is_err());
    bundle["core"]["outsideConversations"][0]["context"]["tainted"] = json!(false);
    assert_eq!(
        target.import(&bundle, &bot).await,
        Err("invalid_bundle".to_owned())
    );
    let mut active_bundle = moved;
    active_bundle["core"]["outsideConversations"][0]["ended"] = json!(false);
    target.import(&active_bundle, &bot).await.unwrap();
    let mut reset = StartCleanBotContextRequest {
        bot_id: request.bot_id,
        conversation_id: "group_1".to_owned(),
    };
    assert!(
        target
            .bots
            .turns
            .start_clean_context(reset.clone())
            .await
            .is_err()
    );
    reset.bot_id = bot.to_string();
    target.bots.turns.start_clean_context(reset).await.unwrap();
    let cleaned = target.bundle(&bot).await;
    assert_eq!(cleaned["core"]["context"], active_bundle["core"]["context"]);
    assert_eq!(
        cleaned["core"]["outsideConversations"][0]["context"]["tainted"],
        true
    );
    assert_eq!(
        cleaned["core"]["outsideConversations"][0]["context"]["summary"],
        ""
    );
    let items = cleaned["core"]["outsideConversations"][0]["items"]
        .as_array()
        .unwrap();
    assert_eq!(&items[..1], outside["items"].as_array().unwrap());
    assert_eq!(items[1]["kind"], "system_notice");
    assert_eq!(items[1]["code"], "context_reset");
    assert_eq!(items[1]["conversationId"], "group_1");
}

/// The record of a picture that came with the only message of [`outside_conversation`].
fn moved_picture(id: &str, position: u32, bytes: &Value) -> Value {
    json!({
        "conversationId": "group_1", "itemId": "item_group_1", "position": position,
        "sha256": "ab".repeat(32), "createdAt": 100,
        "record": {
            "id": id, "name": "error.png", "mediaType": "image/png", "size": 412_000,
            "kind": {"type": "image", "width": 1440, "height": 900}, "quoted": false,
            "bytes": bytes
        }
    })
}

#[tokio::test]
async fn a_move_carries_the_records_of_attachments_and_the_read_snapshot_shows_them() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    assert_eq!(bundle["core"]["attachments"], json!([]));
    bundle["core"]["outsideConversations"] = json!([outside_conversation(&bot)]);
    let awaited =
        json!({"state": "awaited", "environmentId": "env-first", "computerName": "Mac mini"});
    let no_room = json!({"state": "removed", "reason": "no_room"});
    bundle["core"]["attachments"] = json!([
        moved_picture("att_1", 0, &json!({"state": "kept"})),
        moved_picture("att_2", 1, &awaited),
        moved_picture("att_3", 2, &no_room),
    ]);
    let named = json!([{"task_id": "task_1", "position": 0, "attachment_id": "att_1",
        "name": "error.png"}]);
    bundle["core"]["work"]["bot_task_attachments"] = named.clone();
    bundle["core"]["decisionCards"] = json!([{
        "id":"proposal","botId":bot,"conversationId":"group_1","turnId":"turn_group_1",
        "kind":"question","status":"pending","version":1,
        "origin":{"conversationId":"group_1","speaker":"Mei","sourceLabel":"#eng","title":"Engineering"},
        "payload":{"title":"Fix login","prompt":"Proposed Task",
            "proposal":{"description":"Fix redirect","checklist":["Sign in"],"attachmentIds":["att_3","att_1"]},
            "answerableOn":"trusted_device","allowFreeText":false,
            "options":[{"key":"start","label":"Start"},{"key":"decline","label":"Don't start"}]},
        "createdAt":110,"updatedAt":110,
    }]);
    target.import(&bundle, &bot).await.unwrap();

    let not_moved = json!({"state": "removed", "reason": "not_moved"});
    let arrived = [
        moved_picture("att_1", 0, &not_moved),
        moved_picture("att_2", 1, &not_moved),
        moved_picture("att_3", 2, &no_room),
    ];
    let moved = target.bundle(&bot).await;
    assert_eq!(moved["core"]["attachments"], json!(arrived));
    assert_eq!(moved["core"]["work"]["bot_task_attachments"], named);
    // A proposal that waits names them on the new computer too, and the bundle has each record once.
    let card = &moved["core"]["decisionCards"][0];
    assert_eq!(
        card["payload"]["proposal"]["attachmentIds"],
        json!(["att_3", "att_1"])
    );
    assert!(card.get("attachments").is_none());

    let service = Service::default();
    let env = target.host.link(&service.start().await);
    let publisher = open_publisher(&target, &Revocations::default()).await;
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    let read = service.upload(&format!("/v1/environments/{env}/bots/{bot}/read-snapshot"));
    let aad = bot_read_snapshot_aad(&env, &bot, read["snapshotSeq"].as_i64().unwrap());
    let key = publisher.key();
    let key = key.key_base64_url.expose_secret();
    let snapshot = decrypt_e2e_json(key, &aad, read["ciphertext"].as_str().unwrap()).unwrap();
    let records = arrived.map(|mut one| one["record"].take());
    assert_eq!(
        snapshot["outsideConversations"][0]["items"][0]["attachments"],
        json!(records)
    );
    assert_eq!(
        snapshot["decisionCards"][0]["attachments"],
        json!([records[2], records[0]])
    );
}

#[tokio::test]
async fn a_record_without_its_message_does_not_arrive() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    bundle["core"]["outsideConversations"] = json!([outside_conversation(&bot)]);
    let picture = moved_picture("att_1", 0, &json!({"state": "kept"}));
    bundle["core"]["attachments"] = json!([picture]);

    let mut elsewhere = bundle.clone();
    elsewhere["core"]["attachments"][0]["itemId"] = json!("item_other");
    let mut no_hash = bundle.clone();
    no_hash["core"]["attachments"][0]["sha256"] = json!("");
    let mut by_itself = bundle.clone();
    by_itself["core"]["outsideConversations"][0]["items"][0]["attachments"] =
        json!([picture["record"]]);
    let mut left_out = bundle.clone();
    left_out["core"]
        .as_object_mut()
        .unwrap()
        .remove("attachments");
    for invalid in [elsewhere, no_hash, by_itself, left_out] {
        let refused = target.import(&invalid, &bot).await;
        assert_eq!(refused, Err("invalid_bundle".to_owned()));
    }
    assert_eq!(
        target.bots.core.bot_store.get_bot(&bot).await.unwrap(),
        None
    );
}

/// Gives `bot` the Task `t1`, whose agent runs and has a question open.
fn seed_running_task(source: &Computer, bot: &BotId) {
    let id = bot.clone();
    source
        .bots
        .core
        .store
        .sqlite()
        .write(move |conn| {
            conn.execute_batch(&format!(
                r#"INSERT INTO task_tasks (id, assignee_bot, requirements_version, outcome, created_at, updated_at)
                    VALUES ('t1', '{id}', 1, 'open', 1, 1);
                INSERT INTO task_requirements VALUES ('t1', 1, 'Fix the login page', '', 1);
                INSERT INTO attempt_work (task_id, created_at, updated_at) VALUES ('t1', 1, 1);
                INSERT INTO attempt_history (id, task_id, position, terminal, origin,
                    requirements_version, directory, status, created_at, started_at, placed)
                VALUES ('a1', 't1', 0, '{{"bot":"a1"}}', '"dispatched"', 1, '{{"named":"/work"}}',
                    'running', 1, 1, 1);
                INSERT INTO attempt_terminals (task_id, terminal, hold) VALUES ('t1', '{{"bot":"a1"}}', 'held');
                INSERT INTO attempt_launches (attempt_id, core_id, directory)
                    VALUES ('a1', 'core', '/work');
                INSERT INTO attempt_requests VALUES ('t1', 'r1', 0, 'a1', 'owner_question',
                    'open', 1);"#
            ))?;
            Ok(())
        })
        .unwrap();
}

impl Computer {
    async fn tasks(&self, bot_id: &BotId) -> Vec<LocalTask> {
        let request = ListLocalTasksRequest {
            bot_id: bot_id.to_string(),
        };
        self.bots
            .local_tasks()
            .unwrap()
            .list(request)
            .await
            .unwrap()
            .tasks
    }
}

#[tokio::test]
async fn a_moved_bot_brings_its_local_tasks_and_leaves_its_agents_behind() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    seed_running_task(&source, &bot);
    let export = |mode: &str| ExportMigrationRequest {
        bot_id: bot.to_string(),
        target_environment_id: "env-target".to_owned(),
        target_runtime: "local".to_owned(),
        active_task_mode: mode.to_owned(),
        ..ExportMigrationRequest::default()
    };
    let asked = export_migration(&source.bots, export("wait"))
        .await
        .unwrap();
    assert_eq!(asked.status, "active_tasks_running");
    assert_eq!(asked.active_tasks[0].title, "Fix the login page");

    // The background snapshot does not wait, so the work can still be under way in it.
    target
        .import(&source.bundle(&bot).await, &bot)
        .await
        .unwrap();
    let task = target.tasks(&bot).await.remove(0);
    assert_eq!(task.title, "Fix the login page");
    assert_eq!(task.attempts[0].state(), TaskAttemptState::Lost);
    assert_eq!(task.state(), LocalTaskState::NeedsYou);
    assert_eq!(task.open_decisions.len(), 1);

    let interrupted = export_migration(&source.bots, export("interrupt"))
        .await
        .unwrap();
    assert_eq!(interrupted.status, "ready");
    assert_eq!(interrupted.interrupted_task_ids, ["t1"]);
    let left = source.tasks(&bot).await.remove(0);
    assert_eq!(left.attempts[0].state(), TaskAttemptState::Canceled);
    // The question how to go on moves with the Bot.
    assert_eq!(left.state(), LocalTaskState::NeedsYou);
    assert_eq!(left.open_decisions.len(), 1);

    // A damaged row stops the whole move.
    let mut damaged = source.bundle(&bot).await;
    damaged["core"]["work"]["bot_attempts"][0]["origin"] = json!("nonsense");
    damaged["core"]["bot"]["name"] = json!("Damaged");
    assert!(target.import(&damaged, &bot).await.is_err());
    let kept = target
        .bots
        .core
        .bot_store
        .get_bot(&bot)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kept.name, "Iris");
}

#[tokio::test]
async fn migration_preserves_the_wire_errors_for_invalid_input_and_a_missing_bot() {
    let computer = Computer::new(&"env-source".parse().unwrap()).await;
    let request = ExportMigrationRequest {
        bot_id: "missing".to_owned(),
        target_environment_id: "env-target".to_owned(),
        target_runtime: "local".to_owned(),
        ..Default::default()
    };
    let invalid = export_migration(
        &computer.bots,
        ExportMigrationRequest {
            active_task_mode: "cancel".to_owned(),
            ..request.clone()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        invalid,
        sigo_rpc::Trailer::error(
            sigo_rpc::StatusCode::InvalidArgument,
            "invalid_request",
            "Invalid activeTaskMode.",
        )
    );
    let missing = export_migration(&computer.bots, request).await.unwrap_err();
    assert_eq!(
        missing,
        sigo_rpc::Trailer::error(
            sigo_rpc::StatusCode::NotFound,
            "bot_not_found",
            "Bot not found.",
        )
    );
}

#[tokio::test]
async fn migration_preserves_wire_errors_for_corrupt_bundles() {
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = "bot".parse().unwrap();
    let request = target.import_request(&json!({}), &bot);
    let mut tampered = request.clone();
    tampered.ciphertext.push('A');
    let mismatch = import_migration(&target.bots, tampered.clone())
        .await
        .unwrap_err();
    assert_eq!(
        mismatch,
        sigo_rpc::Trailer::error(
            sigo_rpc::StatusCode::InvalidArgument,
            "hash_mismatch",
            "Migration ciphertext hash mismatch.",
        )
    );
    tampered.content_hash = sha256_hex_str(&tampered.ciphertext);
    let failure = import_bot_migration(&target.bots, tampered.clone().try_into().unwrap())
        .await
        .unwrap_err();
    assert!(
        std::error::Error::source(&failure).is_some_and(
            <dyn std::error::Error + 'static>::is::<super::crypto::SnapshotCryptoError>
        )
    );
    let failed = import_migration(&target.bots, tampered).await.unwrap_err();
    assert_eq!(
        failed,
        sigo_rpc::Trailer::error(
            sigo_rpc::StatusCode::InvalidArgument,
            "decryption_failed",
            "Failed to decrypt migration bundle.",
        )
    );
    let invalid = import_migration(&target.bots, request).await.unwrap_err();
    assert_eq!(
        invalid,
        sigo_rpc::Trailer::error(
            sigo_rpc::StatusCode::InvalidArgument,
            "invalid_bundle",
            "Invalid migration bundle payload.",
        )
    );
}

#[tokio::test]
async fn a_failed_migration_rolls_back_the_bot_and_its_tasks() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    target.import(&bundle, &bot).await.unwrap();
    let before = target.bundle(&bot).await;
    bundle["core"]["bot"]["name"] = json!("Renamed");
    let task = json!({ "id": "t1", "requirements_version": 1, "outcome": "open", "created_at": 1,
        "updated_at": 1 });
    bundle["core"]["work"]["task_tasks"] = json!([task, task]);
    let request = target.import_request(&bundle, &bot);
    let failure = import_migration(&target.bots, request).await.unwrap_err();
    assert_eq!(failure.status, sigo_rpc::StatusCode::Internal as i32);
    assert_eq!(failure.domain_code, "");
    assert!(
        failure
            .message
            .starts_with("SQLite error: UNIQUE constraint failed: task_tasks.")
    );
    assert!(failure.details.is_empty());
    assert_eq!(target.bundle(&bot).await, before);
}

#[tokio::test]
async fn migration_checks_active_tasks_before_exporting_an_encrypted_bundle() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let request = ExportMigrationRequest {
        bot_id: bot.to_string(),
        target_environment_id: "env-target".to_owned(),
        target_runtime: "local".to_owned(),
        check_only: true,
        ..Default::default()
    };
    let ready = export_migration(&source.bots, request.clone())
        .await
        .unwrap();
    assert_eq!(ready.status, "ready");
    assert_eq!(ready.source_environment_id, "env-source");
    assert_eq!(ready.source_environment_name, "Studio Mac");
    assert_eq!(ready.bot_id, bot.as_str());
    assert_eq!(ready.active_tasks.len(), 0);
    assert_eq!(ready.interrupted_task_ids.len(), 0);
    let imported = import_migration(
        &target.bots,
        ImportMigrationRequest {
            bot_id: ready.bot_id,
            migration_id: ready.migration_id,
            source_environment_id: ready.source_environment_id,
            target_runtime: "local".to_owned(),
            ciphertext: ready.ciphertext,
            content_hash: ready.content_hash,
            key_base64_url: ready.key_base64_url,
        },
    )
    .await
    .unwrap();
    assert_eq!(imported.bot.unwrap().id, bot.as_str());
    assert_eq!(imported.imported_routines_count, 1);
    assert_eq!(imported.imported_skills_count, 0);
    assert_eq!(imported.imported_tasks_count, 0);

    seed_running_task(&source, &bot);
    let active = export_migration(&source.bots, request).await.unwrap();
    assert_eq!(active.status, "active_tasks_running");
    assert_eq!(active.ciphertext, "");
    assert_eq!(active.key_base64_url, "");
    assert_eq!(active.active_tasks.len(), 1);
    assert_eq!(active.active_tasks[0].task_id, "t1");
    assert_eq!(active.active_tasks[0].title, "Fix the login page");
}

#[tokio::test]
async fn a_moved_task_keeps_its_outside_origin_and_only_unacknowledged_lines() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    bundle["core"]["outsideConversations"] = json!([outside_conversation(&bot)]);
    let origin = json!({"conversationId":"group_1","speaker":"Mei","sourceLabel":"#eng","title":"Engineering"});
    bundle["core"]["decisionCards"] = json!([{
        "id":"proposal","botId":bot,"conversationId":"group_1","turnId":"turn_group_1",
        "kind":"question","status":"answered","version":2,"origin":origin,
        "payload":{"title":"Fix login","prompt":"Proposed Task","proposal":{"description":"Fix redirect","checklist":["Sign in"]},
            "answerableOn":"trusted_device","allowFreeText":false,
            "options":[{"key":"start","label":"Start"},{"key":"decline","label":"Don't start"}]},
        "answer":{"source":{"kind":"trusted_device"},"kind":"option","optionKey":"start","label":"Start"},
        "createdAt":110,"updatedAt":120,"settledAt":120,
    }]);
    let work = &mut bundle["core"]["work"];
    work["task_tasks"] = json!([{"id":"t1","requirements_version":1,"outcome":"open","created_at":120,"updated_at":120}]);
    work["task_requirements"] = json!([{"task_id":"t1","version":1,"title":"Fix login","description":"Fix redirect

- [ ] Sign in","created_at":120}]);
    work["bot_task_work"] = json!([{"task_id":"t1","bot_id":bot,"proposal_id":"proposal","created_at":120,"updated_at":120}]);
    work["bot_proposal_lines"] =
        json!([{"card_id":"proposal","position":1,"kind":"asked","acknowledged":1}]);
    let mut invalid = bundle.clone();
    invalid["core"]["decisionCards"][0]["payload"]["title"] = json!("\u{1f4a1}".repeat(101));
    assert_eq!(
        target.import(&invalid, &bot).await.unwrap_err(),
        "invalid_bundle"
    );
    target.import(&bundle, &bot).await.unwrap();
    let cards = target
        .bots
        .turns
        .turn_store()
        .list_decision_cards(&bot)
        .await
        .unwrap();
    assert_eq!(serde_json::to_value(&cards[0].origin).unwrap(), origin);
    let tasks = target.tasks(&bot).await;
    assert_eq!(tasks[0].outside_origin.as_ref().unwrap().speaker, "Mei");
    let group = "group_1".parse().unwrap();
    let pending = target
        .bots
        .turns
        .owner_messages()
        .proposal_lines(&bot, &group)
        .await
        .unwrap();
    assert_eq!(pending, []);
    let moved = target.bundle(&bot).await;
    assert_eq!(
        moved["core"]["work"]["bot_proposal_lines"],
        bundle["core"]["work"]["bot_proposal_lines"]
    );
}

#[tokio::test]
async fn a_move_preserves_the_private_hit_and_publishes_a_bounded_offline_window() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    let thread = "conv_hook";
    let user = |seq, turn, text: &str| {
        json!({"id":format!("message_{seq}"),"botId":bot,"conversationId":thread,
        "seq":seq,"kind":"user_message","turnId":turn,"createdAt":seq,"text":text,"source":{"kind":"trusted_device"}})
    };
    bundle["core"]["routineHits"] = json!([{
       "hit":{"id":"hit_a","operationId":"op_a","botId":bot,"conversationId":thread,"turnId":"turn_a",
          "routineId":"rtn_deploy","name":"Deploy Hook","instructions":"Check","triggerKind":"webhook",
          "triggerSummary":"New deployment","triggerInput":"Deploy","manual":false,"scheduledFor":1,
          "createdAt":1,"tainted":true,"webhookVerified":false,"entityKey":"deploy",
          "status":"reported","report":"All clear","finishedAt":2},
       "conversation":{"scope":"routine","routineContext":"Deployment","webhookVerified":false,"readSeq":2,
          "lastActivityAt":3,"lastMessagePreview":"Explain",
          "context":{"compactedThroughSeq":1,"summary":"Inspect deploy","constraints":[],"tainted":true},
          "items":[user(1,"turn_a","Check"),{"id":"message_2","botId":bot,"conversationId":thread,
            "seq":2,"kind":"assistant_message","turnId":"turn_a","createdAt":2,
            "parts":[{"id":"reply","kind":"text","text":"All clear\nDetails"}]},user(3,"turn_b","Explain")]}
    }]);
    bundle["core"]["decisionCards"] = json!([{
        "id":"question_a","botId":bot,"conversationId":thread,"turnId":"turn_a",
        "kind":"question","status":"answered","version":2,
        "origin":{"conversationId":thread,"title":"Routine","sourceLabel":"a Routine without a signature","speaker":"another service"},
        "payload":{"title":"Check deploy","prompt":"Check now?","answerableOn":"trusted_device",
            "allowFreeText":false,"proposal":{"description":"Check the deploy","checklist":[]},
            "options":[{"key":"start","label":"Start"},{"key":"decline","label":"Don't start"}]},
        "answer":{"source":{"kind":"trusted_device"},"kind":"option","optionKey":"decline","label":"Don't start"},
        "createdAt":1,"updatedAt":2,"settledAt":2,
    }]);
    for (pointer, invalid) in [
        ("/core/routineHits/0/conversation/scope", json!("main")),
        ("/core/routineHits/0/hit/botId", json!("bot_other")),
        ("/core/routineHits/0/hit/routineId", json!("rtn_other")),
        ("/core/routineHits/0/hit/turnId", json!("turn_b")),
        (
            "/core/routineHits/0/hit/report",
            json!("All clear\nDetails"),
        ),
        (
            "/core/routineHits/0/conversation/webhookVerified",
            json!(true),
        ),
        (
            "/core/routineHits/0/conversation/items/1/conversationId",
            json!(bot),
        ),
        ("/core/decisionCards/0/conversationId", json!(bot)),
        ("/core/decisionCards/0/origin/title", json!("Main")),
        ("/core/decisionCards/0/turnId", json!("turn_other")),
    ] {
        let mut corrupt = bundle.clone();
        *corrupt.pointer_mut(pointer).unwrap() = invalid;
        assert_eq!(
            target.import(&corrupt, &bot).await,
            Err("invalid_bundle".to_owned()),
            "{pointer}"
        );
    }
    target.import(&bundle, &bot).await.unwrap();
    let onward = target.bundle(&bot).await;
    let history = &onward["core"]["routineHits"][0];
    assert_eq!(
        history["conversation"],
        bundle["core"]["routineHits"][0]["conversation"]
    );
    assert_eq!(history["hit"]["entityKey"], "deploy");
    assert_eq!(history["hit"]["report"], "All clear");
    assert_eq!(onward["core"]["decisionCards"][0]["status"], "answered");
    assert!(!onward["core"]["items"].to_string().contains("All clear"));
    let service = Service::default();
    let env = target.host.link(&service.start().await);
    let publisher = open_publisher_with_window(&target, &Revocations::default(), 2).await;
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    let read = service.upload(&format!("/v1/environments/{env}/bots/{bot}/read-snapshot"));
    let aad = bot_read_snapshot_aad(&env, &bot, read["snapshotSeq"].as_i64().unwrap());
    let snapshot = decrypt_e2e_json(
        publisher.key().key_base64_url.expose_secret(),
        &aad,
        read["ciphertext"].as_str().unwrap(),
    )
    .unwrap();
    let window = &snapshot["routineConversations"][0];
    assert_eq!(window["scope"], "routine");
    assert_eq!(window["hitId"], "hit_a");
    assert_eq!(window["webhookVerified"], false);
    assert_eq!(window["items"].as_array().unwrap().len(), 2);
    assert_eq!(window["items"][0]["parts"][0]["text"], "All clear\nDetails");
    assert_eq!(window["items"][1]["turnId"], "turn_b");
    assert!(!snapshot["items"].to_string().contains("All clear"));

    let db = Connection::open(target.dir.join("bots.sqlite")).unwrap();
    let conversation = thread.parse().unwrap();
    let turn = "turn_a".parse().unwrap();
    assert_eq!(
        crate::TurnStore::routine_report(&db, &bot, &conversation, &turn).unwrap(),
        "All clear\nDetails"
    );
    assert!(
        crate::TurnStore::routine_report(&db, &bot, &conversation, &"turn_b".parse().unwrap())
            .is_err()
    );
    assert!(
        crate::TurnStore::routine_report(&db, &"bot_other".parse().unwrap(), &conversation, &turn)
            .is_err()
    );
}

#[tokio::test]
async fn a_move_keeps_pending_webhooks_and_latest_call_authority_out_of_read_history() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    let delivery = |id: &str, status: &str, at: i64, verified: bool| {
        json!({
            "deliveryId":id,"routineId":"rtn_deploy","routeId":"route-1",
            "dedupKey":id,"status":status,"receivedAt":at,"createdAt":at,"coalescedCount":1,
            "payloadSummary":format!("private {id}"),"entityKey":id,"webhookVerified":verified
        })
    };
    bundle["core"]["routineDeliveries"] = json!([
        delivery("first", "processed", 1, true),
        delivery("queued", "queued", 2, true),
        delivery("latest", "processed", 3, false)
    ]);
    target.import(&bundle, &bot).await.unwrap();
    let onward = target.bundle(&bot).await;
    let deliveries = &onward["core"]["routineDeliveries"];
    assert_eq!(deliveries[0]["dedupKey"], "first");
    assert!(deliveries[0]["payloadSummary"].is_null());
    assert_eq!(deliveries[1]["payloadSummary"], "private queued");
    assert_eq!(deliveries[1]["webhookVerified"], true);
    assert_eq!(deliveries[2]["payloadSummary"], "private latest");
    assert_eq!(deliveries[2]["webhookVerified"], false);
    assert!(!onward["core"]["items"].to_string().contains("private"));
    bundle["core"]["routineDeliveries"][0]["routineId"] = json!("rtn_other");
    assert_eq!(
        target.import(&bundle, &bot).await,
        Err("invalid_bundle".to_owned())
    );
}

#[tokio::test]
async fn a_waiting_hit_moves_without_a_transcript() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let mut bundle = source.bundle(&bot).await;
    bundle["core"]["routineHits"] = json!([{
        "hit": {
            "id":"hit_waiting", "operationId":"op_waiting", "botId":bot,
            "conversationId":"reserved", "turnId":"turn_waiting", "routineId":"rtn_deploy",
            "name":"Deploy Hook", "instructions":"Check", "triggerKind":"webhook",
            "triggerSummary":"Deploy", "triggerInput":"Check deployment", "manual":false,
            "scheduledFor":1, "createdAt":2, "tainted":true, "webhookVerified":true,
            "entityKey":"deploy", "status":"capacity"
        }
    }]);
    target.import(&bundle, &bot).await.unwrap();
    let onward = target.bundle(&bot).await;
    let history = &onward["core"]["routineHits"][0];
    assert!(history["conversation"].is_null());
    assert_eq!(history["hit"]["webhookVerified"], true);
    assert_eq!(history["hit"]["status"], "capacity");
    assert_eq!(history["hit"]["scheduledFor"], 1);
    let core = bundle["core"].as_object_mut().unwrap();
    core.remove("routineHits");
    core.remove("routineDeliveries");
    assert_eq!(
        target.import(&bundle, &bot).await,
        Err("invalid_bundle".to_owned())
    );
}

impl Computer {
    /// The owner opens the Side conversation `id` with `text`, and the Bot answers `reply`.
    async fn open_side(&self, bot_id: &BotId, id: &str, turn_id: &str, text: &str, reply: &str) {
        let turns = &self.bots.core.turn_store;
        let turn_id: TurnId = turn_id.parse().unwrap();
        let admission = turns
            .insert_user_turn_and_message(InsertUserTurnInput {
                unanswerable: crate::turns::store::Unanswerable::Refuse,
                wanted_at: None,
                opens: Some(crate::turns::store::OpenedConversation::Side),
                conversation_id: id.parse().unwrap(),
                speaker: None,
                bot_id: bot_id.clone(),
                turn_id: turn_id.clone(),
                operation_id: format!("op_{turn_id}").parse().unwrap(),
                display_text: text.to_owned(),
                source: crate::MessageSource::TrustedDevice,
                quote: None,
                attachments: crate::attachments::MessageAttachments::default(),
                staged_in: None,
                prompt_text: text.to_owned(),
                tainted: false,
                taint_source: None,
                reply_to_card_id: None,
                reply_to_title: None,
                reply: crate::turns::TurnReply::Always,
                now_ms: 3_000,
            })
            .await
            .unwrap();
        assert!(matches!(
            admission,
            crate::turns::store::UserTurnAdmission::Accepted(_)
        ));
        turns
            .settle_turn_done(bot_id, &turn_id, reply, &[], 10, 3_010)
            .await
            .unwrap()
            .unwrap();
    }
}

#[tokio::test]
async fn the_attachments_of_a_side_conversation_move_with_it_and_go_with_it() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    for (id, turn) in [("side_week", "turn_week"), ("side_gone", "turn_gone")] {
        source.open_side(&bot, id, turn, "Look", "Seen.").await;
    }
    source
        .bots
        .core
        .store
        .sqlite()
        .write_async(|conn| {
            conn.execute_batch(
                "INSERT INTO bot_attachments (id, bot_id, conversation_id, item_id, position, name,
                    media_type, size, sha256, bytes, stored_size, created_at)
                 SELECT 'att_' || conversation_id, bot_id, conversation_id, id, 0,
                    conversation_id || '.log', 'application/octet-stream', 4,
                    printf('%064d', 1), 'kept', 4, 5
                 FROM bot_conversation_items WHERE kind = 'user_message';",
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let deleted = source
        .bots
        .turns
        .delete_conversation(&sigo_protocol::bots::v1::DeleteBotConversationRequest {
            bot_id: bot.to_string(),
            conversation_id: "side_gone".to_owned(),
        })
        .await
        .unwrap();
    assert!(deleted.deleted);

    let bundle = source.bundle(&bot).await;
    assert!(!bundle.to_string().contains("side_gone"));
    let moved = bundle["core"]["attachments"].as_array().unwrap();
    assert_eq!(moved.len(), 1);
    assert_eq!(moved[0]["conversationId"], "side_week");
    assert_eq!(moved[0]["record"]["name"], "side_week.log");
    let mut foreign = bundle.clone();
    foreign["core"]["attachments"][0]["conversationId"] = json!(bot);
    assert_eq!(
        target.import(&foreign, &bot).await,
        Err("invalid_bundle".to_owned())
    );
    target.import(&bundle, &bot).await.unwrap();
    let arrived = target.bundle(&bot).await;
    let not_moved = json!({"state": "removed", "reason": "not_moved"});
    assert_eq!(
        arrived["core"]["attachments"][0]["conversationId"],
        "side_week"
    );
    assert_eq!(
        arrived["core"]["attachments"][0]["record"]["bytes"],
        not_moved
    );

    let service = Service::default();
    let env = source.host.link(&service.start().await);
    let publisher = open_publisher_with_window(&source, &Revocations::default(), 5).await;
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    let read = service.upload(&format!("/v1/environments/{env}/bots/{bot}/read-snapshot"));
    let aad = bot_read_snapshot_aad(&env, &bot, read["snapshotSeq"].as_i64().unwrap());
    let key = publisher.key();
    let key = key.key_base64_url.expose_secret();
    let snapshot = decrypt_e2e_json(key, &aad, read["ciphertext"].as_str().unwrap()).unwrap();
    assert!(!snapshot.to_string().contains("side_gone"));
    let items = snapshot["sideConversations"][0]["items"]
        .as_array()
        .unwrap();
    let said = items.iter().find(|item| item["kind"] == "user_message");
    assert_eq!(
        said.unwrap()["attachments"][0]["name"],
        "side_week.log",
        "{items:?}"
    );
}

#[tokio::test]
async fn a_bot_moves_with_a_file_of_a_message_that_was_canceled() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    source
        .open_side(&bot, "side_week", "turn_week", "Look", "Seen.")
        .await;
    source
        .bots
        .core
        .store
        .sqlite()
        .write_async(|conn| {
            conn.execute_batch(
                "UPDATE bot_conversation_items SET kind = 'canceled_message',
                     payload_json = json_set(payload_json, '$.kind', 'canceled_message')
                 WHERE kind = 'user_message';
                 INSERT INTO bot_attachments (id, bot_id, conversation_id, item_id, position, name,
                    media_type, size, sha256, bytes, stored_size, created_at)
                 SELECT 'att_1', bot_id, conversation_id, id, 0, 'week.log', 'application/octet-stream',
                    4, printf('%064d', 1), 'kept', 4, 5
                 FROM bot_conversation_items WHERE kind = 'canceled_message';",
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let bundle = source.bundle(&bot).await;
    assert_eq!(bundle["core"]["attachments"].as_array().unwrap().len(), 1);
    target.import(&bundle, &bot).await.unwrap();
}

#[tokio::test]
async fn a_move_keeps_where_notes_came_from_what_can_be_undone_and_what_was_forgotten() {
    use crate::memory::{AtWork, Edit, MemoryError};
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let at = AtWork {
        conversation: sigo_types::id::ConversationId::owner(&bot),
        turn: "turn_memory".parse().unwrap(),
        approved: false,
    };
    let memory = &source.bots.core.memory;
    let text = "# Memory\n\n- Release on Fridays\n- Ken is away\n";
    memory.save(&bot, text, 1_000).await.unwrap();
    let forget = Edit::of(Some("Ken is away"), None).unwrap();
    let forgot = memory.edit(&bot, &forget, &at, 2_000).await.unwrap();

    let bundle = source.bundle(&bot).await;
    target.import(&bundle, &bot).await.unwrap();

    let moved = &target.bots.core.memory;
    let text = "# Memory\n\n- Release on Fridays\n";
    let state = moved.undo_state(&bot, text).await.unwrap();
    assert_eq!(state.undoable, [forgot[0].id.clone()]);
    let again = Edit::of(None, Some("Ken is away")).unwrap();
    let refused = moved.edit(&bot, &again, &at, 3_000).await;
    assert!(
        matches!(refused, Err(MemoryError::Forgotten)),
        "{refused:?}"
    );
    moved.undo(&bot, &forgot[0].id, 4_000).await.unwrap();
    let files = &target.bots.core.files;
    assert_eq!(
        files.read_document(&bot, "memory").await.unwrap().unwrap(),
        "# Memory\n\n- Release on Fridays\n- Ken is away\n"
    );
}

#[tokio::test]
async fn a_moved_bot_still_finds_what_its_tools_gave_back() {
    use crate::turns::store::{SearchWords, Speaker};
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let turn = "turn_1".parse().unwrap();
    source.talk(&bot, &turn, "Look", "Done", false).await;
    source
        .bots
        .core
        .store
        .sqlite()
        .write_async(|conn| {
            conn.execute_batch(
                "INSERT INTO bot_tool_summaries (bot_id, conversation_id, call_id, turn_id,
                    tool_name, summary, created_at)
                 SELECT bot_id, conversation_id, 'call_1', turn_id, 'linear_list_issues',
                    'PAY-7 waits for Ada', 9 FROM bot_conversation_items
                 WHERE turn_id = 'turn_1' LIMIT 1;",
            )?;
            Ok(())
        })
        .await
        .unwrap();

    let bundle = source.bundle(&bot).await;
    target.import(&bundle, &bot).await.unwrap();

    let words = SearchWords::parse("PAY-7").unwrap();
    let other = "turn_now".parse().unwrap();
    let store = &target.bots.core.turn_store;
    let found = store.search(&bot, &other, &words, 8).await.unwrap().found;
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].by, Speaker::Tool("linear_list_issues".to_owned()));
    assert_eq!(found[0].excerpt, "PAY-7 waits for Ada");
    assert!(found[0].untrusted, "its turn stayed behind");
    assert_eq!(
        target.bundle(&bot).await["core"]["toolSummaries"],
        bundle["core"]["toolSummaries"]
    );

    // A result of a conversation that is not in the bundle stops the move.
    let mut foreign = bundle;
    foreign["core"]["toolSummaries"][0]["conversationId"] = json!("conv_elsewhere");
    let refused = Computer::new(&"env-third".parse().unwrap()).await;
    assert!(refused.import(&foreign, &bot).await.is_err());
}

#[tokio::test]
async fn a_move_keeps_side_conversations_and_the_offline_snapshot_shows_them() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    source
        .open_side(
            &bot,
            "side_week",
            "turn_week",
            "Plan the week\nwith care",
            "Planned.",
        )
        .await;
    source
        .open_side(&bot, "side_old", "turn_old", "An older topic", "Done.")
        .await;
    source
        .bots
        .core
        .store
        .sqlite()
        .write_async(|conn| {
            conn.execute_batch(
                "UPDATE bot_conversations SET archived_at = 4000, title = 'Kept for later',
                    title_source = 'owner', read_seq = last_message_seq WHERE id = 'side_old';
                 INSERT INTO bot_compaction_mirror (bot_id, conversation_id, compaction_epoch,
                    summary, constraints_json, compacted_through_seq, tainted, updated_at)
                 SELECT bot_id, id, 1, 'They planned the week', '[]', 1, 0, 5 FROM bot_conversations
                 WHERE id = 'side_week';",
            )?;
            Ok(())
        })
        .await
        .unwrap();

    let bundle = source.bundle(&bot).await;
    assert_eq!(bundle["version"], 16);
    let sides = bundle["core"]["sideConversations"].as_array().unwrap();
    assert_eq!(sides.len(), 2);
    let week = sides.iter().find(|side| side["id"] == "side_week").unwrap();
    assert_eq!(week["title"], "Plan the week with care");
    assert_eq!(week["titleSource"], "first_words");
    assert_eq!(week["openedByOperation"], "op_turn_week");
    assert_eq!(week["archivedAt"], Value::Null);
    // The owner read their own message and not yet the answer.
    assert_eq!(week["readSeq"], 1);
    assert_eq!(week["context"]["summary"], "They planned the week");
    let kinds: Vec<_> = week["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["kind"].as_str().unwrap())
        .filter(|kind| kind.ends_with("_message"))
        .collect();
    assert_eq!(kinds, ["user_message", "assistant_message"]);
    assert!(!bundle["core"]["items"].to_string().contains("Planned."));
    let old = sides.iter().find(|side| side["id"] == "side_old").unwrap();
    assert_eq!(old["title"], "Kept for later");
    assert_eq!(old["titleSource"], "owner");
    assert_eq!(old["archivedAt"], 4000);

    let week_at = sides
        .iter()
        .position(|side| side["id"] == "side_week")
        .unwrap();
    for (field, invalid) in [
        ("id", json!(bot)),
        ("id", json!("side_old")),
        ("title", json!(" ")),
        ("titleSource", json!("model")),
        ("openedByOperation", json!("op_turn_old")),
        ("openedByOperation", json!("")),
    ] {
        let mut corrupt = bundle.clone();
        corrupt["core"]["sideConversations"][week_at][field] = invalid.clone();
        assert_eq!(
            target.import(&corrupt, &bot).await,
            Err("invalid_bundle".to_owned()),
            "{field} {invalid}"
        );
    }
    let mut foreign = bundle.clone();
    foreign["core"]["sideConversations"][week_at]["items"][0]["conversationId"] = json!(bot);
    assert_eq!(
        target.import(&foreign, &bot).await,
        Err("invalid_bundle".to_owned())
    );
    let mut without = bundle.clone();
    without["core"]
        .as_object_mut()
        .unwrap()
        .remove("sideConversations");
    assert_eq!(
        target.import(&without, &bot).await,
        Err("invalid_bundle".to_owned())
    );

    target.import(&bundle, &bot).await.unwrap();
    let onward = target.bundle(&bot).await;
    assert_eq!(
        onward["core"]["sideConversations"],
        bundle["core"]["sideConversations"]
    );
    let listed = target
        .bots
        .core
        .turn_store
        .owner_conversations(&bot)
        .await
        .unwrap();
    let shown: Vec<_> = listed
        .iter()
        .map(|side| {
            (
                side.id.as_str(),
                side.title.as_str(),
                side.unread,
                side.archived_at,
            )
        })
        .collect();
    assert_eq!(
        shown,
        [
            (bot.as_str(), "", listed[0].unread, None),
            ("side_week", "Plan the week with care", true, None),
            ("side_old", "Kept for later", false, Some(4000)),
        ]
    );
    // The first message of a moved conversation, delivered again, still finds it.
    assert_eq!(
        target
            .bots
            .core
            .turn_store
            .side_opened_by(&bot, &"op_turn_week".parse().unwrap())
            .await
            .unwrap()
            .unwrap()
            .as_str(),
        "side_week"
    );
    let prompt = {
        let (system, messages, _) = target
            .bots
            .turns
            .build_turn_prompt(
                &bot,
                &"side_week".parse().unwrap(),
                crate::ConversationKind::SIDE,
                &"turn_week".parse().unwrap(),
            )
            .await
            .unwrap();
        let texts: Vec<&str> = messages
            .iter()
            .map(|message| message.text.as_str())
            .collect();
        format!("{system}\n{}", texts.join("\n"))
    };
    assert!(prompt.contains("They planned the week"), "{prompt}");
    assert!(!prompt.contains("An older topic"), "{prompt}");

    let service = Service::default();
    let env = target.host.link(&service.start().await);
    let publisher = open_publisher_with_window(&target, &Revocations::default(), 2).await;
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    let read = service.upload(&format!("/v1/environments/{env}/bots/{bot}/read-snapshot"));
    let aad = bot_read_snapshot_aad(&env, &bot, read["snapshotSeq"].as_i64().unwrap());
    let snapshot = decrypt_e2e_json(
        publisher.key().key_base64_url.expose_secret(),
        &aad,
        read["ciphertext"].as_str().unwrap(),
    )
    .unwrap();
    let windows = snapshot["sideConversations"].as_array().unwrap();
    let ids: Vec<_> = windows
        .iter()
        .map(|side| side["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["side_week", "side_old"]);
    assert_eq!(windows[0]["scope"], "side");
    assert_eq!(windows[0]["title"], "Plan the week with care");
    assert_eq!(windows[0]["unread"], true);
    assert_eq!(windows[0]["compactedThroughSeq"], 1);
    assert!(windows[0]["items"].to_string().contains("Planned."));
    assert_eq!(windows[1]["archivedAt"], 4000);
    assert!(!snapshot["items"].to_string().contains("Planned."));
}

#[tokio::test]
async fn a_bundle_and_a_snapshot_carry_the_archive_and_never_a_deleted_conversation() {
    use sigo_protocol::bots::v1::{ArchiveBotConversationRequest, DeleteBotConversationRequest};

    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    for (id, turn, text) in [
        ("side_kept", "turn_kept", "Plan the week"),
        ("side_away", "turn_away", "An older topic"),
        ("side_gone", "turn_gone", "Drop this plan"),
    ] {
        source.open_side(&bot, id, turn, text, "Done.").await;
    }
    let archived = source
        .bots
        .turns
        .archive_conversation(&ArchiveBotConversationRequest {
            bot_id: bot.to_string(),
            conversation_id: "side_away".to_owned(),
        })
        .await
        .unwrap();
    let archived_at = archived.conversation.unwrap().archived_at.unwrap();
    let deleted = source
        .bots
        .turns
        .delete_conversation(&DeleteBotConversationRequest {
            bot_id: bot.to_string(),
            conversation_id: "side_gone".to_owned(),
        })
        .await
        .unwrap();
    assert!(deleted.deleted);

    // The bundle has the same shape as before: an archived conversation says when, and a deleted
    // one is in no part of it.
    let bundle = source.bundle(&bot).await;
    assert_eq!(bundle["version"], 16);
    let mut sides: Vec<(&str, &Value)> = bundle["core"]["sideConversations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|side| (side["id"].as_str().unwrap(), &side["archivedAt"]))
        .collect();
    sides.sort_by_key(|(id, _)| *id);
    assert_eq!(
        sides,
        [
            ("side_away", &json!(archived_at)),
            ("side_kept", &Value::Null)
        ]
    );
    let whole = bundle.to_string();
    assert!(!whole.contains("side_gone") && !whole.contains("Drop this plan"));

    target.import(&bundle, &bot).await.unwrap();
    let listed = target
        .bots
        .core
        .turn_store
        .owner_conversations(&bot)
        .await
        .unwrap();
    let shown: Vec<_> = listed
        .iter()
        .skip(1)
        .map(|side| (side.id.as_str(), side.archived_at))
        .collect();
    assert_eq!(
        shown,
        [("side_kept", None), ("side_away", Some(archived_at))]
    );

    let service = Service::default();
    let env = source.host.link(&service.start().await);
    let publisher = open_publisher_with_window(&source, &Revocations::default(), 2).await;
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    let read = service.upload(&format!("/v1/environments/{env}/bots/{bot}/read-snapshot"));
    let aad = bot_read_snapshot_aad(&env, &bot, read["snapshotSeq"].as_i64().unwrap());
    let snapshot = decrypt_e2e_json(
        publisher.key().key_base64_url.expose_secret(),
        &aad,
        read["ciphertext"].as_str().unwrap(),
    )
    .unwrap();
    let windows: Vec<_> = snapshot["sideConversations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|side| (side["id"].as_str().unwrap(), &side["archivedAt"]))
        .collect();
    assert_eq!(
        windows,
        [
            ("side_kept", &Value::Null),
            ("side_away", &json!(archived_at))
        ]
    );
    let whole = snapshot.to_string();
    assert!(!whole.contains("side_gone") && !whole.contains("Drop this plan"));
}

#[tokio::test]
async fn a_deleted_conversation_publishes_the_snapshots_again_by_its_own_event() {
    let computer = Computer::new(&"env-source".parse().unwrap()).await;
    let bot = computer.create_bot().await;
    let service = Service::default();
    let env = computer.host.link(&service.start().await);
    let publisher = open_publisher(&computer, &Revocations::default()).await;
    // Everything is published under this key, so the loop has nothing to do until it is told.
    assert_eq!(publisher.publish_all_now().await.bots_published, 1);
    service.uploads.lock_unpoisoned().clear();
    let (stop, stopped) = tokio::sync::watch::channel(false);
    publisher.spawn_background_loop(stopped);

    let core = &computer.bots.core;
    let event = json!({ "kind": "conversation_deleted", "conversationId": "side_gone" });
    core.emit_event(
        "conversation_deleted",
        core.next_revision(),
        Some(&bot),
        &event,
    );
    let read = format!("/v1/environments/{env}/bots/{bot}/read-snapshot");
    let uploaded = async {
        while !service.uploads.lock_unpoisoned().contains_key(&read) {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(10), uploaded)
        .await
        .expect("the deletion published no snapshot");
    stop.send_replace(true);
}

#[tokio::test]
async fn a_move_keeps_what_was_said_about_a_task_and_where_it_was_asked_for() {
    let source = Computer::new(&"env-source".parse().unwrap()).await;
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    let bot = source.create_bot().await;
    let said = {
        let bot = bot.clone();
        move |conn: &mut Connection| {
            let task = sigo_types::id::TaskId::from_static("task_1");
            let id = crate::turns::store::open_task_tx(conn, &bot, &task, 5)?;
            crate::turns::store::asked_in_tx(conn, &bot, &task, &main_of(conn, &bot)?)?;
            conn.execute(
                "INSERT INTO bot_conversation_items
                    (bot_id, conversation_id, seq, id, kind, payload_json, created_at)
                 VALUES (?1, ?2, 1, 'item_task', 'user_message',
                    '{\"kind\":\"user_message\",\"turnId\":\"t\",\"text\":\"How far is it?\",\"source\":{\"kind\":\"trusted_device\"}}', 6)",
                [bot.as_str(), id.as_str()],
            )?;
            Ok(id)
        }
    };
    let id = source
        .bots
        .core
        .store
        .sqlite()
        .write_async(said)
        .await
        .unwrap();
    let bundle = source.bundle(&bot).await;
    let moved = &bundle["core"]["taskConversations"][0];
    assert_eq!(moved["taskId"], "task_1");
    assert_eq!(
        moved["askedIn"],
        bundle["core"]["bot"]["ownerConversationId"]
    );

    import_migration(&target.bots, target.import_request(&bundle, &bot))
        .await
        .unwrap();
    let there = target
        .bots
        .core
        .store
        .sqlite()
        .read_async(move |conn| {
            let main = main_of(conn, &bot)?;
            let known = crate::turns::store::task_conversation(
                conn,
                &bot,
                &sigo_types::id::TaskId::from_static("task_1"),
            )?;
            let items = crate::store::query_items_by_conversation(conn, &id)?;
            Ok((
                known.map(|it| (it.id == id, it.asked_in == Some(main))),
                items,
            ))
        })
        .await
        .unwrap();
    assert_eq!(there.0, Some((true, true)));
    assert_eq!(there.1[0].text, "How far is it?");
}

fn main_of(conn: &Connection, bot: &BotId) -> Result<sigo_types::id::ConversationId, StoreError> {
    Ok(crate::store::main_conversation(conn, bot)?)
}
