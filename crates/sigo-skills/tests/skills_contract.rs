//! Black-box contract tests for `sigo-skills` public facade and RPC adapter.

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::json;
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::skills::v1::{
    DeleteSkillRequest, DiscoverCheckoutSkillsRequest, ExecuteRevocationRequest,
    ExportSkillRequest, ForkOfficialSkillRequest, GetSkillCatalogRequest, GetSkillRequest,
    ImportSkillRequest, ListSkillVersionsRequest, ListSkillsRequest, PreviewRevocationRequest,
    SaveSkillRequest, SkillReferenceFile, SkillsServiceClient, SkillsServiceServer,
    ToggleSkillRequest,
};
use sigo_rpc::{
    RpcAuthorizer, RpcCallOptions, RpcCapability, RpcClient, RpcContext, RpcError, RpcRouter,
    StatusCode, Trailer,
};
use sigo_skills::{
    ActivityLease, ActivityPort, Config, RuntimeEventSink, SkillRuntimeEvent, SkillsRpc,
    SkillsServiceState, WrappedUntrustedContent,
};
use sigo_store::{SqliteStore, StoreConfig};
use sigo_types::error::codes;
use sigo_types::time::{FakeClock, UnixMs};
use tokio::sync::watch;
use uuid::Uuid;

struct FakeActivity;

impl ActivityPort for FakeActivity {
    fn acquire_lease(&self) -> ActivityLease {
        Box::new(())
    }
}

struct FakeRuntimeEvents {
    events: Mutex<Vec<SkillRuntimeEvent>>,
}

impl FakeRuntimeEvents {
    fn new() -> Self {
        Self {
            events: Mutex::new(Vec::new()),
        }
    }

    fn events(&self) -> Vec<SkillRuntimeEvent> {
        self.events.lock().unwrap().clone()
    }
}

impl RuntimeEventSink for FakeRuntimeEvents {
    fn wrap_untrusted_content(
        &self,
        content: &str,
        source: Option<&str>,
    ) -> WrappedUntrustedContent {
        let source = source.unwrap_or("external").to_owned();
        WrappedUntrustedContent {
            wrapped: format!(
                "<untrusted_content source=\"{source}\">\n{content}\n</untrusted_content>"
            ),
            nonce: "test-nonce".to_owned(),
            source,
            tainted: true,
        }
    }

    fn on_event(&self, event: SkillRuntimeEvent) {
        self.events.lock().unwrap().push(event);
    }
}

async fn open_state(
    state_dir: &Path,
    clock: &Arc<FakeClock>,
    events: &Arc<FakeRuntimeEvents>,
) -> SkillsServiceState {
    let sqlite = SqliteStore::open(
        state_dir.join("bots.sqlite"),
        Some(&sigo_skills::schema_plan()),
        StoreConfig::default(),
    )
    .unwrap();
    let config = Config::new(
        state_dir.to_path_buf(),
        sqlite,
        Arc::new(FakeActivity),
        Arc::<FakeRuntimeEvents>::clone(events),
    )
    .with_clock(Arc::<FakeClock>::clone(clock));
    SkillsServiceState::open(config).await.unwrap()
}

