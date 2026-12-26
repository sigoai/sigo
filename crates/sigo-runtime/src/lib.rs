//! On-demand Sigo Runtime host library (ADR-0068, ADR-0072, ADR-0081).
//!
//! Thin process assembly shell: wires the `sigo-bots` aggregate and the four capability crates
//! over a private inherited Unix socketpair.

mod attempt_terminals;
mod domain_ports;
mod internal_runtime;
mod namespace;
mod rpc_auth;
mod runtime_ports;
mod server;
mod state_publisher;
mod wake;

pub use internal_runtime::run_internal_runtime;
pub use namespace::rehearse_bots_store;
#[cfg(unix)]
pub use server::serve_runtime_inherited_fd;
pub use server::{
    RuntimeHostConfig, RuntimeHostError, RuntimeLifecycle, serve_runtime_unix_stream,
    serve_runtime_unix_stream_with_lifecycle,
};

/// Aggregated copy-rehearsed schema plans for the tables owned inside `bots.sqlite`.
pub fn schema_plans() -> Vec<sigo_store::SchemaPlan> {
    vec![
        sigo_bots::schema_plan(),
        sigo_model_access::schema_plan(),
        sigo_connectors::schema_plan(),
        sigo_routines::schema_plan(),
        sigo_skills::schema_plan(),
        sigo_tasks::schema_plan(),
    ]
}

/// When `bots.sqlite` last changed. Every commit writes the WAL or the database file; the `-shm`
/// index is left out because reading alone can touch it.
pub(crate) fn store_modified(state_dir: &std::path::Path) -> Option<std::time::SystemTime> {
    ["bots.sqlite", "bots.sqlite-wal"]
        .into_iter()
        .filter_map(|name| {
            std::fs::metadata(state_dir.join(name))
                .ok()?
                .modified()
                .ok()
        })
        .max()
}

/// Degraded capabilities behind `bots.sqlite` for Host daemon `SupervisionRegistry` probes:
/// namespaces with migration drift, and connectors that need attention.
pub fn degraded_capabilities(
    state_dir: &std::path::Path,
) -> Vec<sigo_protocol::environment::v1::DegradedCapability> {
    let mut degraded = namespace::drifted_capabilities(state_dir);
    degraded.extend(connector_degradations(state_dir));
    degraded
}

