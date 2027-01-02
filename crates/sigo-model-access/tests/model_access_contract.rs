//! Black-box contract tests for the `sigo-model-access` Layer 3 crate public facade.

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use sigo_model_access::{
    ActivityLease, ActivityPort, BotExistsPort, Config, ModelAccessError, ModelAccessRpc,
    ModelAccessServiceState, ResolvedModelTarget, SaveCredentialInput, WorkbenchCall,
};
use sigo_protocol::model_access::v1::{
    ConnectCustomEndpointRequest, DiscoverCustomModelsRequest, GetOverviewRequest, GetQuotaRequest,
    ModelAccessService, ModelSlotTarget, ReportQuotaRequest, UpdateSlotsRequest,
};
use sigo_rpc::{RpcAuthorizer, RpcCapability, RpcContext, StatusCode, Trailer};
use sigo_store::{SqliteStore, StoreConfig, ensure_private_dir};
use sigo_types::error::{ErrorKind, IntoDomainError, codes};
use sigo_types::id::{BotId, EnvironmentId};
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio_util::task::TaskTracker;
use uuid::Uuid;

struct TestCaller;

impl RpcCapability for TestCaller {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl WorkbenchCall for TestCaller {}

struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = ();
    type PublicCtx = TestCaller;
    type LocalOwnerCtx = TestCaller;
    type RelayDeviceCtx = TestCaller;
    type TrustedRelayCtx = TestCaller;
    type WorkbenchCtx = TestCaller;
    type RuntimeInternalCtx = TestCaller;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }

    fn authorize_public(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_local_owner(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_relay_device(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_trusted_relay(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_workbench(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_runtime_internal(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

struct FakeBots {
    present: Mutex<HashSet<BotId>>,
}

impl FakeBots {
    fn new() -> Self {
        let mut present = HashSet::new();
        present.insert(BotId::try_from("bot_alpha".to_owned()).unwrap());
        Self {
            present: Mutex::new(present),
        }
    }
}

impl BotExistsPort for FakeBots {
    fn bot_exists<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> sigo_types::BoxFuture<'a, Result<bool, sigo_types::error::DomainError>> {
        Box::pin(async move { Ok(self.present.lock().unwrap().contains(bot_id)) })
    }
}

struct LeaseHandle {
    active: Arc<AtomicUsize>,
}

impl Drop for LeaseHandle {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::SeqCst);
    }
}

struct ActivityStats {
    active: Arc<AtomicUsize>,
    max: Arc<AtomicUsize>,
    next_wake: Arc<Mutex<Option<UnixMs>>>,
}

impl ActivityStats {
    fn new() -> Self {
        Self {
            active: Arc::new(AtomicUsize::new(0)),
            max: Arc::new(AtomicUsize::new(0)),
            next_wake: Arc::new(Mutex::new(None)),
        }
    }
}

struct FakeActivity {
    stats: Arc<ActivityStats>,
}

impl ActivityPort for FakeActivity {
    fn acquire_lease(&self) -> ActivityLease {
        let now = self.stats.active.fetch_add(1, Ordering::SeqCst) + 1;
        self.stats.max.fetch_max(now, Ordering::SeqCst);
        ActivityLease::new(LeaseHandle {
            active: Arc::clone(&self.stats.active),
        })
    }

    fn set_next_wake_at_ms(&self, wake_at: Option<UnixMs>) {
        *self.stats.next_wake.lock().unwrap() = wake_at;
    }
}

struct Fixture {
    rpc: ModelAccessRpc,
    state: Arc<ModelAccessServiceState>,
    stats: Arc<ActivityStats>,
    clock: Arc<FakeClock>,
    bots: Arc<FakeBots>,
    dir: PathBuf,
    sqlite: SqliteStore,
}

impl Fixture {
    async fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-ma-contract-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        let sqlite =
            SqliteStore::open(dir.join("bots.sqlite"), None, StoreConfig::default()).unwrap();
        Self::open(dir, sqlite).await
    }

    async fn open(dir: PathBuf, sqlite: SqliteStore) -> Self {
        let clock = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
        let config = Config::new(
            EnvironmentId::try_from("env-contract".to_owned()).unwrap(),
            dir.clone(),
            TaskTracker::new(),
            |adapter, version| adapter == "claude-agent-sdk" && version == Some([2, 1, 358]),
        )
        .with_clock(Arc::<FakeClock>::clone(&clock));
        let stats = Arc::new(ActivityStats::new());
        let bots = Arc::new(FakeBots::new());
        let state = Arc::new(
            ModelAccessServiceState::open(
                config,
                sqlite.clone(),
                Arc::<FakeBots>::clone(&bots),
                Arc::new(FakeActivity {
                    stats: Arc::clone(&stats),
                }),
            )
            .await
            .unwrap(),
        );
        Self {
            rpc: ModelAccessRpc::new(Arc::clone(&state)),
            state,
            stats,
            clock,
            bots,
            dir,
            sqlite,
        }
    }

    fn cleanup(self) {
        self.state.shutdown();
        self.sqlite.close();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

async fn overview(
    rpc: &ModelAccessRpc,
    bot_id: &str,
) -> sigo_protocol::model_access::v1::GetOverviewResponse {
    ModelAccessService::<TestAuthorizer>::get_overview(
        rpc,
        TestCaller,
        GetOverviewRequest {
            bot_id: bot_id.to_owned(),
        },
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn overview_slots_quota_and_activity_ports_follow_fake_clock() {
    let fixture = Fixture::new().await;
    let rpc = &fixture.rpc;

    let initial = overview(rpc, "").await;
    assert_eq!(initial.environment_id, "env-contract");
    assert_eq!(initial.coding_plans.len(), 3);
    assert_eq!(
        initial.credentials,
        Vec::<sigo_protocol::model_access::v1::ModelCredentialSummary>::new()
    );
    assert!(
        fixture.stats.max.load(Ordering::SeqCst) >= 1,
        "RPC handlers must acquire an activity lease through the injected port"
    );
    assert_eq!(*fixture.stats.next_wake.lock().unwrap(), None);

    let target = ModelSlotTarget {
        mode: "subscription_cli".to_owned(),
        provider: "claude-agent-sdk".to_owned(),
        model_id: "default".to_owned(),
        credential_id: String::new(),
        cli_kind: "claude-code".to_owned(),
        effort: "xhigh".to_owned(),
    };
    let updated = ModelAccessService::<TestAuthorizer>::update_slots(
        rpc,
        TestCaller,
        UpdateSlotsRequest {
            bot_id: "bot_alpha".to_owned(),
            brain: Some(target.clone()),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        updated
            .slots
            .as_ref()
            .unwrap()
            .brain
            .as_ref()
            .unwrap()
            .effort,
        "xhigh"
    );
    assert_eq!(updated.readiness.as_ref().unwrap().state, "not_found");

    let missing_err = ModelAccessService::<TestAuthorizer>::update_slots(
        rpc,
        TestCaller,
        UpdateSlotsRequest {
            bot_id: "bot_unknown".to_owned(),
            brain: Some(target),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(missing_err.status, StatusCode::NotFound as i32);
    assert_eq!(missing_err.domain_code, codes::BOT_NOT_FOUND);
    assert_eq!(missing_err.message, "Bot not found.");
    assert!(missing_err.details.is_empty());

    let resets_at = fixture.clock.now().0 + 60_000;
    let reported = ModelAccessService::<TestAuthorizer>::report_quota(
        rpc,
        TestCaller,
        ReportQuotaRequest {
            subscription_key: "cli:claude-code".to_owned(),
            has_resets_at: true,
            resets_at,
            reason: "Coding plan limit".to_owned(),
            affected_bot_ids: vec!["bot_alpha".to_owned()],
        },
    )
    .await
    .unwrap();
    let window = reported.window.unwrap();
    assert_eq!(window.status, "exhausted");
    assert_eq!(window.resets_at, resets_at);
    let readiness = overview(rpc, "bot_alpha").await.readiness.unwrap();
    assert_eq!(
        readiness.encode_to_vec(),
        b"\x0a\x0dlimit_reached\x12\x0bclaude-code\x22\x19\x0a\x0ewait_for_reset\x28\x01\x30\xe0\xa4\x99\xff\xbc\x31"
    );
    assert_eq!(
        *fixture.stats.next_wake.lock().unwrap(),
        Some(UnixMs(resets_at)),
        "quota wake scheduling must go through the activity port"
    );

    let quota =
        ModelAccessService::<TestAuthorizer>::get_quota(rpc, TestCaller, GetQuotaRequest {})
            .await
            .unwrap();
    assert_eq!(quota.windows.len(), 1);
    assert!(quota.has_next_wake_at);
    assert_eq!(quota.next_wake_at, resets_at);

    fixture.clock.advance(Duration::from_millis(60_000));
    let cleared = ModelAccessService::<TestAuthorizer>::clear_quota(
        rpc,
        TestCaller,
        sigo_protocol::model_access::v1::ClearQuotaRequest {
            subscription_key: "cli:claude-code".to_owned(),
        },
    )
    .await
    .unwrap();
    assert_eq!(cleared.window.as_ref().unwrap().status, "ok");
    assert_eq!(*fixture.stats.next_wake.lock().unwrap(), None);

    let readiness = fixture
        .state
        .model_readiness(&BotId::from_static("bot_alpha"))
        .await;
    assert_eq!(readiness.state, "not_found");
    let resolved = fixture
        .state
        .resolve_model_target(&BotId::from_static("bot_alpha"))
        .await;
    assert!(matches!(
        resolved,
        Err(sigo_model_access::ModelTargetError::PlanNotDetected(_))
    ));

    fixture.bots.present.lock().unwrap().clear();
    let removed_err = ModelAccessService::<TestAuthorizer>::update_slots(
        rpc,
        TestCaller,
        UpdateSlotsRequest {
            bot_id: "bot_alpha".to_owned(),
            brain: Some(ModelSlotTarget {
                mode: "subscription_cli".to_owned(),
                provider: "claude-agent-sdk".to_owned(),
                model_id: "default".to_owned(),
                credential_id: String::new(),
                cli_kind: "claude-code".to_owned(),
                effort: String::new(),
            }),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(removed_err.domain_code, codes::BOT_NOT_FOUND);

    fixture.cleanup();
}

#[tokio::test]
async fn custom_endpoint_ssrf_guard_rejects_unsafe_urls_through_public_rpc() {
    let fixture = Fixture::new().await;
    let rpc = &fixture.rpc;

    let cases = [
        ("http://api.example.com/v1", "https_required"),
        (
            "https://user:pass@api.example.com/v1",
            "endpoint_userinfo_forbidden",
        ),
        ("https://127.0.0.1:8443/v1", "private_ip_rejected"),
        ("https://169.254.169.254/latest", "private_ip_rejected"),
        ("https://10.0.0.5/v1", "private_ip_rejected"),
        ("https://[::1]/v1", "private_ip_rejected"),
    ];
    for (url, expected_code) in cases {
        let err = ModelAccessService::<TestAuthorizer>::discover_custom_models(
            rpc,
            TestCaller,
            DiscoverCustomModelsRequest {
                base_url: url.to_owned(),
                protocol: "openai-completions".to_owned(),
                api_key: "sk-test".to_owned(),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.domain_code, expected_code, "url: {url}");
        assert_eq!(err.status, StatusCode::InvalidArgument as i32, "url: {url}");

        let connect_err = ModelAccessService::<TestAuthorizer>::connect_custom_endpoint(
            rpc,
            TestCaller,
            ConnectCustomEndpointRequest {
                base_url: url.to_owned(),
                protocol: "openai-completions".to_owned(),
                api_key: "sk-test".to_owned(),
                model_id: "custom-model".to_owned(),
                bot_id: String::new(),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(connect_err.domain_code, expected_code, "url: {url}");
    }

    fixture.cleanup();
}

#[test]
fn exported_credentials_redact_secrets_and_errors_project_to_domain_error() {
    let sentinel = "sentinel-model-secret";
    let input = SaveCredentialInput {
        provider: "openai".to_owned(),
        mode: "byok_api".to_owned(),
        api_key: sentinel.to_owned().into(),
        base_url: None,
        status: "ok".to_owned(),
        checked_at: Some(UnixMs(1)),
        region: None,
        protocol: None,
        now_ms: UnixMs(1),
    };
    let rendered = format!("{input:?} {input:#?}");
    assert!(!rendered.contains(sentinel), "{rendered}");
    assert!(rendered.contains("[REDACTED]"), "{rendered}");

    let target = ResolvedModelTarget::HttpApi {
        credential_id: "cred_1".parse().unwrap(),
        provider: "openai".to_owned(),
        protocol: "openai-completions".to_owned(),
        base_url: "http://127.0.0.1".to_owned(),
        api_key: sentinel.to_owned().into(),
        model_id: "m".parse().unwrap(),
        sees_images: false,
    };
    let rendered = format!("{target:?} {target:#?}");
    assert!(!rendered.contains(sentinel), "{rendered}");
    assert!(rendered.contains("[REDACTED]"), "{rendered}");

    let inner = sigo_store::StoreError::Io(std::io::Error::other("cannot load credentials"));
    let error = ModelAccessError::from(inner);
    assert!(
        std::error::Error::source(&error)
            .unwrap()
            .is::<sigo_store::StoreError>()
    );
    let domain = error.into_domain_error();
    assert_eq!(domain.kind, ErrorKind::Internal);
    assert_eq!(domain.code, "");
    assert_eq!(
        domain.message,
        "store error: store I/O error: cannot load credentials"
    );
    assert!(domain.details.is_empty());

    let domain = ModelAccessError::ProviderConflict("openai".to_owned()).into_domain_error();
    assert_eq!(domain.kind, ErrorKind::FailedPrecondition);
    assert_eq!(domain.code, "provider_already_connected");
}

#[tokio::test]
async fn model_access_errors_preserve_wire_messages_and_details() {
    let fixture = Fixture::new().await;
    let rpc = &fixture.rpc;
    let invalid = ModelAccessService::<TestAuthorizer>::update_slots(
        rpc,
        TestCaller,
        UpdateSlotsRequest::default(),
    )
    .await
    .unwrap_err();
    assert_eq!(invalid.status_code(), StatusCode::InvalidArgument);
    assert_eq!(invalid.domain_code, "invalid_request");
    assert_eq!(invalid.message, "Invalid botId.");
    assert!(invalid.details.is_empty());

    let missing = ModelAccessService::<TestAuthorizer>::get_credential_balance(
        rpc,
        TestCaller,
        sigo_protocol::model_access::v1::GetCredentialBalanceRequest {
            credential_id: "cred_missing".to_owned(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(missing.status_code(), StatusCode::NotFound);
    assert_eq!(missing.domain_code, "credential_not_found");
    assert_eq!(
        missing.message,
        "That credential was not found on this computer."
    );
    assert_eq!(missing.details.len(), 2);
    assert_eq!(missing.details.get("http_status").unwrap(), "404");
    assert_eq!(
        missing.details.get("normalized_error").unwrap(),
        r#"{"kind":"credential_missing","code":"credential_not_found","message":"That credential was not found on this computer.","retryable":false}"#
    );

    let rejected = ModelAccessService::<TestAuthorizer>::discover_custom_models(
        rpc,
        TestCaller,
        DiscoverCustomModelsRequest {
            base_url: "http://api.example.com/v1".to_owned(),
            protocol: "openai-completions".to_owned(),
            api_key: String::new(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(rejected.status_code(), StatusCode::InvalidArgument);
    assert_eq!(rejected.domain_code, "https_required");
    assert_eq!(
        rejected.message,
        "Custom endpoints must use HTTPS; plain HTTP URLs are rejected."
    );
    assert_eq!(rejected.details.len(), 2);
    assert_eq!(rejected.details.get("http_status").unwrap(), "400");
    assert_eq!(
        rejected.details.get("normalized_error").unwrap(),
        r#"{"kind":"endpoint_rejected","code":"https_required","message":"Custom endpoints must use HTTPS; plain HTTP URLs are rejected.","retryable":false,"billingMode":"custom_https"}"#
    );
    fixture.cleanup();
}

#[tokio::test]
async fn upgrading_a_bot_with_a_routine_override_keeps_the_bot_model() {
    let dir = std::env::temp_dir().join(format!("sigo-ma-upgrade-{}", Uuid::new_v4()));
    ensure_private_dir(&dir).unwrap();
    let plan = sigo_model_access::schema_plan();
    let previous = sigo_store::SchemaPlan {
        namespace: plan.namespace,
        migrations: &plan.migrations[..1],
    };
    let sqlite = SqliteStore::open(
        dir.join("bots.sqlite"),
        Some(&previous),
        StoreConfig::default(),
    )
    .unwrap();
    sqlite.write_async(|conn| {
        conn.execute("INSERT INTO model_bot_models(bot_id, brain_json, routine_cheap_json, updated_at)
             VALUES ('bot_alpha', ?1, ?2, 1000)", [
            r#"{"mode":"subscription_cli","provider":"claude-agent-sdk","modelId":"opus","cliKind":"claude-code"}"#,
            r#"{"mode":"subscription_cli","provider":"claude-agent-sdk","modelId":"haiku","cliKind":"claude-code"}"#,
        ])?;
        Ok(())
    }).await.unwrap();
    let fixture = Fixture::open(dir, sqlite).await;
    let saved = overview(&fixture.rpc, "bot_alpha").await.bot_model.unwrap();
    assert_eq!(saved.brain.unwrap().model_id, "opus");
    assert_eq!(saved.updated_at, 1000);
    fixture.cleanup();
}

async fn has_plan(fixture: &Fixture, plan: &str) {
    let plan = plan.to_owned();
    fixture
        .sqlite
        .write_async(move |conn| {
            conn.execute(
                "INSERT INTO model_host_runtimes
                     (agent_id, binary, display_name, status, executable_path, updated_at)
                 VALUES (?1, ?1, ?1, 'ready', '/bin/true', 1)",
                [&plan],
            )?;
            conn.execute(
                "INSERT INTO model_bot_models (bot_id, brain_json, updated_at) VALUES ('bot_alpha', ?1, 1)",
                [format!(
                    r#"{{"mode":"subscription_cli","provider":"codex-app-server","modelId":"default","cliKind":"{plan}"}}"#
                )],
            )?;
            Ok(())
        })
        .await
        .unwrap();
}

/// When Sigo looks again after the limit that a turn meets now.
async fn limit_met(fixture: &Fixture, resets_at: Option<UnixMs>) -> i64 {
    let bot = BotId::from_static("bot_alpha");
    fixture
        .state
        .report_cli_quota_exhausted("codex", None, "usage limit", resets_at, vec![bot])
        .await;
    let wake = fixture.stats.next_wake.lock().unwrap().unwrap();
    wake.0 - fixture.clock.now().0
}

#[tokio::test]
async fn a_limit_without_a_time_is_looked_at_again_less_and_less_often() {
    let fixture = Fixture::new().await;
    let bot = BotId::from_static("bot_alpha");
    has_plan(&fixture, "codex").await;
    assert_eq!(fixture.state.model_readiness(&bot).await.state, "ready");

    assert_eq!(limit_met(&fixture, None).await, 60_000);
    // A second turn that meets the same limit moves nothing.
    assert_eq!(limit_met(&fixture, None).await, 60_000);
    let readiness = fixture.state.model_readiness(&bot).await;
    assert_eq!(readiness.state, "limit_reached");
    assert_eq!(
        readiness.fix,
        Some(sigo_model_access::ModelReadinessFix::WaitForReset { resets_at: None }),
        "a guess is no time to show"
    );

    for next in [120_000, 240_000] {
        let waited = fixture.stats.next_wake.lock().unwrap().unwrap().0;
        fixture.clock.set(UnixMs(waited));
        assert_eq!(fixture.state.model_readiness(&bot).await.state, "ready");
        ModelAccessService::<TestAuthorizer>::get_quota(
            &fixture.rpc,
            TestCaller,
            GetQuotaRequest {},
        )
        .await
        .unwrap();
        assert_eq!(limit_met(&fixture, None).await, next);
    }
    // The CLI names the time at last, and a turn that knows less does not take it back.
    let at = UnixMs(fixture.clock.now().0 + 5_000_000);
    assert_eq!(limit_met(&fixture, Some(at)).await, 5_000_000);
    assert_eq!(limit_met(&fixture, None).await, 5_000_000);
    assert_eq!(
        fixture.state.model_readiness(&bot).await.fix,
        Some(sigo_model_access::ModelReadinessFix::WaitForReset {
            resets_at: Some(at.0)
        })
    );
    // Much later it is a new limit.
    fixture.clock.set(UnixMs(at.0));
    fixture.state.model_readiness(&bot).await;
    fixture.clock.set(UnixMs(at.0 + 3_600_000));
    assert_eq!(limit_met(&fixture, None).await, 60_000);
    fixture.cleanup();
}

#[tokio::test]
async fn the_end_of_a_limit_and_a_sign_out_are_told() {
    let fixture = Fixture::new().await;
    let bot = BotId::from_static("bot_alpha");
    has_plan(&fixture, "codex").await;
    let told = Arc::new(tokio::sync::Notify::new());
    let tell = Arc::clone(&told);
    fixture
        .state
        .set_on_readiness_changed(Arc::new(move || tell.notify_one()));

    let soon = UnixMs(fixture.clock.now().0 + 50);
    limit_met(&fixture, Some(soon)).await;
    told.notified().await;
    fixture.clock.set(soon);
    tokio::time::timeout(Duration::from_secs(10), told.notified())
        .await
        .expect("the timer tells that the limit is over");
    assert_eq!(fixture.state.model_readiness(&bot).await.state, "ready");

    fixture.state.report_cli_signed_out("codex").await;
    told.notified().await;
    assert_eq!(
        fixture.state.model_readiness(&bot).await.state,
        "sign_in_required"
    );
    fixture.cleanup();
}

#[tokio::test]
async fn a_limit_of_one_model_leaves_the_plan_to_the_others() {
    let fixture = Fixture::new().await;
    let bot = BotId::from_static("bot_alpha");
    has_plan(&fixture, "codex").await;
    let soon = Some(UnixMs(fixture.clock.now().0 + 60_000));
    let report = async |model: &'static str| {
        let model = sigo_types::id::ModelId::from_static(model);
        let state = &fixture.state;
        state
            .report_cli_quota_exhausted("codex", Some(&model), "usage limit", soon, Vec::new())
            .await;
    };
    report("fast").await;
    assert_eq!(fixture.state.model_readiness(&bot).await.state, "ready");
    report("default").await;
    let limited = fixture.state.model_readiness(&bot).await;
    assert_eq!(limited.state, "limit_reached");
    assert!(matches!(
        limited.fix,
        Some(sigo_model_access::ModelReadinessFix::WaitForReset { resets_at: Some(_) })
    ));
    fixture.clock.advance(Duration::from_secs(60));
    assert_eq!(fixture.state.model_readiness(&bot).await.state, "ready");
    fixture.cleanup();
}

#[tokio::test]
async fn a_rate_limit_of_an_api_key_ends_by_itself() {
    let fixture = Fixture::new().await;
    let bot = BotId::from_static("bot_alpha");
    fixture
        .sqlite
        .write_async(|conn| {
            conn.execute_batch(
                r#"INSERT INTO model_credentials
                       (id, environment_id, provider, mode, status, encrypted_key_json, created_at, updated_at)
                   VALUES ('cred_1', 'env-contract', 'deepseek', 'byok_api', 'ok', '{}', 1, 1);
                   INSERT INTO model_bot_models (bot_id, brain_json, updated_at) VALUES ('bot_alpha',
                       '{"mode":"byok_api","provider":"deepseek","modelId":"m","credentialId":"cred_1"}', 1);"#,
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let key = "cred_1".parse().unwrap();
    let report = |resets_at| {
        fixture
            .state
            .report_credential_limit(&key, "HTTP 429", resets_at, Vec::new())
    };
    report(Some(UnixMs(fixture.clock.now().0 + 20_000))).await;
    let limited = fixture.state.model_readiness(&bot).await;
    assert_eq!(limited.state, "limit_reached");
    assert!(matches!(
        limited.fix,
        Some(sigo_model_access::ModelReadinessFix::WaitForReset { resets_at: Some(_) })
    ));
    fixture.clock.advance(Duration::from_secs(20));
    assert_eq!(fixture.state.model_readiness(&bot).await.state, "ready");

    fixture
        .state
        .report_credential_runtime_failure(&key, "out_of_credit")
        .await;
    assert!(matches!(
        fixture.state.model_readiness(&bot).await.fix,
        Some(sigo_model_access::ModelReadinessFix::AddCredit { .. })
    ));
    fixture.cleanup();
}