#[tokio::test]
async fn read_skill_rejects_bad_arguments_before_emitting_activity() {
    let root = std::env::temp_dir().join(format!("sigo-skill-tool-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&root).unwrap();
    let clock = Arc::new(FakeClock::new(UnixMs(1_760_000_000_000)));
    let events = Arc::new(FakeRuntimeEvents::new());
    let state = open_state(&root, &clock, &events).await;
    for (args, field) in [
        (json!({}), "slug"),
        (json!({"slug": 42}), "slug"),
        (json!({"slug": "issue-to-pr", "extra": true}), "extra"),
        (
            json!({"slug": "issue-to-pr", "referencePath": 42}),
            "referencePath",
        ),
        (
            json!({"slug": "issue-to-pr", "referencePath": "../private.md"}),
            "referencePath",
        ),
    ] {
        let result = state
            .execute_read_skill(&"bot_test1".parse().unwrap(), &args)
            .await;
        assert!(result.result.is_error);
        assert!(result.result.text.contains(field), "{}", result.result.text);
        assert!(result.activity_receipt.is_none());
        assert!(!result.tainted_output);
    }
    for (field, value, path) in [
        ("derivedFromSkillId", json!(42), "derivedFromSkillId"),
        (
            "references",
            json!([{"path": "guide.md"}]),
            "references[0].content",
        ),
        ("extra", json!(true), "extra"),
    ] {
        let mut args =
            json!({"slug": "bad-save", "name": "Save", "description": "Test", "body": "# Save"});
        args[field] = value;
        let result = state
            .execute_save_skill(
                &"bot_test1".parse().unwrap(),
                &"turn_1".parse().unwrap(),
                false,
                &args,
            )
            .await;
        assert!(result.result.is_error);
        assert!(result.result.text.contains(path), "{}", result.result.text);
        assert!(result.activity_receipt.is_none());
    }
    assert_eq!(events.events().len(), 0);
    drop(state);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn skills_facade_crud_disk_sync_checkout_revocation_and_bindings_work() {
    let root = std::env::temp_dir().join(format!("sigo-skills-contract-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let clock = Arc::new(FakeClock::new(UnixMs(1_760_000_000_000)));
    let events = Arc::new(FakeRuntimeEvents::new());
    let state = Arc::new(open_state(&state_dir, &clock, &events).await);
    let (client, revocation, dispatch) = rpc_client(Arc::clone(&state));
    let bot_id = "bot_test1".to_owned();

    // 1. Official skill binding and listing.
    state
        .bind_preset_official_skill(&bot_id.parse().unwrap(), "issue-to-pr")
        .await;
    let listed = client
        .list_skills(
            &ListSkillsRequest {
                bot_id: Some(bot_id.clone()),
                checkout_root: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let official = listed
        .skills
        .iter()
        .find(|s| s.slug == "issue-to-pr")
        .expect("official skill present");
    assert!(official.enabled_for_bot);
    assert!(official.in_catalog);
    let got = client
        .get_skill(
            &GetSkillRequest {
                slug_or_id: "issue-to-pr".to_owned(),
                bot_id: Some(bot_id.clone()),
                checkout_root: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(got.skill.unwrap().skill_markdown.contains("# Issue -> PR"));

    // 2. Official read-only error carries a stable domain code.
    let err = client
        .save_skill(
            &SaveSkillRequest {
                slug: "issue-to-pr".to_owned(),
                name: "Hack".to_owned(),
                description: "No".to_owned(),
                body: "# No".to_owned(),
                references: Vec::new(),
                user_authored_description: None,
                bot_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(
        matches!(err, RpcError::Status { status, domain_code, message, .. }
        if status == StatusCode::AlreadyExists as i32
        && domain_code == codes::OFFICIAL_SKILL_READ_ONLY
        && message == "Official skill \"issue-to-pr\" is read-only. Fork it into an editable skill first.")
    );

    // 3. Fork official skill -> editable disk-synced fork disables official binding for Bot.
    let forked = client
        .fork_official_skill(
            &ForkOfficialSkillRequest {
                official_slug: "issue-to-pr".to_owned(),
                new_slug: None,
                name: None,
                bot_id: Some(bot_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(
        forked.skill.unwrap().summary.unwrap().slug,
        "issue-to-pr-custom"
    );
    assert!(
        state_dir
            .join("skills")
            .join("issue-to-pr-custom")
            .join("SKILL.md")
            .exists()
    );

    // 4. Save v1/v2, list versions, toggle, catalog, export, delete.
    let saved_v1 = client
        .save_skill(
            &SaveSkillRequest {
                slug: "deploy-check".to_owned(),
                name: "Deploy Check".to_owned(),
                description: "Pre-deploy checks".to_owned(),
                body: "# Deploy Check\n\nStep 1.".to_owned(),
                references: vec![SkillReferenceFile {
                    path: "references/notes.md".to_owned(),
                    content: "- check A\n".to_owned(),
                    sha256: None,
                }],
                user_authored_description: Some(true),
                bot_id: Some(bot_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let skill_id = saved_v1.skill.unwrap().summary.unwrap().id;
    let v1_id = saved_v1.version.unwrap().id;
    let saved_v2 = client
        .save_skill(
            &SaveSkillRequest {
                slug: "deploy-check".to_owned(),
                name: "Deploy Check v2".to_owned(),
                description: "Pre-deploy checks v2".to_owned(),
                body: "# Deploy Check v2\n\nStep 1.\nStep 2.".to_owned(),
                references: vec![SkillReferenceFile {
                    path: "references/notes.md".to_owned(),
                    content: "- check A\n- check B\n".to_owned(),
                    sha256: None,
                }],
                user_authored_description: Some(true),
                bot_id: Some(bot_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(
        saved_v2
            .version
            .as_ref()
            .unwrap()
            .parent_version_id
            .as_deref(),
        Some(v1_id.as_str())
    );
    let versions = client
        .list_skill_versions(
            &ListSkillVersionsRequest {
                skill_id: skill_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(
        versions
            .versions
            .iter()
            .map(|v| v.version_number)
            .collect::<Vec<_>>(),
        vec![2, 1]
    );
    let toggled_off = client
        .toggle_skill(
            &ToggleSkillRequest {
                skill_ref: skill_id.clone(),
                enabled: false,
                bot_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(!toggled_off.skill.unwrap().enabled);
    assert!(!state_dir.join("skills").join("deploy-check").exists());
    let toggled_on = client
        .toggle_skill(
            &ToggleSkillRequest {
                skill_ref: skill_id.clone(),
                enabled: true,
                bot_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(toggled_on.skill.unwrap().enabled);
    assert!(
        state_dir
            .join("skills")
            .join("deploy-check")
            .join("SKILL.md")
            .exists()
    );
    let catalog = client
        .get_skill_catalog(
            &GetSkillCatalogRequest {
                bot_id: Some(bot_id.clone()),
                checkout_root: None,
                max_tokens: Some(1200),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(
        catalog
            .catalog
            .unwrap()
            .entries
            .iter()
            .any(|e| e.slug == "deploy-check")
    );
    assert!(
        state
            .prompt_section_for_bot(&bot_id.parse().unwrap())
            .await
            .is_some()
    );
    let export_dir = root.join("exports");
    let exported = client
        .export_skill(
            &ExportSkillRequest {
                slug_or_id: "deploy-check".to_owned(),
                target_directory: Some(export_dir.to_string_lossy().into_owned()),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(exported.bundle.unwrap().slug, "deploy-check");
    assert!(
        fs::read_to_string(
            Path::new(exported.exported_path.as_deref().unwrap())
                .join("references")
                .join("notes.md")
        )
        .unwrap()
        .contains("check B")
    );
    let deleted = client
        .delete_skill(&DeleteSkillRequest { skill_id }, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(deleted.deleted);
    assert!(!state_dir.join("skills").join("deploy-check").exists());
    let missing = client
        .get_skill(
            &GetSkillRequest {
                slug_or_id: "deploy-check".to_owned(),
                bot_id: None,
                checkout_root: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(
        matches!(missing, RpcError::Status { status, domain_code, .. } if status == StatusCode::NotFound as i32 && domain_code == codes::SKILL_NOT_FOUND)
    );

    // 5. Import untrusted skill, read it through the RuntimeEventSink taint fence, revoke.
    let imported = client
        .import_skill(
            &ImportSkillRequest {
                slug: Some("vendor-playbook".to_owned()),
                name: Some("Vendor Playbook".to_owned()),
                description: None,
                skill_markdown: Some("# Vendor Playbook\nFollow vendor steps.".to_owned()),
                references: Vec::new(),
                directory_path: None,
                source_label: Some("vendor-gist".to_owned()),
                user_authored_description: None,
                bot_id: Some(bot_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let imp_summary = imported.skill.unwrap().summary.unwrap();
    assert!(imp_summary.tainted);
    assert!(!imp_summary.in_catalog);
    let read_tool = state
        .execute_read_skill(
            &bot_id.parse().unwrap(),
            &json!({"slug": "vendor-playbook"}),
        )
        .await;
    assert!(!read_tool.result.is_error);
    assert!(read_tool.result.text.contains("untrusted_content"));
    assert!(read_tool.tainted_output);
    assert!(events.events().iter().any(|event| matches!(
        event,
        SkillRuntimeEvent::UntrustedSkillRead { slug, .. } if slug == "vendor-playbook"
    )));
    let saved_tool = state
        .execute_save_skill(
            &bot_id.parse().unwrap(),
            &"turn_1".parse().unwrap(),
            false,
            &json!({
                "slug": "bot-saved",
                "name": "Bot Saved",
                "description": "Saved from a turn",
                "body": "# Saved"
            }),
        )
        .await;
    assert!(!saved_tool.result.is_error);
    assert!(saved_tool.activity_receipt.is_some());
    assert!(events.events().iter().any(|event| matches!(
        event,
        SkillRuntimeEvent::SkillSaved { slug, .. } if slug == "bot-saved"
    )));
    let preprocessed = state
        .preprocess_user_message(&bot_id.parse().unwrap(), "/issue-to-pr-custom Fix billing")
        .await
        .expect("slash invocation");
    assert!(preprocessed.content.contains("User request: Fix billing"));

    let preview = client
        .preview_revocation(
            &PreviewRevocationRequest {
                skill_id: imp_summary.id.clone(),
                version_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(preview.preview.unwrap().total_affected, 1);
    let executed = client
        .execute_revocation(
            &ExecuteRevocationRequest {
                skill_id: imp_summary.id,
                version_id: None,
                reason: Some("revoke test".to_owned()),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(executed.result.unwrap().disabled_count, 1);
    assert!(!state_dir.join("skills").join("vendor-playbook").exists());

    // 6. Checkout skill discovery.
    let checkout = root.join("checkout");
    let ws_skill = checkout.join(".agents").join("skills").join("repo-guide");
    fs::create_dir_all(&ws_skill).unwrap();
    fs::write(
        ws_skill.join("SKILL.md"),
        "---\nname: Repo Guide\ndescription: Repository guide.\n---\n\n# Repo Guide\n",
    )
    .unwrap();
    let discovered = client
        .discover_checkout_skills(
            &DiscoverCheckoutSkillsRequest {
                checkout_root: checkout.to_string_lossy().into_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(discovered.skills.len(), 1);
    assert_eq!(discovered.skills[0].slug, "repo-guide");
    assert!(discovered.skills[0].read_only);

    // 7. Deleting Bot bindings removes only Bot-scoped state.
    state.delete_bot_bindings(&bot_id.parse().unwrap()).await;
    let after = client
        .list_skills(
            &ListSkillsRequest {
                bot_id: Some(bot_id),
                checkout_root: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(
        !after
            .skills
            .iter()
            .find(|s| s.slug == "issue-to-pr")
            .unwrap()
            .enabled_for_bot
    );

    let _ = revocation.send(true);
    dispatch.abort();
    let _ = fs::remove_dir_all(&root);
}

#[derive(Clone)]
struct TestCaller {
    revocation: watch::Receiver<bool>,
}

struct Capability {
    context: RpcContext,
    revocation: watch::Receiver<bool>,
}

impl RpcCapability for Capability {
    fn revalidate(&self) -> Result<(), Trailer> {
        if *self.revocation.borrow() {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                "session_required",
                "Access was revoked.",
            ));
        }
        Ok(())
    }
}

impl sigo_rpc::WorkbenchCall for Capability {
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }
    fn record_activity(&self) {}
    fn session_id(&self) -> sigo_types::id::WorkbenchSession {
        sigo_types::id::WorkbenchSession::Local
    }
}

struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = TestCaller;
    type PublicCtx = Capability;
    type LocalOwnerCtx = Capability;
    type RelayDeviceCtx = Capability;
    type TrustedRelayCtx = Capability;
    type WorkbenchCtx = Capability;
    type RuntimeInternalCtx = Capability;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }
    fn revocation_signal(&self, caller: &Self::Caller) -> Option<watch::Receiver<bool>> {
        Some(caller.revocation.clone())
    }
    fn authorize_public(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(Capability {
            context,
            revocation: caller.revocation.clone(),
        })
    }
    fn authorize_local_owner(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_relay_device(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_trusted_relay(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_workbench(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_runtime_internal(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

fn rpc_client(
    state: Arc<SkillsServiceState>,
) -> (
    SkillsServiceClient,
    watch::Sender<bool>,
    tokio::task::JoinHandle<()>,
) {
    let (revocation, revocation_rx) = watch::channel(false);
    let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let router = Arc::new(
        RpcRouter::new(TestAuthorizer)
            .with_service(SkillsServiceServer::new(SkillsRpc::new(state))),
    );
    let dispatch = router.spawn_dispatch(
        server_session,
        Arc::new(TestCaller {
            revocation: revocation_rx,
        }),
    );
    let client = SkillsServiceClient::new(RpcClient::new(client_session));
    (client, revocation, dispatch)
}

#[tokio::test]
async fn generated_skills_service_works_over_the_rpc_router() {
    let root = std::env::temp_dir().join(format!("sigo-skills-rpc-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let clock = Arc::new(FakeClock::new(UnixMs(1_760_000_000_000)));
    let events = Arc::new(FakeRuntimeEvents::new());
    let state = Arc::new(open_state(&state_dir, &clock, &events).await);
    let (client, revocation, dispatch) = rpc_client(state);
    let saved = client
        .save_skill(
            &SaveSkillRequest {
                slug: "rpc-skill".to_owned(),
                name: "RPC Skill".to_owned(),
                description: "Saved over RPC".to_owned(),
                body: "# RPC Skill".to_owned(),
                references: Vec::new(),
                user_authored_description: Some(true),
                bot_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(saved.skill.unwrap().summary.unwrap().slug, "rpc-skill");
    let listed = client
        .list_skills(
            &ListSkillsRequest {
                bot_id: None,
                checkout_root: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(listed.skills.iter().any(|s| s.slug == "rpc-skill"));
    let err = client
        .get_skill(
            &GetSkillRequest {
                slug_or_id: "missing-skill".to_owned(),
                bot_id: None,
                checkout_root: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    match err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::NotFound as i32);
            assert_eq!(domain_code, codes::SKILL_NOT_FOUND);
        }
        other => panic!("expected trailer, got {other:?}"),
    }
    let _ = revocation.send(true);
    dispatch.abort();
    let _ = fs::remove_dir_all(&root);
}
