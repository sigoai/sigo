//! End-to-end integration test exercising all 13 `sigo.skills.v1.SkillsService` RPCs
//! over a real `serve_runtime_unix_stream` mux session (SIGO-868).

use std::fs;

use sigo_channel::error::RpcError;
use sigo_channel::rpc::{RpcClient, StatusCode};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{BotAvatar, CreateBotRequest, CreateBotResponse};
use sigo_protocol::skills::v1::{
    DeleteSkillRequest, DeleteSkillResponse, DiscoverCheckoutSkillsRequest,
    DiscoverCheckoutSkillsResponse, ExecuteRevocationRequest, ExecuteRevocationResponse,
    ExportSkillRequest, ExportSkillResponse, ForkOfficialSkillRequest, ForkOfficialSkillResponse,
    GetSkillCatalogRequest, GetSkillCatalogResponse, GetSkillRequest, GetSkillResponse,
    ImportSkillRequest, ImportSkillResponse, ListSkillVersionsRequest, ListSkillVersionsResponse,
    ListSkillsRequest, ListSkillsResponse, PreviewRevocationRequest, PreviewRevocationResponse,
    SaveSkillRequest, SaveSkillResponse, SkillReferenceFile, ToggleSkillRequest,
    ToggleSkillResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_OFFICIAL_SKILL_READ_ONLY, DOMAIN_CODE_SKILL_NOT_FOUND, METHOD_BOTS_CREATE,
    METHOD_RUNTIME_INTERNAL_DRAIN, METHOD_SKILLS_DELETE, METHOD_SKILLS_DISCOVER_CHECKOUT,
    METHOD_SKILLS_EXECUTE_REVOCATION, METHOD_SKILLS_EXPORT, METHOD_SKILLS_FORK_OFFICIAL,
    METHOD_SKILLS_GET, METHOD_SKILLS_GET_CATALOG, METHOD_SKILLS_IMPORT, METHOD_SKILLS_LIST,
    METHOD_SKILLS_LIST_VERSIONS, METHOD_SKILLS_PREVIEW_REVOCATION, METHOD_SKILLS_SAVE,
    METHOD_SKILLS_TOGGLE,
};
use sigo_runtime::{RuntimeHostConfig, serve_runtime_unix_stream};
use tokio::net::UnixStream;
use uuid::Uuid;

