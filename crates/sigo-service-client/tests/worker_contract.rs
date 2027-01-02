//! Real local Worker contract tests against Miniflare (`apps/server/dist` + `apps/relay/dist`).
//!
//! Run with:
//! `cargo test --locked -p sigo-service-client --test worker_contract -- --ignored`

use sigo_types::id::{AccountId, DocumentId, EnvironmentId, WorkspaceId, WorkspaceMutationId};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use sigo_service_client::RelayHostConnection;
use sigo_service_client::{AccountProvider, SERVICE_METADATA_VERSION};
use sigo_service_client::{
    CHANNEL_KEY_CERTIFICATE_LIFETIME_MS, ChannelKeyCertificate, EnvironmentSigner,
};
use sigo_service_client::{
    ConflictChoice, DocumentConflictDecision, SaveDocumentEditInput, SaveDocumentEditResult,
};
use sigo_service_client::{
    CreateWorkspaceInput, UpdateWorkspaceInput, WorkspaceMutateInput, WorkspacePullOutput,
    WorkspaceQueryInput, WorkspaceRole, WorkspaceSyncEvent,
};
use sigo_service_client::{
    EnvironmentLinkOutcome, EnvironmentLinkRequest, EnvironmentLinkStatusRequest,
};
use sigo_service_client::{EnvironmentOrigin, ReportedEnvironmentOrigin, environment_link_message};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::time::timeout;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestServiceFixture {
    service_origin: String,
    relay_origin: String,
    account_id: AccountId,
    account_name: String,
    account_email: String,
    session_token: String,
    pat: String,
    pat_expires_at: Option<i64>,
    workspace_id: WorkspaceId,
    document_id: DocumentId,
}

struct RunningWorker {
    fixture: TestServiceFixture,
    stdin: Option<ChildStdin>,
    child: Child,
}

