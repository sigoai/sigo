//! Snapshot key rotation and migration bundles, observed at the Service and at the destination.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sigo_host_core::EnvironmentStore;
use sigo_protocol::bots::v1::{
    BotAvatar, CompactBotContextRequest, CreateBotRequest, ExportMigrationRequest,
    ImportMigrationRequest, ListLocalTasksRequest, LocalTask, LocalTaskState,
    StartCleanBotContextRequest, TaskAttemptState,
};
use sigo_protocol::routines::v1::{
    RoutineSummary, RoutineTrigger, WebhookTrigger, routine_trigger::Trigger,
};
use sigo_routines::{
    AutomationError, BotRoutinesMigrationBundle, PreparedWebhookKeys, RepointedWebhookRoute,
    WebhookEndpointRecord,
};
use sigo_service_client::signing::EnvironmentSigner;
use sigo_store::StoreError;
use sigo_types::error::DomainError;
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
use super::migration::{build_migration_bundle, export_bot_migration, import_bot_migration};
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
    fn list_routines_for_bot(&self, bot_id: &str) -> Result<Vec<RoutineSummary>, DomainError> {
        Ok(vec![RoutineSummary {
            id: "rtn_deploy".to_owned(),
            bot_id: bot_id.to_owned(),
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
    }

    fn is_bot_routine_muted(&self, _bot_id: &str) -> Result<bool, DomainError> {
        Ok(false)
    }

    fn webhook_endpoint_for_routine(
        &self,
        routine_id: &str,
    ) -> Result<Option<WebhookEndpointRecord>, DomainError> {
        Ok(Some(WebhookEndpointRecord {
            route_id: "route-1".to_owned(),
            routine_id: routine_id.to_owned(),
            bot_id: "bot".to_owned(),
            environment_id: "env".to_owned(),
            token_hash: "hash".to_owned(),
            url_origin: "https://hooks.example.test".to_owned(),
            ingress_public_key: "public".to_owned(),
            ingress_private_key_pkcs8_b64: "private".to_owned().into(),
            hmac_secret: Some(HMAC_SECRET.to_owned().into()),
            hmac_header: None,
            hmac_algorithm: "sha256".to_owned(),
            relay_registered: true,
        }))
    }

    fn apply_proposal_by_card_id<'a>(
        &'a self,
        _card_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), AutomationError>> + Send + 'a>> {
        unreachable!("no proposal is made")
    }

    fn reject_proposal_by_card_id(&self, _card_id: &str) {}

    fn propose_create_from_tool(
        &self,
        _bot_id: &str,
        _args: &Value,
        _open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError> {
        unreachable!("no proposal is made")
    }

    fn propose_update_from_tool(
        &self,
        _args: &Value,
        _open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError> {
        unreachable!("no proposal is made")
    }

    fn propose_delete_from_tool(
        &self,
        _args: &Value,
        _open_card: &ProposalCardOpener<'_>,
    ) -> Result<(String, Option<String>), AutomationError> {
        unreachable!("no proposal is made")
    }

    fn import_migration_routines_tx(
        &self,
        _tx: &Connection,
        _env_id: &str,
        _bot_id: &str,
        _bundle: &BotRoutinesMigrationBundle,
        _prepared_keys: &HashMap<String, PreparedWebhookKeys>,
        _timestamp: i64,
    ) -> Result<Vec<RepointedWebhookRoute>, StoreError> {
        Ok(Vec::new())
    }

    fn refresh_next_wake(&self) {}
}

struct Computer {
    dir: PathBuf,
    bots: Arc<BotsServiceState>,
}

impl Computer {
    fn new(environment_id: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-snapshots-{}", uuid::Uuid::new_v4()));
        let store = BotsStore::open_in_state_dir(&dir).unwrap();
        let config = Config::new(
            &dir,
            environment_id,
            Some("Studio Mac".to_owned()),
            store,
            Arc::new(NoActivity),
            CancellationToken::new(),
            CancellationToken::new(),
            TaskTracker::new(),
        )
        .with_routines(Arc::new(SignedWebhookRoutine));
        let bots = Arc::new(BotsServiceState::open(config).unwrap());
        Self { dir, bots }
    }

    fn create_bot(&self) -> String {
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
            .unwrap()
            .bot
            .unwrap()
            .id
    }

    fn taint_context(&self, bot_id: &str) {
        let bot_id = bot_id.to_owned();
        self.bots
            .core
            .store
            .sqlite()
            .write(move |conn| {
                conn.execute(
                    "INSERT INTO bot_compaction_mirror (bot_id, compaction_epoch, summary,
                        constraints_json, compacted_through_seq, tainted, updated_at)
                     VALUES (?1, 1, 'Read a web page', '[]', 1, 1, 1)",
                    params![bot_id],
                )?;
                Ok(())
            })
            .unwrap();
    }

    /// The user writes `text` and the Bot answers `reply`. `tainted` as if it read text from outside.
    fn talk(&self, bot_id: &str, turn_id: &str, text: &str, reply: &str, tainted: bool) {
        let turns = &self.bots.core.turn_store;
        turns
            .insert_user_turn_and_message(InsertUserTurnInput {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
                operation_id: format!("op_{turn_id}"),
                display_text: text.to_owned(),
                prompt_text: text.to_owned(),
                steered_turn_id: None,
                tainted,
                taint_source: None,
                reply_to_card_id: None,
                reply_to_title: None,
                now_ms: 2_000,
            })
            .unwrap()
            .unwrap();
        turns
            .settle_turn_done(bot_id, turn_id, reply, &[], 10, 2_010)
            .unwrap()
            .unwrap();
    }

    /// Everything the model gets with the next message `text`.
    fn next_prompt(&self, bot_id: &str, text: &str) -> String {
        self.talk(bot_id, "turn_next", text, "Ok.", false);
        let (system, messages, _) = self
            .bots
            .turns
            .build_turn_prompt(bot_id, "turn_next")
            .unwrap();
        let texts: Vec<&str> = messages
            .iter()
            .map(|message| message.text.as_str())
            .collect();
        format!("{system}\n{}", texts.join("\n"))
    }

    fn bundle(&self, bot_id: &str) -> Value {
        let bundle = build_migration_bundle(&self.bots, bot_id, 1)
            .unwrap()
            .unwrap();
        serde_json::to_value(bundle).unwrap()
    }

    /// Imports `bundle` as it arrives from `source`.
    async fn import(&self, bundle: &Value, bot_id: &str) -> Result<(), String> {
        let key = generate_snapshot_key().unwrap();
        let aad = bot_migration_bundle_aad("mig", "env-source", &self.bots.environment_id, bot_id);
        let secret = key.key_base64_url.expose_secret();
        let ciphertext = encrypt_e2e_json(secret, &aad, bundle).unwrap();
        import_bot_migration(
            &self.bots,
            ImportMigrationRequest {
                migration_id: "mig".to_owned(),
                bot_id: bot_id.to_owned(),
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
    fn revocation_epoch(&self) -> Result<i64, DomainError> {
        Ok(self.0.load(Ordering::SeqCst))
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

/// Gives a bundle the shape from before Local Tasks, without any work in it.
fn make_earlier(bundle: &mut Value, version: u32) {
    bundle["version"] = json!(version);
    let core = bundle["core"].as_object_mut().unwrap();
    core.remove("work");
    core.insert("nextTaskNumber".to_owned(), json!(3));
    for list in ["tasks", "delegatedAnswers", "proofs"] {
        core.insert(list.to_owned(), json!([]));
    }
}

fn link(state_dir: &Path, origin: &str) -> String {
    let store = EnvironmentStore::new(state_dir);
    let environment_id = store.load_or_create_environment_id().unwrap();
    store
        .save_relay_identity(&EnvironmentSigner::generate().unwrap())
        .unwrap();
    store.save_account_link(origin, "account", None).unwrap();
    environment_id
}

fn open_publisher(computer: &Computer, revocations: &Revocations) -> BotSnapshotPublisher {
    BotSnapshotPublisher::open(
        computer.dir.clone(),
        Arc::clone(&computer.bots),
        SnapshotPublisherConfig {
            hot_window_size: 1,
            archive_page_size: 1,
            debounce_ms: 10,
        },
        Arc::new(revocations.clone()),
    )
    .unwrap()
}

#[tokio::test]
async fn a_revocation_uploads_every_snapshot_again_under_a_new_key() {
    let computer = Computer::new("env-source");
    let service = Service::default();
    let env = link(&computer.dir, &service.start().await);
    let bot = computer.create_bot();
    let revocations = Revocations::default();
    let publisher = open_publisher(&computer, &revocations);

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
    assert_eq!(presence["keyId"], key.key_id);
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
            sealed.push((bot_archive_page_aad(&env, &bot, page), upload));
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
    let computer = Computer::new("env-source");
    let revocations = Revocations::default();
    let first = open_publisher(&computer, &revocations).key();
    assert_eq!(
        open_publisher(&computer, &revocations).key().key_id,
        first.key_id
    );
    revocations.0.fetch_add(1, Ordering::SeqCst);
    assert_ne!(
        open_publisher(&computer, &revocations).key().key_id,
        first.key_id
    );
}

#[tokio::test]
async fn a_new_key_counts_as_published_only_after_every_upload() {
    let published = |dir: &Path| {
        let raw = std::fs::read_to_string(dir.join("snapshot-key.json")).unwrap();
        serde_json::from_str::<Value>(&raw).unwrap()["published"].clone()
    };
    let computer = Computer::new("env-source");
    let service = Service::default();
    link(&computer.dir, &service.start().await);
    computer.create_bot();
    let publisher = open_publisher(&computer, &Revocations::default());

    *service.reject.lock_unpoisoned() = Some("migration-snapshot");
    publisher.publish_all_now().await;
    assert_eq!(published(&computer.dir), json!(false));

    *service.reject.lock_unpoisoned() = None;
    publisher.publish_all_now().await;
    assert_eq!(published(&computer.dir), json!(true));
}

#[tokio::test]
async fn a_migration_bundle_leaves_the_webhook_secret_behind() {
    let source = Computer::new("env-source");
    let bot = source.create_bot();
    let bundle = source.bundle(&bot);
    assert!(!bundle.to_string().contains(HMAC_SECRET));
    let route = &bundle["routines"]["routines"][0];
    assert_eq!(route["webhookRoute"]["routeId"], "route-1");
    assert_eq!(route["trigger"]["hasHmacSecret"], json!(true));

    // The destination says what the user has to do before deliveries are accepted again.
    let target = Computer::new("env-target");
    target.import(&bundle, &bot).await.unwrap();
    let items = target.bundle(&bot)["core"]["items"].to_string();
    assert!(
        items.contains("Enter the webhook secret of Deploy Hook again"),
        "{items}"
    );

    // An earlier version sends the secret, so nothing has to be entered.
    let mut earlier = bundle;
    make_earlier(&mut earlier, 1);
    earlier["routines"]["routines"][0]["webhookRoute"]["hmacSecret"] = json!(HMAC_SECRET);
    target.import(&earlier, &bot).await.unwrap();
    let items = target.bundle(&bot)["core"]["items"].to_string();
    assert!(!items.contains("Enter the webhook secret"), "{items}");
}

#[tokio::test]
async fn a_moved_bot_does_not_remember_what_it_forgot() {
    let source = Computer::new("env-source");
    let target = Computer::new("env-target");
    let bot = source.create_bot();
    source.talk(
        &bot,
        "turn_1",
        "Read the page",
        "OUTSIDE TEXT says hi",
        true,
    );
    source
        .bots
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            bot_id: bot.clone(),
        })
        .await
        .unwrap();
    source.talk(&bot, "turn_2", "Use pnpm", "Noted.", false);

    target.import(&source.bundle(&bot), &bot).await.unwrap();

    let prompt = target.next_prompt(&bot, "And now?");
    assert!(!prompt.contains("OUTSIDE TEXT"), "{prompt}");
    assert!(prompt.contains("Use pnpm"), "{prompt}");
    assert!(prompt.contains("And now?"), "{prompt}");
    assert_eq!(
        target.bundle(&bot)["core"]["context"]["tainted"],
        json!(false)
    );
    // The person still reads all of it.
    let items = target.bundle(&bot)["core"]["items"].to_string();
    assert!(items.contains("OUTSIDE TEXT"), "{items}");

    // Without the position nobody knows what the Bot forgot, so the context counts as tainted.
    let mut unknown = source.bundle(&bot);
    unknown["core"].as_object_mut().unwrap().remove("context");
    target.import(&unknown, &bot).await.unwrap();
    assert_eq!(
        target.bundle(&bot)["core"]["context"]["tainted"],
        json!(true)
    );
}

#[tokio::test]
async fn a_moved_bot_keeps_the_summary_of_its_compacted_conversation() {
    let source = Computer::new("env-source");
    let target = Computer::new("env-target");
    let bot = source.create_bot();
    source.talk(&bot, "turn_1", "Rule: use pnpm", "Long answer", false);
    source
        .bots
        .turns
        .compact_context(CompactBotContextRequest {
            bot_id: bot.clone(),
            instructions: String::new(),
        })
        .await
        .unwrap();
    target.import(&source.bundle(&bot), &bot).await.unwrap();
    let prompt = target.next_prompt(&bot, "And now?");
    assert!(prompt.contains("<compaction>"), "{prompt}");
    assert!(prompt.contains("use pnpm"), "{prompt}");
}

#[tokio::test]
async fn a_moved_bot_keeps_its_context_taint() {
    let source = Computer::new("env-source");
    let target = Computer::new("env-target");
    let clean = source.create_bot();
    let tainted = source.create_bot();
    source.taint_context(&tainted);
    let bundle = source.bundle(&clean);
    target.import(&bundle, &clean).await.unwrap();
    target
        .import(&source.bundle(&tainted), &tainted)
        .await
        .unwrap();
    assert_eq!(
        target.bundle(&clean)["core"]["context"]["tainted"],
        json!(false)
    );
    assert_eq!(
        target.bundle(&tainted)["core"]["context"]["tainted"],
        json!(true)
    );

    // An earlier version does not say, so the context counts as tainted.
    let mut earlier = bundle;
    make_earlier(&mut earlier, 1);
    earlier["core"].as_object_mut().unwrap().remove("context");
    target.import(&earlier, &clean).await.unwrap();
    assert_eq!(
        target.bundle(&clean)["core"]["context"]["tainted"],
        json!(true)
    );

    let mut later = source.bundle(&clean);
    later["version"] = json!(4);
    assert_eq!(
        target.import(&later, &clean).await,
        Err("invalid_bundle".to_owned())
    );
}

impl Computer {
    fn tasks(&self, bot_id: &str) -> Vec<LocalTask> {
        let request = ListLocalTasksRequest {
            bot_id: bot_id.to_owned(),
        };
        self.bots
            .local_tasks()
            .unwrap()
            .list(request)
            .unwrap()
            .tasks
    }
}

#[tokio::test]
async fn a_snapshot_from_before_local_tasks_arrives_as_local_tasks() {
    let source = Computer::new("env-source");
    let target = Computer::new("env-target");
    let bot = source.create_bot();
    let mut bundle = source.bundle(&bot);
    make_earlier(&mut bundle, 2);
    bundle["core"]["soul"] = json!(
        "# Iris\n\n\n## Default Guardrails\n\n\
         - Merging to main requires explicit human approval.\n\
         - Pause on login, 2FA, or credential prompts.\n\
         - Limit each single coding session to at most 2 hours.\n"
    );
    bundle["core"]["bot"]["autonomyLevel"] = json!("all_except_guardrails");
    bundle["core"]["bot"]["guardrails"] = json!([
        { "id": "max_run_duration", "label": "Time", "description": "", "enabled": true,
          "nonDelegable": true, "maxDurationMs": 7_200_000 },
        { "id": "mine", "label": "Mine", "description": "", "enabled": false,
          "nonDelegable": true, "pattern": "deploy" },
    ]);
    bundle["core"]["tasks"] = json!([
        { "id": "task_done", "botId": bot, "number": 1, "title": "Fix the login page",
          "source": "conversation", "status": "done", "attemptCount": 1, "retryCount": 0,
          "maxRetries": 2, "read": true, "createdAt": 100, "updatedAt": 400, "completedAt": 390,
          "acceptanceCriteria": [{ "id": "c1", "text": "It works", "status": "verified" }] },
        { "id": "task_running", "botId": bot, "number": 2, "title": "Rename the module",
          "source": "conversation", "status": "in_progress", "attemptCount": 1, "retryCount": 0,
          "maxRetries": 2, "read": false, "createdAt": 100, "updatedAt": 200,
          "acceptanceCriteria": [] },
    ]);
    bundle["core"]["delegatedAnswers"] = json!([
        { "id": "del_1", "botId": bot, "taskId": "task_done", "taskNumber": 1, "runId": "run_1",
          "question": "Run the tests?", "answer": "yes", "policyReason": "Routine",
          "corrected": false, "createdAt": 150 },
    ]);
    bundle["core"]["proofs"] = json!([
        { "id": "proof_1", "botId": bot, "taskId": "task_done", "taskNumber": 1, "runId": "run_1",
          "title": "Fix the login page", "elapsedMs": 1, "additions": 1, "deletions": 1,
          "summary": ["Fixed it"], "criteria": [], "checks": [], "media": [],
          "preview": { "state": "unavailable" }, "totalFiles": 1, "createdAt": 200,
          "updatedAt": 200, "files": [
              { "path": "a.ts", "status": "modified", "add": 1, "del": 1, "diff": "-a\n+b\n" }] },
    ]);

    target.import(&bundle, &bot).await.unwrap();
    let tasks = target.tasks(&bot);
    let task = |id: &str| tasks.iter().find(|task| task.id == id).unwrap();
    let done = task("task_done");
    assert_eq!(done.state(), LocalTaskState::Done);
    assert_eq!(done.checklist, ["It works"]);
    assert_eq!(done.revisions[0].summary, "Fixed it");
    assert_eq!(done.attempts[0].id, "run_1");
    assert_eq!(done.agent_requests[0].answer, "yes");
    let running = task("task_running");
    assert_eq!(running.state(), LocalTaskState::NeedsYou);
    assert_eq!(running.attempts[0].state(), TaskAttemptState::Lost);

    let moved = target.bots.core.bot_store.get_bot(&bot).unwrap().unwrap();
    assert_eq!(moved.autonomy_level, "answer_for_me");
    assert_eq!((moved.needs_you_count, moved.in_progress_count), (1, 0));
    let rules: Vec<_> = moved.guardrails.iter().map(|rule| &*rule.id).collect();
    assert_eq!(rules, ["mine"]);
    let soul = target.bots.core.files.read_document(&bot, "soul").unwrap();
    assert!(!soul.unwrap().contains("2 hours"));

    // It moves on in the new form, and again onto a computer that still has it.
    let onward = target.bundle(&bot);
    assert_eq!(onward["version"], json!(3));
    assert_eq!(onward["core"].get("tasks"), None);
    source.import(&onward, &bot).await.unwrap();
    source.import(&onward, &bot).await.unwrap();
    assert_eq!(source.tasks(&bot), target.tasks(&bot));
    let patch: String = source
        .bots
        .core
        .store
        .sqlite()
        .read(|conn| {
            Ok(
                conn.query_row("SELECT patch FROM bot_delivery_patches", [], |row| {
                    row.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(patch, "-a\n+b\n");
}

#[tokio::test]
async fn a_moved_bot_brings_its_local_tasks_and_leaves_its_agents_behind() {
    let source = Computer::new("env-source");
    let target = Computer::new("env-target");
    let bot = source.create_bot();
    let id = bot.clone();
    source
        .bots
        .core
        .store
        .sqlite()
        .write(move |conn| {
            conn.execute_batch(&format!(
                r#"INSERT INTO task_tasks (id, requirements_version, outcome, created_at, updated_at)
                    VALUES ('t1', 1, 'open', 1, 1);
                INSERT INTO task_requirements VALUES ('t1', 1, 'Fix the login page', '', 1);
                INSERT INTO bot_task_work VALUES ('t1', '{id}', 1, 1);
                INSERT INTO bot_attempts (id, task_id, position, terminal, origin,
                    requirements_version, directory, status, created_at, started_at, placed)
                VALUES ('a1', 't1', 0, '{{"bot":"a1"}}', '"dispatched"', 1, '{{"named":"/work"}}',
                    'running', 1, 1, 1);
                INSERT INTO bot_task_terminals VALUES ('t1', '{{"bot":"a1"}}', 'held');
                INSERT INTO bot_attempt_launches (attempt_id, core_id, directory)
                    VALUES ('a1', 'core', '/work');
                INSERT INTO bot_attempt_requests VALUES ('t1', 'r1', 0, 'a1', 'owner_question',
                    'open', 1);"#
            ))?;
            Ok(())
        })
        .unwrap();
    let export = |mode: &str| ExportMigrationRequest {
        bot_id: bot.clone(),
        target_environment_id: "env-target".to_owned(),
        target_runtime: "local".to_owned(),
        active_task_mode: mode.to_owned(),
        ..ExportMigrationRequest::default()
    };
    let asked = export_bot_migration(&source.bots, export("wait"))
        .await
        .unwrap();
    assert_eq!(asked.status, "active_tasks_running");
    assert_eq!(asked.active_tasks[0].title, "Fix the login page");

    // The background snapshot does not wait, so the work can still be under way in it.
    target.import(&source.bundle(&bot), &bot).await.unwrap();
    let task = target.tasks(&bot).remove(0);
    assert_eq!(task.title, "Fix the login page");
    assert_eq!(task.attempts[0].state(), TaskAttemptState::Lost);
    assert_eq!(task.state(), LocalTaskState::NeedsYou);
    assert_eq!(task.open_decisions.len(), 1);

    let interrupted = export_bot_migration(&source.bots, export("interrupt"))
        .await
        .unwrap();
    assert_eq!(interrupted.status, "ready");
    assert_eq!(interrupted.interrupted_task_ids, ["t1"]);
    let left = source.tasks(&bot).remove(0);
    assert_eq!(left.attempts[0].state(), TaskAttemptState::Canceled);
    assert_eq!(left.state(), LocalTaskState::NobodyWorking);

    // A damaged row stops the whole move.
    let mut damaged = source.bundle(&bot);
    damaged["core"]["work"]["bot_attempts"][0]["origin"] = json!("nonsense");
    damaged["core"]["bot"]["name"] = json!("Damaged");
    assert!(target.import(&damaged, &bot).await.is_err());
    let kept = target.bots.core.bot_store.get_bot(&bot).unwrap().unwrap();
    assert_eq!(kept.name, "Iris");
}
