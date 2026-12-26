//! Snapshot key rotation and migration bundles, observed at the Service and at the destination.
use sigo_types::id::{BotId, DecisionCardId, EnvironmentId, RoutineId, RoutineProposalId, TurnId};

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    BotAvatar, CompactBotContextRequest, CreateBotRequest, ImportMigrationRequest,
    StartCleanBotContextRequest,
};
use sigo_protocol::routines::v1::{
    RoutineSummary, RoutineTrigger, WebhookTrigger, routine_trigger::Trigger,
};
use sigo_routines::{
    AutomationError, BotRoutinesMigrationBundle, PreparedWebhookKeys, RepointedWebhookRoute,
    WebhookEndpointRecord,
};
use sigo_service_client::runtime_relay::{
    RelayIdentity, RelayOperation, RuntimeRelay, sign_relay_request,
};
use sigo_service_client::signing::EnvironmentSigner;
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
    fn list_routines_for_bot<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<Vec<RoutineSummary>, DomainError>> {
        Box::pin(async move {
            Ok(vec![RoutineSummary {
                id: "rtn_deploy".to_owned(),
                bot_id: bot_id.to_string(),
                name: "Deploy Hook".to_owned(),
                instructions: "Check the deploy.".to_owned(),
                trigger: Some(RoutineTrigger {
                    trigger: Some(Trigger::Webhook(WebhookTrigger {
                        route_id: "route-1".to_owned(),
                        masked_url: "https://hooks.example.test/wh/masked".to_owned(),
                        hmac_header: String::new(),
                        hmac_algorithm: "sha256".to_owned(),
                        has_hmac_secret: true,
                        relay_registered: true,
                    })),
                }),
                model_slot: "routineCheap".to_owned(),
                enabled: true,
                ..Default::default()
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

    fn import_migration_routines_tx(
        &self,
        _tx: &Connection,
        _env_id: &EnvironmentId,
        _bot_id: &BotId,
        _bundle: &BotRoutinesMigrationBundle,
        _prepared_keys: &HashMap<RoutineId, PreparedWebhookKeys>,
        _timestamp: i64,
    ) -> Result<Vec<RepointedWebhookRoute>, StoreError> {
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
        let store = BotsStore::open_in_state_dir(&dir).unwrap();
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
                    "INSERT INTO bot_compaction_mirror (bot_id, compaction_epoch, summary,
                        constraints_json, compacted_through_seq, tainted, updated_at)
                     VALUES (?1, 1, 'Read a web page', '[]', 1, 1, 1)",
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
        turns
            .insert_user_turn_and_message(InsertUserTurnInput {
                bot_id: bot_id.clone(),
                turn_id: turn_id.to_owned(),
                operation_id: format!("op_{turn_id}").parse().unwrap(),
                display_text: text.to_owned(),
                prompt_text: text.to_owned(),
                steered_turn_id: None,
                tainted,
                taint_source: None,
                reply_to_card_id: None,
                reply_to_title: None,
                now_ms: 2_000,
            })
            .await
            .unwrap()
            .unwrap();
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
            .build_turn_prompt(bot_id, &"turn_next".parse().unwrap())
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
        let key = generate_snapshot_key().unwrap();
        let aad = bot_migration_bundle_aad(
            &"mig".parse().unwrap(),
            &"env-source".parse().unwrap(),
            &self.bots.environment_id,
            bot_id,
        );
        let secret = key.key_base64_url.expose_secret();
        let ciphertext = encrypt_e2e_json(secret, &aad, bundle).unwrap();
        import_bot_migration(
            &self.bots,
            ImportMigrationRequest {
                migration_id: "mig".to_owned(),
                bot_id: bot_id.to_string(),
                source_environment_id: "env-source".to_owned(),
                target_runtime: "local".to_owned(),
                content_hash: sha256_hex_str(&ciphertext),
                ciphertext,
                key_base64_url: secret.to_owned(),
            },
        )
        .await
        .map(|_| ())
        .map_err(|trailer| trailer.domain_code)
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
    BotSnapshotPublisher::open(
        computer.dir.clone(),
        Arc::clone(&computer.bots),
        SnapshotPublisherConfig {
            hot_window_size: 1,
            archive_page_size: 1,
            debounce_ms: 10,
        },
        Arc::new(revocations.clone()),
        computer.host.clone(),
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
    assert_eq!(route["trigger"]["hasHmacSecret"], json!(true));

    // The destination says what the user has to do before deliveries are accepted again.
    let target = Computer::new(&"env-target".parse().unwrap()).await;
    target.import(&bundle, &bot).await.unwrap();
    let items = target.bundle(&bot).await["core"]["items"].to_string();
    assert!(
        items.contains("Enter the webhook secret of Deploy Hook again"),
        "{items}"
    );

    // An earlier version sends the secret, so nothing has to be entered.
    let mut earlier = bundle;
    earlier["version"] = json!(1);
    earlier["routines"]["routines"][0]["webhookRoute"]["hmacSecret"] = json!(HMAC_SECRET);
    target.import(&earlier, &bot).await.unwrap();
    let items = target.bundle(&bot).await["core"]["items"].to_string();
    assert!(!items.contains("Enter the webhook secret"), "{items}");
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

    // Without the position nobody knows what the Bot forgot, so the context counts as tainted.
    let mut unknown = source.bundle(&bot).await;
    unknown["core"].as_object_mut().unwrap().remove("context");
    target.import(&unknown, &bot).await.unwrap();
    assert_eq!(
        target.bundle(&bot).await["core"]["context"]["tainted"],
        json!(true)
    );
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
    source
        .bots
        .turns
        .compact_context(CompactBotContextRequest {
            bot_id: bot.to_string(),
            instructions: String::new(),
        })
        .await
        .unwrap();
    target
        .import(&source.bundle(&bot).await, &bot)
        .await
        .unwrap();
    let prompt = target.next_prompt(&bot, "And now?").await;
    assert!(prompt.contains("<compaction>"), "{prompt}");
    assert!(prompt.contains("use pnpm"), "{prompt}");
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

    // An earlier version does not say, so the context counts as tainted.
    let mut earlier = bundle;
    earlier["version"] = json!(1);
    earlier["core"].as_object_mut().unwrap().remove("context");
    target.import(&earlier, &clean).await.unwrap();
    assert_eq!(
        target.bundle(&clean).await["core"]["context"]["tainted"],
        json!(true)
    );

    let mut later = source.bundle(&clean).await;
    later["version"] = json!(3);
    assert_eq!(
        target.import(&later, &clean).await,
        Err("invalid_bundle".to_owned())
    );
}