impl Drop for RunningWorker {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

impl RunningWorker {
    async fn start() -> Self {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let workspace_root = manifest_dir
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let script = manifest_dir.join("tests/support/start-test-service.mjs");

        assert!(
            workspace_root.join("apps/server/dist/index.js").exists(),
            "apps/server/dist/index.js must be built before running worker_contract tests"
        );
        assert!(
            workspace_root.join("apps/relay/dist/index.js").exists(),
            "apps/relay/dist/index.js must be built before running worker_contract tests"
        );

        let mut child = Command::new("node")
            .arg("--conditions=@sigo/source")
            .arg(&script)
            .current_dir(workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("failed to spawn local Miniflare worker helper");

        let stdin = child.stdin.take().expect("stdin piped");
        let stdout = child.stdout.take().expect("stdout piped");
        let mut lines = BufReader::new(stdout).lines();
        let line = timeout(Duration::from_secs(30), lines.next_line())
            .await
            .expect("timed out waiting for Miniflare worker startup")
            .expect("failed reading worker stdout")
            .expect("worker helper exited before printing connection JSON");
        let fixture: TestServiceFixture =
            serde_json::from_str(&line).expect("invalid worker startup JSON");

        Self {
            fixture,
            stdin: Some(stdin),
            child,
        }
    }

    async fn stop(mut self) {
        drop(self.stdin.take());
        let _ = timeout(Duration::from_secs(10), self.child.wait()).await;
    }
}

fn now_unix_ms() -> i64 {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

#[tokio::test]
#[ignore = "requires built apps/server and apps/relay Worker bundles"]
async fn verifies_service_and_relay_contracts_against_real_local_worker() {
    let worker = RunningWorker::start().await;
    let f = &worker.fixture;

    let service_origin = ServiceOrigin::parse(&f.service_origin).unwrap();
    let relay_origin = ServiceOrigin::parse(&f.relay_origin).unwrap();
    let client = ServiceClient::new(service_origin.clone()).unwrap();

    // 1. Discovery (`GET /.well-known/sigo`)
    let meta = client.discover().await.unwrap();
    assert_eq!(meta.service, "sigo");
    assert_eq!(meta.version, SERVICE_METADATA_VERSION);
    assert_eq!(meta.relay, relay_origin.as_str());
    assert!(meta.providers.contains(&AccountProvider::Github));
    assert_eq!(meta.relay_origin().unwrap(), relay_origin);

    // 2. Account sessions (Bearer session + PAT + invalid + Account JWT)
    let session = client
        .get_session(&f.session_token)
        .await
        .unwrap()
        .expect("expected active session");
    assert_eq!(session.user.id, f.account_id);
    assert_eq!(session.user.name, f.account_name);
    assert_eq!(session.user.email, f.account_email);

    let pat_session = client
        .get_session(&f.pat)
        .await
        .unwrap()
        .expect("expected active PAT session");
    assert_eq!(pat_session.user.id, f.account_id);
    let pat_info = pat_session
        .personal_access_token
        .expect("PAT session must include personalAccessToken metadata");
    assert_eq!(pat_info.expires_at, f.pat_expires_at);

    let bad_session = client.get_session("not-a-valid-session").await;
    assert!(
        matches!(bad_session, Ok(None) | Err(ServiceError::Unauthorized)),
        "unexpected response for invalid token: {bad_session:?}"
    );

    let account_jwt = client.mint_account_token(&f.session_token).await.unwrap();
    assert_eq!(account_jwt.expose_secret().split('.').count(), 3);

    // 3. Environment link, list, status, rename, channel-key rotation, bootstrap grant
    let env_id: EnvironmentId = Uuid::new_v4().to_string().parse().unwrap();
    let signer = EnvironmentSigner::generate().unwrap();
    let channel_key = EnvironmentSigner::generate().unwrap();
    let cert_not_after = now_unix_ms() + CHANNEL_KEY_CERTIFICATE_LIFETIME_MS;
    let initial_cert = ChannelKeyCertificate::sign(
        &signer,
        &env_id,
        channel_key.public_key_b64u(),
        cert_not_after,
    )
    .unwrap();
    let reported = ReportedEnvironmentOrigin::Installed {
        host_key: "h".repeat(43),
    };
    let proof_msg =
        environment_link_message(service_origin.as_str(), &f.account_id, &env_id, &reported);
    let proof = signer.sign_b64u(proof_msg.as_bytes()).unwrap();

    let linked = client
        .link_environment(
            &f.session_token,
            &EnvironmentLinkRequest {
                environment_id: env_id.clone(),
                public_key: signer.public_key_b64u().to_owned(),
                name: "Rust Contract Host".to_owned(),
                proof,
                origin: reported,
                channel_key_certificate: Some(initial_cert.clone()),
                replaces: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(
        linked,
        EnvironmentLinkOutcome::Linked {
            environment_id: env_id.clone()
        }
    );

    let listed = client.list_environments(&f.session_token).await.unwrap();
    let env = listed
        .environments
        .iter()
        .find(|e| e.id == env_id)
        .expect("linked environment missing from GET /v1/account/environments");
    assert_eq!(env.name, "Rust Contract Host");
    assert_eq!(env.public_key, signer.public_key_b64u());
    assert_eq!(env.channel_key_certificate.as_ref(), Some(&initial_cert));
    let generation = env.generation.clone().expect("generation missing");
    assert_eq!(
        env.origin,
        Some(EnvironmentOrigin::Installed {
            host_key: "h".repeat(43)
        })
    );

    // A linked daemon reads its name and reports its origin with the identity key alone.
    assert_eq!(
        client
            .read_environment_name(&signer, &env_id)
            .await
            .unwrap(),
        "Rust Contract Host"
    );
    let development = ReportedEnvironmentOrigin::Development {
        host_key: "d".repeat(43),
        label: "终端".to_owned(),
    };
    client
        .report_environment_origin(&signer, &env_id, &f.account_id, &development)
        .await
        .unwrap();
    let stranger = EnvironmentSigner::generate().unwrap();
    let forged = client
        .report_environment_origin(&stranger, &env_id, &f.account_id, &development)
        .await;
    assert!(matches!(
        forged,
        Err(ServiceError::Status { status: 401, .. })
    ));
    let other_account = client
        .report_environment_origin(
            &signer,
            &env_id,
            &AccountId::from_static("another-account"),
            &development,
        )
        .await;
    assert!(matches!(other_account, Err(ServiceError::NotFound)));
    let reported = client.list_environments(&f.session_token).await.unwrap();
    assert_eq!(
        reported
            .environments
            .into_iter()
            .find(|e| e.id == env_id)
            .and_then(|e| e.origin),
        Some(EnvironmentOrigin::Development {
            host_key: "d".repeat(43),
            label: "终端".to_owned(),
        })
    );

    let status = client
        .environment_link_status(&EnvironmentLinkStatusRequest {
            environment_id: env_id.clone(),
            account_id: f.account_id.clone(),
            include_active: Some(true),
            public_key: Some(signer.public_key_b64u().to_owned()),
        })
        .await
        .unwrap();
    assert!(status.linked);
    assert_eq!(status.active, Some(true));
    assert_eq!(status.key_matches, Some(true));
    assert_eq!(status.generation.as_deref(), Some(generation.as_str()));

    client
        .rename_environment(&f.session_token, &env_id, &generation, "Renamed Host")
        .await
        .unwrap();
    let stale_rename = client
        .rename_environment(
            &f.session_token,
            &env_id,
            &Uuid::new_v4().to_string(),
            "Should Fail",
        )
        .await;
    assert!(matches!(
        stale_rename,
        Err(ServiceError::PreconditionFailed)
    ));

    let rotated_key = EnvironmentSigner::generate().unwrap();
    let rotated_cert = ChannelKeyCertificate::sign(
        &signer,
        &env_id,
        rotated_key.public_key_b64u(),
        now_unix_ms() + CHANNEL_KEY_CERTIFICATE_LIFETIME_MS,
    )
    .unwrap();
    client
        .rotate_channel_key(&env_id, &rotated_cert)
        .await
        .unwrap();
    let listed_after = client.list_environments(&f.session_token).await.unwrap();
    let env_after = listed_after
        .environments
        .iter()
        .find(|e| e.id == env_id)
        .unwrap();
    assert_eq!(env_after.name, "Renamed Host");
    assert_eq!(
        env_after.channel_key_certificate.as_ref(),
        Some(&rotated_cert)
    );

    let device_key = EnvironmentSigner::generate().unwrap().public_jwk();
    let grant = client
        .request_bootstrap_grant(&f.session_token, &env_id, &device_key)
        .await
        .unwrap();
    assert_eq!(grant.expose_secret().split('.').count(), 3);

    // 4. Relay v2 Host registration (`challenge` -> `proof` -> `ready`, latency, standby)
    let mut relay_host = RelayHostConnection::connect(&relay_origin, &env_id, &signer, false)
        .await
        .unwrap();
    relay_host.send_latency(14).await.unwrap();

    let listed_online = client.list_environments(&f.session_token).await.unwrap();
    let env_online = listed_online
        .environments
        .iter()
        .find(|e| e.id == env_id)
        .unwrap();
    assert!(env_online.online, "environment should be online on Relay");
    let refused = client
        .remove_offline_environment(&f.session_token, &env_id, &generation)
        .await;
    assert!(
        matches!(refused, Err(ServiceError::PreconditionFailed)),
        "an online computer is not removed from a list: {refused:?}"
    );

    let mut standby_host = RelayHostConnection::connect(&relay_origin, &env_id, &signer, true)
        .await
        .unwrap();
    assert!(standby_host.is_standby());
    standby_host.commit_standby().await.unwrap();
    assert!(!standby_host.is_standby());
    standby_host.close().await.unwrap();
    let _ = relay_host.close().await;

    client
        .unlink_environment(&f.session_token, &env_id, &generation)
        .await
        .unwrap();
    let unlinked_status = client
        .environment_link_status(&EnvironmentLinkStatusRequest {
            environment_id: env_id.clone(),
            account_id: f.account_id.clone(),
            include_active: Some(true),
            public_key: None,
        })
        .await
        .unwrap();
    assert!(!unlinked_status.linked);

    // 5. Workspace REST catalog + HTTP oRPC sync + WebSocket sync
    let workspaces = client.list_workspaces(&f.session_token).await.unwrap();
    let ws = workspaces
        .iter()
        .find(|w| w.id == f.workspace_id)
        .expect("seeded workspace missing");
    assert_eq!(ws.role, WorkspaceRole::Owner);

    let members = client
        .list_workspace_members(&f.session_token, &f.workspace_id)
        .await
        .unwrap();
    let me = members
        .iter()
        .find(|member| member.account_id == f.account_id)
        .expect("the owner is a member");
    assert_eq!(me.role, WorkspaceRole::Owner);
    assert!(me.email.is_some());

    let fetched_ws = client
        .get_workspace(&f.session_token, &f.workspace_id)
        .await
        .unwrap();
    assert_eq!(fetched_ws.id, f.workspace_id);

    let updated_ws = client
        .update_workspace(
            &f.session_token,
            &f.workspace_id,
            &UpdateWorkspaceInput {
                address: None,
                name: Some("Updated Contract Space".to_owned()),
                key: None,
                color: None,
                members_can_invite: None,
                version: fetched_ws.version,
            },
        )
        .await
        .unwrap();
    assert_eq!(updated_ws.name, "Updated Contract Space");
    assert!(updated_ws.version > fetched_ws.version);

    let ephemeral_ws = client
        .create_workspace(
            &f.session_token,
            &CreateWorkspaceInput {
                address: "ephemeral".to_owned(),
                name: "Ephemeral Space".to_owned(),
                key: "EPH".to_owned(),
                color: "tile-2".to_owned(),
            },
        )
        .await
        .unwrap();
    assert_eq!(ephemeral_ws.key, "EPH");
    assert_eq!(ephemeral_ws.address.as_deref(), Some("ephemeral"));
    client
        .delete_workspace(&f.session_token, &ephemeral_ws.id, ephemeral_ws.version)
        .await
        .unwrap();

    let pull = client
        .pull_workspace(&f.session_token, &f.workspace_id, 0)
        .await
        .unwrap();
    match pull {
        WorkspacePullOutput::Snapshot {
            seq,
            workspace_key,
            role,
            collections,
        } => {
            assert!(seq >= 1);
            assert_eq!(workspace_key, "CTR");
            assert_eq!(role, WorkspaceRole::Owner);
            assert_ne!(
                collections,
                Vec::<sigo_service_client::WorkspaceSnapshotCollection>::new()
            );
        }
        other @ WorkspacePullOutput::Delta { .. } => {
            panic!("expected snapshot pull for sinceSeq=0, got {other:?}")
        }
    }

    let doc2_id = Uuid::new_v4().to_string();
    let mutation_id: WorkspaceMutationId = Uuid::new_v4().to_string().parse().unwrap();
    let mutate_input = WorkspaceMutateInput {
        mutation_id: mutation_id.clone(),
        mutation_type: "documents.create".to_owned(),
        payload: serde_json::json!({ "id": doc2_id, "title": "Second Doc" }),
    };
    let mutated = client
        .mutate_workspace(&f.session_token, &f.workspace_id, &mutate_input)
        .await
        .unwrap();
    assert_eq!(mutated.mutation_id, mutation_id);
    assert!(!mutated.deduplicated);

    let dedup = client
        .mutate_workspace(&f.session_token, &f.workspace_id, &mutate_input)
        .await
        .unwrap();
    assert!(dedup.deduplicated);

    let queried = client
        .query_workspace(
            &f.session_token,
            &f.workspace_id,
            &WorkspaceQueryInput {
                query_type: "documents.list".to_owned(),
                payload: serde_json::Value::Null,
            },
        )
        .await
        .unwrap();
    assert!(queried.result.as_array().unwrap().len() >= 2);

    let mut sync_stream = client
        .connect_workspace_sync(&f.session_token, &f.workspace_id, 0, 1)
        .await
        .unwrap();
    let mut saw_start = false;
    let mut saw_caught_up = false;
    for _ in 0..32 {
        let Some(event) = timeout(Duration::from_secs(10), sync_stream.next_event())
            .await
            .expect("timed out reading workspace sync event")
            .unwrap()
        else {
            break;
        };
        match event {
            WorkspaceSyncEvent::SnapshotStart { workspace_key, .. } => {
                assert_eq!(workspace_key, "CTR");
                saw_start = true;
            }
            WorkspaceSyncEvent::CaughtUp {
                workspace_key,
                role,
                ..
            } => {
                assert_eq!(workspace_key, "CTR");
                assert_eq!(role, WorkspaceRole::Owner);
                saw_caught_up = true;
                break;
            }
            _ => {}
        }
    }
    assert!(saw_start, "did not receive snapshot_start on WS sync");
    assert!(saw_caught_up, "did not receive caught_up on WS sync");
    sync_stream.close().await.unwrap();

    // 6. Document editing (`GET` + `POST` save + conflict + resolution)
    let snap1 = client
        .get_document_edit(&f.session_token, &f.workspace_id, &f.document_id)
        .await
        .unwrap();
    let saved1 = client
        .save_document_edit(
            &f.session_token,
            &f.workspace_id,
            &f.document_id,
            &SaveDocumentEditInput {
                recovery_generation: snap1.recovery_generation,
                base: snap1.base.clone(),
                markdown: "First line from editor A\n".to_owned(),
                decisions: vec![],
            },
        )
        .await
        .unwrap();
    assert!(matches!(saved1, SaveDocumentEditResult::Saved { .. }));

    // Re-read to get current base, write from B, then submit conflicting stale edit from A.
    let snap2 = client
        .get_document_edit(&f.session_token, &f.workspace_id, &f.document_id)
        .await
        .unwrap();
    let saved2 = client
        .save_document_edit(
            &f.session_token,
            &f.workspace_id,
            &f.document_id,
            &SaveDocumentEditInput {
                recovery_generation: snap2.recovery_generation,
                base: snap2.base.clone(),
                markdown: "Line edited by B\n".to_owned(),
                decisions: vec![],
            },
        )
        .await
        .unwrap();
    assert!(matches!(saved2, SaveDocumentEditResult::Saved { .. }));

    let conflict_res = client
        .save_document_edit(
            &f.session_token,
            &f.workspace_id,
            &f.document_id,
            &SaveDocumentEditInput {
                recovery_generation: snap2.recovery_generation,
                base: snap2.base.clone(),
                markdown: "Line edited by A concurrently\n".to_owned(),
                decisions: vec![],
            },
        )
        .await
        .unwrap();
    let conflicts = match conflict_res {
        SaveDocumentEditResult::Conflict { conflicts } => conflicts,
        other => panic!("expected document conflict, got {other:?}"),
    };
    assert_ne!(
        conflicts,
        Vec::<sigo_service_client::DocumentBlockConflict>::new()
    );

    let resolved = client
        .save_document_edit(
            &f.session_token,
            &f.workspace_id,
            &f.document_id,
            &SaveDocumentEditInput {
                recovery_generation: snap2.recovery_generation,
                base: snap2.base,
                markdown: "Line edited by A concurrently\n".to_owned(),
                decisions: conflicts
                    .iter()
                    .map(|c| DocumentConflictDecision {
                        id: c.id,
                        fingerprint: c.fingerprint.clone(),
                        choice: ConflictChoice::Mine,
                    })
                    .collect(),
            },
        )
        .await
        .unwrap();
    match resolved {
        SaveDocumentEditResult::Saved { markdown } => {
            assert!(markdown.contains("Line edited by A concurrently"));
        }
        other => panic!("expected saved after conflict resolution, got {other:?}"),
    }

    // 6b. SESSION_ONLY sensitive account endpoints (SIGO-1050)
    let created_pat = client
        .create_personal_access_token(
            &f.session_token,
            &sigo_service_client::CreatePersonalAccessTokenRequest {
                name: "Rust Contract PAT".to_owned(),
                expires_in_days: Some(30),
            },
        )
        .await
        .unwrap();
    assert!(created_pat.token.expose_secret().starts_with("sigo_pat_"));
    // Account JWT is forbidden on SESSION_ONLY create_personal_access_token (HTTP 403).
    let jwt_pat_err = client
        .create_personal_access_token(
            account_jwt.expose_secret(),
            &sigo_service_client::CreatePersonalAccessTokenRequest {
                name: "Forbidden JWT PAT".to_owned(),
                expires_in_days: Some(30),
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(jwt_pat_err, ServiceError::Forbidden { .. }));

    let add_login = client
        .issue_add_device_login(&f.session_token)
        .await
        .unwrap();
    assert_eq!(add_login.token.expose_secret().len(), 43);
    client
        .cancel_add_device_login(&f.session_token, add_login.token.expose_secret())
        .await
        .unwrap();

    let dev_approve = client.request_device_code().await.unwrap();
    let review_approve = client
        .review_device_code(&f.session_token, &dev_approve.user_code)
        .await
        .unwrap()
        .expect("device code should be reviewable");
    assert_eq!(
        review_approve.status,
        sigo_service_client::DeviceReviewStatus::Pending
    );
    client
        .approve_device_code(&f.session_token, &dev_approve.user_code)
        .await
        .unwrap();
    let dev_deny = client.request_device_code().await.unwrap();
    let _ = client
        .review_device_code(&f.session_token, &dev_deny.user_code)
        .await
        .unwrap()
        .expect("device code should be reviewable");
    client
        .deny_device_code(&f.session_token, &dev_deny.user_code)
        .await
        .unwrap();

    // 7. Sign-out invalidates the session
    client.sign_out(&f.session_token).await.unwrap();
    let after_signout = client.get_session(&f.session_token).await;
    assert!(
        matches!(after_signout, Ok(None) | Err(ServiceError::Unauthorized)),
        "expected session to be invalidated after sign-out, got {after_signout:?}"
    );

    worker.stop().await;
}
