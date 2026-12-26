//! Structured concurrency integration tests for `sigo-runtime` cancellation token hierarchy
//! (`runtime_token -> {active_turns_token, run_supervisor_token, snapshot_publisher_token}`)
//! and `TaskTracker` shutdown draining (ADR-0082 section 4, SIGO-1010).

use std::fs;
use std::time::Duration;

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::runtime::v1::{
    BotEventsRequest, DrainRequest, RuntimeInternalServiceClient, WakeRequest, WakeSource,
};
use sigo_rpc::{RpcCallOptions, RpcClient};
use sigo_runtime::{RuntimeHostConfig, RuntimeLifecycle, serve_runtime_unix_stream_with_lifecycle};
use tokio::net::UnixStream;
use uuid::Uuid;

#[test]
fn runtime_token_hierarchy_cascades_to_all_three_subsystems() {
    let lifecycle = RuntimeLifecycle::new();
    assert!(!lifecycle.runtime_token.is_cancelled());
    assert!(!lifecycle.active_turns_token.is_cancelled());
    assert!(!lifecycle.run_supervisor_token.is_cancelled());
    assert!(!lifecycle.snapshot_publisher_token.is_cancelled());

    // Cancelling one child subsystem token leaves siblings and root intact.
    let isolated = RuntimeLifecycle::new();
    isolated.active_turns_token.cancel();
    assert!(isolated.active_turns_token.is_cancelled());
    assert!(!isolated.runtime_token.is_cancelled());
    assert!(!isolated.run_supervisor_token.is_cancelled());
    assert!(!isolated.snapshot_publisher_token.is_cancelled());

    // Cancelling the root runtime_token cascades to all three subsystem tokens.
    lifecycle.runtime_token.cancel();
    assert!(lifecycle.active_turns_token.is_cancelled());
    assert!(lifecycle.run_supervisor_token.is_cancelled());
    assert!(lifecycle.snapshot_publisher_token.is_cancelled());
}

#[tokio::test]
async fn runtime_clean_drain_cancels_hierarchy_and_leaves_zero_tracked_tasks() {
    let state_dir = std::env::temp_dir().join(format!("sigo-runtime-drain-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&state_dir).unwrap();

    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let lifecycle = RuntimeLifecycle::new();
    let server_task = tokio::spawn(serve_runtime_unix_stream_with_lifecycle(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-runtime-drain".parse().unwrap(),
            environment_name: Some("Drain Test".to_owned()),
        },
        lifecycle.clone(),
    ));

    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = RpcClient::new(client_session.clone());
    let internal = RuntimeInternalServiceClient::new(rpc);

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
    assert!(!lifecycle.tracker.is_empty());

    // Hold a long-lived server-streaming BotEvents RPC open across Drain.
    let _bot_events = internal
        .bot_events(&BotEventsRequest {}, RpcCallOptions::default())
        .await
        .unwrap();

    let drain = internal
        .drain(&DrainRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(drain.drained);

    tokio::time::timeout(Duration::from_secs(5), server_task)
        .await
        .expect("runtime server must exit after Drain")
        .unwrap()
        .unwrap();

    assert!(lifecycle.runtime_token.is_cancelled());
    assert!(lifecycle.active_turns_token.is_cancelled());
    assert!(lifecycle.run_supervisor_token.is_cancelled());
    assert!(lifecycle.snapshot_publisher_token.is_cancelled());
    assert!(lifecycle.tracker.is_closed());
    assert!(
        lifecycle.tracker.is_empty(),
        "runtime tracker must have zero lingering tasks after Drain, found {}",
        lifecycle.tracker.len()
    );

    client_session.close("test done");
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn cancelling_runtime_root_token_drains_server_with_zero_lingering_tasks() {
    let state_dir = std::env::temp_dir().join(format!("sigo-runtime-cancel-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&state_dir).unwrap();

    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let lifecycle = RuntimeLifecycle::new();
    let server_task = tokio::spawn(serve_runtime_unix_stream_with_lifecycle(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-runtime-cancel".parse().unwrap(),
            environment_name: None,
        },
        lifecycle.clone(),
    ));

    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = RpcClient::new(client_session.clone());
    let internal = RuntimeInternalServiceClient::new(rpc);

    let _bot_events = internal
        .bot_events(&BotEventsRequest {}, RpcCallOptions::default())
        .await
        .unwrap();

    lifecycle.runtime_token.cancel();

    tokio::time::timeout(Duration::from_secs(5), server_task)
        .await
        .expect("runtime server must exit promptly on runtime_token cancellation")
        .unwrap()
        .unwrap();

    assert!(lifecycle.active_turns_token.is_cancelled());
    assert!(lifecycle.run_supervisor_token.is_cancelled());
    assert!(lifecycle.snapshot_publisher_token.is_cancelled());
    assert!(lifecycle.tracker.is_closed());
    assert!(lifecycle.tracker.is_empty());

    client_session.close("test done");
    let _ = fs::remove_dir_all(&state_dir);
}