/// Connector degradations: reads the fresh `runtime-state.pb` snapshot when available and
/// otherwise inspects the Runtime store directly.
fn connector_degradations(
    state_dir: &std::path::Path,
) -> Vec<sigo_protocol::environment::v1::DegradedCapability> {
    use sigo_protocol::environment::v1::{DegradedCapability, DegradedCapabilityCode};

    let snapshot_path = sigo_protocol::runtime_state::runtime_state_path(state_dir);
    let snapshot = sigo_protocol::runtime_state::read_runtime_state(state_dir)
        .ok()
        .flatten();
    let snapshot_time = std::fs::metadata(&snapshot_path).and_then(|meta| meta.modified());
    let snapshot_is_fresh = match (snapshot_time, store_modified(state_dir)) {
        (Ok(snapshot), Some(store)) => snapshot >= store,
        (Ok(_), None) => true,
        _ => false,
    };
    if let Some(snapshot) = snapshot.filter(|_| snapshot_is_fresh) {
        return snapshot
            .degraded_connectors
            .into_iter()
            .map(|item| DegradedCapability {
                module: format!("connector:{}", item.connection_id),
                code: DegradedCapabilityCode::CredentialUnavailable as i32,
                message: item.message,
                recovery_action: item.recovery_action,
            })
            .collect();
    }
    sigo_connectors::ConnectorsServiceState::inspect_connector_degradations(state_dir)
        .into_iter()
        .map(|item| DegradedCapability {
            module: format!("connector:{}", item.connection_id),
            code: DegradedCapabilityCode::CredentialUnavailable as i32,
            message: item.message,
            recovery_action: item.recovery_action,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::fs;

    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::bots::v1::{
        BotAvatar, BotImports, BotsServiceClient, CreateBotRequest, DeleteBotRequest,
        GetBotDocumentRequest, GetBotRequest, ListBotsRequest, SaveBotDocumentRequest,
        UpdateBotRequest,
    };
    use sigo_protocol::runtime::v1::{
        DrainRequest, IdleCheckRequest, RuntimeInternalServiceClient, WakeRequest, WakeSource,
    };
    use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, StatusCode};
    use sigo_types::error::codes;
    use tokio::net::UnixStream;
    use uuid::Uuid;

    use super::*;

    #[test]
    fn a_change_made_while_the_snapshot_is_computed_is_reported() {
        let state_dir = std::env::temp_dir().join(format!("sigo-runtime-race-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&state_dir).unwrap();
        let db_path = state_dir.join("bots.sqlite");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE conn_connections (
                id TEXT PRIMARY KEY, environment_id TEXT, connector_id TEXT, display_name TEXT,
                status TEXT, last_error TEXT, key_version INTEGER, wrapped_dek TEXT, dek_iv TEXT,
                dek_tag TEXT, secret_ciphertext TEXT, secret_iv TEXT, secret_tag TEXT
             );
             INSERT INTO conn_connections (id, environment_id, connector_id, display_name, status)
             VALUES ('conn-1', 'env', 'github', 'GitHub', 'connected');",
        )
        .unwrap();
        // File times can be as coarse as a scheduler tick: keep the first write clearly older.
        fs::File::options()
            .write(true)
            .open(&db_path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(60))
            .unwrap();

        // The publisher reads a healthy store, the store changes, then the snapshot lands on disk.
        let as_of = store_modified(&state_dir);
        let snapshot = sigo_protocol::runtime::v1::RuntimeStateSnapshot {
            has_configured_work: true,
            ..Default::default()
        };
        conn.execute("UPDATE conn_connections SET status = 'reauth_required'", [])
            .unwrap();
        sigo_protocol::runtime_state::write_runtime_state(&state_dir, &snapshot, as_of).unwrap();

        let modules: Vec<String> = connector_degradations(&state_dir)
            .into_iter()
            .map(|item| item.module)
            .collect();
        assert_eq!(modules, ["connector:conn-1"]);
        drop(conn);
        let _ = fs::remove_dir_all(&state_dir);
    }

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
        let internal = RuntimeInternalServiceClient::new(rpc.clone());
        let bots = BotsServiceClient::new(rpc);

        // 1. Wake check succeeds.
        let wake = internal
            .wake(
                &WakeRequest {
                    source: WakeSource::Request as i32,
                    detail: None,
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(wake.accepted);
        assert_eq!(wake.active_leases, 0);

        // 2. Empty list initially.
        let initial = bots
            .list_bots(&ListBotsRequest {}, RpcCallOptions::default())
            .await
            .unwrap();
        assert_eq!(initial.environment_id, "env-local-test");
        assert_eq!(
            initial.bots,
            Vec::<sigo_protocol::bots::v1::BotSummary>::new()
        );

        // 3. Create Bot with custom imported MEMORY.md.
        let created = bots
            .create_bot(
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
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        let bot = created.bot.expect("created bot");
        assert_eq!(bot.name, "Sentinel");
        assert_eq!(bot.status, "active");
        assert_eq!(bot.memory_note_count, 1);
        assert_eq!(bot.guardrails.len(), 2);
        assert_eq!(created.items.len(), 2);
        assert_eq!(created.items[0].kind, "system_notice");
        assert!(created.items[0].text.contains("Dev Mac"));
        assert_eq!(created.items[1].kind, "assistant_message");
        assert_eq!(created.documents.len(), 2);

        let bot_id = bot.id.clone();

        // 4. Get Bot rejects wrong protocolVersion with bot_conversation_version_mismatch.
        let ver_err = bots
            .get_bot(
                &GetBotRequest {
                    bot_id: bot_id.clone(),
                    protocol_version: 99,
                },
                RpcCallOptions::default(),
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
                assert_eq!(domain_code, codes::BOT_CONVERSATION_VERSION_MISMATCH);
            }
            other => panic!("expected FailedPrecondition, got {other:?}"),
        }

        // 5. Get Bot succeeds with protocolVersion = 3.
        let fetched = bots
            .get_bot(
                &GetBotRequest {
                    bot_id: bot_id.clone(),
                    protocol_version: 3,
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(fetched.protocol_version, 3);
        assert_eq!(fetched.bot.as_ref().unwrap().id, bot_id);
        assert_eq!(fetched.items.len(), 2);

        // 6. Update Bot (pause -> rename -> resume).
        let paused = bots
            .update_bot(
                &UpdateBotRequest {
                    bot_id: bot_id.clone(),
                    action: "pause".to_owned(),
                    name: String::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(paused.bot.as_ref().unwrap().status, "paused");
        assert!(paused.bot.as_ref().unwrap().has_paused_at);

        let renamed = bots
            .update_bot(
                &UpdateBotRequest {
                    bot_id: bot_id.clone(),
                    action: "rename".to_owned(),
                    name: "Guardian".to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(renamed.bot.as_ref().unwrap().name, "Guardian");

        let resumed = bots
            .update_bot(
                &UpdateBotRequest {
                    bot_id: bot_id.clone(),
                    action: "resume".to_owned(),
                    name: String::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(resumed.bot.as_ref().unwrap().status, "active");
        assert!(!resumed.bot.as_ref().unwrap().has_paused_at);

        // 7. Materials get & save update both disk file and memory_note_count.
        let doc_before = bots
            .get_bot_document(
                &GetBotDocumentRequest {
                    bot_id: bot_id.clone(),
                    kind: "memory".to_owned(),
                },
                RpcCallOptions::default(),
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

        let saved = bots
            .save_bot_document(
                &SaveBotDocumentRequest {
                    bot_id: bot_id.clone(),
                    kind: "memory".to_owned(),
                    content: "# Memory\n\n- Note A\n- Note B\n".to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(saved.bot.as_ref().unwrap().memory_note_count, 2);
        assert_eq!(
            saved.document.as_ref().unwrap().content,
            "# Memory\n\n- Note A\n- Note B\n"
        );

        // 8. Delete Bot removes both DB row and files, and subsequent get returns bot_not_found.
        let deleted = bots
            .delete_bot(
                &DeleteBotRequest {
                    bot_id: bot_id.clone(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(deleted.deleted);
        assert!(!state_dir.join("bots").join(&bot_id).exists());

        let missing_err = bots
            .get_bot(
                &GetBotRequest {
                    bot_id: bot_id.clone(),
                    protocol_version: 3,
                },
                RpcCallOptions::default(),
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
                assert_eq!(domain_code, codes::BOT_NOT_FOUND);
            }
            other => panic!("expected NotFound, got {other:?}"),
        }

        // 9. IdleCheck reports idle and Drain cleanly stops the server.
        let idle = internal
            .idle_check(&IdleCheckRequest {}, RpcCallOptions::default())
            .await
            .unwrap();
        assert!(idle.idle);

        let drain = internal
            .drain(&DrainRequest {}, RpcCallOptions::default())
            .await
            .unwrap();
        assert!(drain.drained);

        server_task.await.unwrap().unwrap();
        client_session.close("test done");
        let _ = fs::remove_dir_all(&state_dir);
    }
}
