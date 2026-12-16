//! On-demand Sigo Runtime host library (ADR-0068, ADR-0072).
//!
//! Runs inside the same `sigo` executable as a separate process spawned on demand by `sigo-daemon`.
//! Hosts Bots CRUD and Materials (`SOUL.md`, `MEMORY.md`) over `sigo-store` SQLite WAL and
//! provides the wake / active-lease substrate for Model access, Routines, Connectors, and Skills.

pub mod bots_service;
pub mod connectors;
pub mod files;
pub mod model_access;
pub mod presets;
pub mod proofs;
pub mod routines;
pub mod server;
pub mod skills;
pub mod snapshots;
pub mod store;
pub mod tasks;
pub mod turns;
pub mod wake;

pub use bots_service::{BotsServiceState, register_bots_handlers};
pub use connectors::{
    CONNECTORS_SCHEMA_PLAN, ConnectorHttpClient, ConnectorStore, ConnectorsServiceState,
    register_connectors_handlers,
};
pub use files::BotFileStore;
pub use model_access::{
    MODEL_ACCESS_SCHEMA_PLAN, ModelAccessServiceState, ModelAccessStore,
    register_model_access_handlers,
};
pub use proofs::{
    BotDeliveryProof, BotLivePreviewSpec, BotProofFileChange, BotProofMedia, ProofCoordinator,
    RuntimePreparePreviewRequest, RuntimePreparePreviewResponse,
};
pub use routines::{
    ROUTINES_SCHEMA_PLAN, RoutineStore, RoutinesServiceState, register_routines_handlers,
};
#[cfg(unix)]
pub use server::serve_runtime_inherited_fd;
pub use server::{RuntimeHostConfig, RuntimeHostError, serve_runtime_unix_stream};
pub use skills::{
    SKILLS_SCHEMA_PLAN, SkillFileStore, SkillStore, SkillsServiceState, register_skills_handlers,
};
pub use snapshots::{
    BotSnapshotPublisher, BotSnapshotsServiceState, SnapshotPublisherConfig,
    register_bot_snapshots_handlers,
};
pub use store::{BOTS_SCHEMA_PLAN, BOTS_SQLITE_FILE, BotStore};
pub use tasks::TaskCoordinator;
pub use turns::{StreamEventEnvelope, TurnEngine};
pub use wake::{
    ActiveLeaseGuard, RuntimeActivityTracker, RuntimeDrainResponse, RuntimeIdleCheckResponse,
    RuntimeWakeRequest, RuntimeWakeResponse, RuntimeWakeSource,
};

#[cfg(test)]
mod tests {
    use std::fs;

    use sigo_channel::error::RpcError;
    use sigo_channel::rpc::{RpcClient, StatusCode};
    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::bots::v1::{
        BotAvatar, BotImports, CreateBotRequest, CreateBotResponse, DeleteBotRequest,
        DeleteBotResponse, GetBotDocumentRequest, GetBotDocumentResponse, GetBotRequest,
        GetBotResponse, ListBotsRequest, ListBotsResponse, SaveBotDocumentRequest,
        SaveBotDocumentResponse, UpdateBotRequest, UpdateBotResponse,
    };
    use sigo_protocol::{
        DOMAIN_CODE_BOT_CONVERSATION_VERSION_MISMATCH, DOMAIN_CODE_BOT_NOT_FOUND,
        METHOD_BOTS_CREATE, METHOD_BOTS_DELETE, METHOD_BOTS_GET, METHOD_BOTS_GET_DOCUMENT,
        METHOD_BOTS_LIST, METHOD_BOTS_SAVE_DOCUMENT, METHOD_BOTS_UPDATE,
        METHOD_RUNTIME_INTERNAL_DRAIN, METHOD_RUNTIME_INTERNAL_IDLE_CHECK,
        METHOD_RUNTIME_INTERNAL_WAKE,
    };
    use tokio::net::UnixStream;
    use uuid::Uuid;