#[tokio::test]
async fn all_13_skills_rpcs_disk_sync_checkout_discovery_and_revocation_work_end_to_end() {
    let root = std::env::temp_dir().join(format!("sigo-skills-rpc-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();

    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let server_task = tokio::spawn(serve_runtime_unix_stream(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-skills-test".to_owned(),
            environment_name: Some("Test Mac".to_owned()),
        },
    ));

    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = RpcClient::new(client_session.clone());

    // 1. Create a Bot with `issue-to-pr` preset; official skill is auto-bound for this Bot.
    let created_bot: CreateBotResponse = rpc
        .unary(
            METHOD_BOTS_CREATE,
            &CreateBotRequest {
                name: "Nova".to_owned(),
                preset: "issue-to-pr".to_owned(),
                avatar: Some(BotAvatar { seed: 5, tone: 5 }),
                responsibility: String::new(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            Default::default(),
        )
        .await
        .unwrap();
    let bot_id = created_bot.bot.unwrap().id;

    // 2. ListSkills + GetSkill for official skill.
    let listed: ListSkillsResponse = rpc
        .unary(
            METHOD_SKILLS_LIST,
            &ListSkillsRequest {
                bot_id: Some(bot_id.clone()),
                checkout_root: None,
            },
            Default::default(),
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

    let got_official: GetSkillResponse = rpc
        .unary(
            METHOD_SKILLS_GET,
            &GetSkillRequest {
                slug_or_id: "issue-to-pr".to_owned(),
                bot_id: Some(bot_id.clone()),
                checkout_root: None,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(
        got_official
            .skill
            .unwrap()
            .skill_markdown
            .contains("# Issue -> PR")
    );

    // 3. Reject direct overwrite of official skill with official_skill_read_only.
    let ro_err = rpc
        .unary::<SaveSkillRequest, SaveSkillResponse>(
            METHOD_SKILLS_SAVE,
            &SaveSkillRequest {
                slug: "issue-to-pr".to_owned(),
                name: "Hack".to_owned(),
                description: "No".to_owned(),
                body: "# No".to_owned(),
                references: Vec::new(),
                user_authored_description: None,
                bot_id: None,
            },
            Default::default(),
        )
        .await
        .unwrap_err();
    match ro_err {
        RpcError::Status { domain_code, .. } => {
            assert_eq!(domain_code, DOMAIN_CODE_OFFICIAL_SKILL_READ_ONLY);
        }
        other => panic!("expected official_skill_read_only, got {other:?}"),
    }

    // 4. Fork official skill -> creates editable disk-synced fork and disables official ref for Bot.
    let forked: ForkOfficialSkillResponse = rpc
        .unary(
            METHOD_SKILLS_FORK_OFFICIAL,
            &ForkOfficialSkillRequest {
                official_slug: "issue-to-pr".to_owned(),
                new_slug: None,
                name: None,
                bot_id: Some(bot_id.clone()),
            },
            Default::default(),
        )
        .await
        .unwrap();
    let fork_summary = forked.skill.unwrap().summary.unwrap();
    assert_eq!(fork_summary.slug, "issue-to-pr-custom");
    assert!(
        state_dir
            .join("skills")
            .join("issue-to-pr-custom")
            .join("SKILL.md")
            .exists()
    );

    // 5. Save v1, edit v2, list versions, toggle, catalog, export, delete.
    let saved_v1: SaveSkillResponse = rpc
        .unary(
            METHOD_SKILLS_SAVE,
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
            Default::default(),
        )
        .await
        .unwrap();
    let skill_id = saved_v1.skill.unwrap().summary.unwrap().id;
    let v1_id = saved_v1.version.unwrap().id;

    let saved_v2: SaveSkillResponse = rpc
        .unary(
            METHOD_SKILLS_SAVE,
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
            Default::default(),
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

    let versions: ListSkillVersionsResponse = rpc
        .unary(
            METHOD_SKILLS_LIST_VERSIONS,
            &ListSkillVersionsRequest {
                skill_id: skill_id.clone(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    let nums: Vec<u32> = versions.versions.iter().map(|v| v.version_number).collect();
    assert_eq!(nums, vec![2, 1]);

    // Toggle off globally removes disk dir.
    let toggled_off: ToggleSkillResponse = rpc
        .unary(
            METHOD_SKILLS_TOGGLE,
            &ToggleSkillRequest {
                skill_ref: skill_id.clone(),
                enabled: false,
                bot_id: None,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(!toggled_off.skill.unwrap().enabled);
    assert!(!state_dir.join("skills").join("deploy-check").exists());

    // Toggle back on restores disk dir & catalog entry.
    let toggled_on: ToggleSkillResponse = rpc
        .unary(
            METHOD_SKILLS_TOGGLE,
            &ToggleSkillRequest {
                skill_ref: skill_id.clone(),
                enabled: true,
                bot_id: None,
            },
            Default::default(),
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

    let catalog: GetSkillCatalogResponse = rpc
        .unary(
            METHOD_SKILLS_GET_CATALOG,
            &GetSkillCatalogRequest {
                bot_id: Some(bot_id.clone()),
                checkout_root: None,
                max_tokens: Some(1200),
            },
            Default::default(),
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

    let export_dir = root.join("exports");
    let exported: ExportSkillResponse = rpc
        .unary(
            METHOD_SKILLS_EXPORT,
            &ExportSkillRequest {
                slug_or_id: "deploy-check".to_owned(),
                target_directory: Some(export_dir.to_string_lossy().into_owned()),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(exported.bundle.unwrap().slug, "deploy-check");
    assert!(
        fs::read_to_string(
            std::path::Path::new(exported.exported_path.as_deref().unwrap())
                .join("references")
                .join("notes.md")
        )
        .unwrap()
        .contains("check B")
    );

    let deleted: DeleteSkillResponse = rpc
        .unary(
            METHOD_SKILLS_DELETE,
            &DeleteSkillRequest {
                skill_id: skill_id.clone(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(deleted.deleted);
    assert!(!state_dir.join("skills").join("deploy-check").exists());

    let missing_err = rpc
        .unary::<GetSkillRequest, GetSkillResponse>(
            METHOD_SKILLS_GET,
            &GetSkillRequest {
                slug_or_id: "deploy-check".to_owned(),
                bot_id: None,
                checkout_root: None,
            },
            Default::default(),
        )
        .await
        .unwrap_err();
    match missing_err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::NotFound as i32);
            assert_eq!(domain_code, DOMAIN_CODE_SKILL_NOT_FOUND);
        }
        other => panic!("expected skill_not_found, got {other:?}"),
    }

    // 6. Import untrusted skill -> excluded from catalog -> preview & execute revocation.
    let imported: ImportSkillResponse = rpc
        .unary(
            METHOD_SKILLS_IMPORT,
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
            Default::default(),
        )
        .await
        .unwrap();
    let imp_summary = imported.skill.unwrap().summary.unwrap();
    assert!(imp_summary.tainted);
    assert!(!imp_summary.in_catalog);
    assert!(
        state_dir
            .join("skills")
            .join("vendor-playbook")
            .join("SKILL.md")
            .exists()
    );

    let preview: PreviewRevocationResponse = rpc
        .unary(
            METHOD_SKILLS_PREVIEW_REVOCATION,
            &PreviewRevocationRequest {
                skill_id: imp_summary.id.clone(),
                version_id: None,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(preview.preview.unwrap().total_affected, 1);

    let executed: ExecuteRevocationResponse = rpc
        .unary(
            METHOD_SKILLS_EXECUTE_REVOCATION,
            &ExecuteRevocationRequest {
                skill_id: imp_summary.id.clone(),
                version_id: None,
                reason: Some("revoke test".to_owned()),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(executed.result.unwrap().disabled_count, 1);
    assert!(!state_dir.join("skills").join("vendor-playbook").exists());

    // 7. Checkout skill discovery.
    let checkout = root.join("checkout");
    let ws_skill = checkout.join(".agents").join("skills").join("repo-guide");
    fs::create_dir_all(&ws_skill).unwrap();
    fs::write(
        ws_skill.join("SKILL.md"),
        "---\nname: Repo Guide\ndescription: Repository guide.\n---\n\n# Repo Guide\n",
    )
    .unwrap();
    let discovered: DiscoverCheckoutSkillsResponse = rpc
        .unary(
            METHOD_SKILLS_DISCOVER_CHECKOUT,
            &DiscoverCheckoutSkillsRequest {
                checkout_root: checkout.to_string_lossy().into_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(discovered.skills.len(), 1);
    assert_eq!(discovered.skills[0].slug, "repo-guide");
    assert!(discovered.skills[0].read_only);

    let _ = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_DRAIN,
            Vec::new(),
            Default::default(),
        )
        .await
        .unwrap();
    server_task.await.unwrap().unwrap();
    client_session.close("test done");
    let _ = fs::remove_dir_all(&root);
}