    use super::*;
    use crate::presets::BOT_CONVERSATION_PROTOCOL_VERSION;

    #[tokio::test]
    async fn bots_crud_materials_and_internal_lifecycle_work_end_to_end() {
        let state_dir = std::env::temp_dir().join(format!("sigo-runtime-e2e-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&state_dir).unwrap();

        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server_task = tokio::spawn(serve_runtime_unix_stream(
            server_sock,
            RuntimeHostConfig {
                state_dir: state_dir.clone(),
                environment_id: "env-local-test".to_owned(),
                environment_name: Some("Dev Mac".to_owned()),
            },
        ));

        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();
        let rpc = RpcClient::new(client_session.clone());

        // 1. Wake check succeeds.
        let wake_raw = rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_WAKE,
                serde_json::to_vec(&RuntimeWakeRequest {
                    source: RuntimeWakeSource::Request,
                    detail: None,
                })
                .unwrap(),
                Default::default(),
            )
            .await
            .unwrap();
        let wake: RuntimeWakeResponse = serde_json::from_slice(&wake_raw).unwrap();
        assert!(wake.accepted);
        assert_eq!(wake.active_leases, 0);

        // 2. Empty list initially.
        let initial: ListBotsResponse = rpc
            .unary(METHOD_BOTS_LIST, &ListBotsRequest {}, Default::default())
            .await
            .unwrap();
        assert_eq!(initial.environment_id, "env-local-test");
        assert!(initial.bots.is_empty());

        // 3. Create Bot with custom imported MEMORY.md.
        let created: CreateBotResponse = rpc
            .unary(
                METHOD_BOTS_CREATE,
                &CreateBotRequest {
                    name: "Sentinel".to_owned(),
                    preset: "blank".to_owned(),
                    avatar: Some(BotAvatar { seed: 7, tone: 3 }),
                    responsibility: "Keep CI green.".to_owned(),
                    runtime: "local".to_owned(),
                    agent_driver: "claude-code".to_owned(),
                    imports: Some(BotImports {
                        soul: String::new(),
                        memory: "# Memory\n\n- Always run pnpm check".to_owned(),
                        agents: String::new(),
                    }),
                },
                Default::default(),
            )
            .await
            .unwrap();
        let bot = created.bot.expect("created bot");
        assert_eq!(bot.name, "Sentinel");
        assert_eq!(bot.status, "active");
        assert_eq!(bot.memory_note_count, 1);
        assert_eq!(bot.guardrails.len(), 3);
        assert_eq!(created.items.len(), 2);
        assert_eq!(created.items[0].kind, "system_notice");
        assert!(created.items[0].text.contains("Dev Mac"));
        assert_eq!(created.items[1].kind, "assistant_message");
        assert_eq!(created.documents.len(), 2);

        let bot_id = bot.id.clone();

        // 4. Get Bot rejects wrong protocolVersion with bot_conversation_version_mismatch.
        let ver_err = rpc
            .unary::<GetBotRequest, GetBotResponse>(
                METHOD_BOTS_GET,
                &GetBotRequest {
                    bot_id: bot_id.clone(),
                    protocol_version: 99,
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        match ver_err {
            RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, StatusCode::FailedPrecondition as i32);
                assert_eq!(domain_code, DOMAIN_CODE_BOT_CONVERSATION_VERSION_MISMATCH);
            }
            other => panic!("expected FailedPrecondition, got {other:?}"),
        }

        // 5. Get Bot succeeds with protocolVersion = 2.
        let fetched: GetBotResponse = rpc
            .unary(
                METHOD_BOTS_GET,
                &GetBotRequest {
                    bot_id: bot_id.clone(),
                    protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(fetched.protocol_version, BOT_CONVERSATION_PROTOCOL_VERSION);
        assert_eq!(fetched.bot.as_ref().unwrap().id, bot_id);
        assert_eq!(fetched.items.len(), 2);

        // 6. Update Bot (pause -> rename -> resume).
        let paused: UpdateBotResponse = rpc
            .unary(
                METHOD_BOTS_UPDATE,
                &UpdateBotRequest {
                    bot_id: bot_id.clone(),
                    action: "pause".to_owned(),
                    name: String::new(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(paused.bot.as_ref().unwrap().status, "paused");
        assert!(paused.bot.as_ref().unwrap().has_paused_at);

        let renamed: UpdateBotResponse = rpc
            .unary(
                METHOD_BOTS_UPDATE,
                &UpdateBotRequest {
                    bot_id: bot_id.clone(),
                    action: "rename".to_owned(),
                    name: "Guardian".to_owned(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(renamed.bot.as_ref().unwrap().name, "Guardian");

        let resumed: UpdateBotResponse = rpc
            .unary(
                METHOD_BOTS_UPDATE,
                &UpdateBotRequest {
                    bot_id: bot_id.clone(),
                    action: "resume".to_owned(),
                    name: String::new(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(resumed.bot.as_ref().unwrap().status, "active");
        assert!(!resumed.bot.as_ref().unwrap().has_paused_at);

        // 7. Materials get & save update both disk file and memory_note_count.
        let doc_before: GetBotDocumentResponse = rpc
            .unary(
                METHOD_BOTS_GET_DOCUMENT,
                &GetBotDocumentRequest {
                    bot_id: bot_id.clone(),
                    kind: "memory".to_owned(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(doc_before.document.as_ref().unwrap().file_name, "MEMORY.md");
        assert!(
            doc_before
                .document
                .as_ref()
                .unwrap()
                .content
                .contains("Always run pnpm check")
        );

        let saved: SaveBotDocumentResponse = rpc
            .unary(
                METHOD_BOTS_SAVE_DOCUMENT,
                &SaveBotDocumentRequest {
                    bot_id: bot_id.clone(),
                    kind: "memory".to_owned(),
                    content: "# Memory\n\n- Note A\n- Note B\n".to_owned(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(saved.bot.as_ref().unwrap().memory_note_count, 2);
        assert_eq!(
            saved.document.as_ref().unwrap().content,
            "# Memory\n\n- Note A\n- Note B\n"
        );

        // 8. Delete Bot removes both DB row and files, and subsequent get returns bot_not_found.
        let deleted: DeleteBotResponse = rpc
            .unary(
                METHOD_BOTS_DELETE,
                &DeleteBotRequest {
                    bot_id: bot_id.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert!(deleted.deleted);
        assert!(!state_dir.join("bots").join(&bot_id).exists());

        let missing_err = rpc
            .unary::<GetBotRequest, GetBotResponse>(
                METHOD_BOTS_GET,
                &GetBotRequest {
                    bot_id: bot_id.clone(),
                    protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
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
                assert_eq!(domain_code, DOMAIN_CODE_BOT_NOT_FOUND);
            }
            other => panic!("expected NotFound, got {other:?}"),
        }

        // 9. IdleCheck reports idle and Drain cleanly stops the server.
        let idle_raw = rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_IDLE_CHECK,
                Vec::new(),
                Default::default(),
            )
            .await
            .unwrap();
        let idle: RuntimeIdleCheckResponse = serde_json::from_slice(&idle_raw).unwrap();
        assert!(idle.idle);

        let drain_raw = rpc
            .unary_bytes(
                METHOD_RUNTIME_INTERNAL_DRAIN,
                Vec::new(),
                Default::default(),
            )
            .await
            .unwrap();
        let drain: RuntimeDrainResponse = serde_json::from_slice(&drain_raw).unwrap();
        assert!(drain.drained);

        server_task.await.unwrap().unwrap();
        client_session.close("test done");
        let _ = fs::remove_dir_all(&state_dir);
    }
}
