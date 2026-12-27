//! `SIGKILL` of the real Runtime process while it refreshes a connector sign-in (ADR-0110, SIGO-1359).
//! After the restart the connection works, or it says that the owner has to sign in again.

#![cfg(unix)]

use std::time::Duration;

use serde_json::json;
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_connectors::test_support::{FakeOutage, FakeService, FakeSignIn, FakeTool};
use sigo_protocol::connectors::v2::{
    CompleteConnectorOAuthRequest, CompleteConnectorOAuthResponse, ExecuteConnectorToolRequest,
    ExecuteConnectorToolResponse, ListConnectorsRequest, ListConnectorsResponse,
    StartConnectorOAuthRequest, StartConnectorOAuthResponse, connectors_service,
};
use sigo_rpc::RpcCallOptions;
use sigo_store::ensure_private_dir;

use crate::bot_durable_turns_sigkill::{sigkill_pid, wait_for_runtime_exit};
use crate::connectors_mcp::{SpawnedDaemon, runtime_child_pids, temp_dir};

/// Kills the Runtime while the token endpoint is in `outage`, then calls the tool again. Returns that
/// answer and the status of the connection.
async fn killed_during_a_refresh(outage: FakeOutage) -> (ExecuteConnectorToolResponse, String) {
    let root = temp_dir("sigo-conn-kill");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let service = FakeService::start(vec![FakeTool::read("list_issues", "PAY-7 is open")]).await;
    service.offer_sign_in(FakeSignIn::registering());
    let servers = json!({ "linear": service.url() }).to_string();
    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &[
            ("SIGO_RUNTIME_IDLE_MS", "30000"),
            ("SIGO_TEST_MODE", "1"),
            ("SIGO_CONNECTOR_SERVER_URLS", &servers),
        ],
    );
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let rpc = client.rpc();

    let started: StartConnectorOAuthResponse = rpc
        .unary(
            connectors_service::methods::START_CONNECTOR_O_AUTH,
            &StartConnectorOAuthRequest {
                connector_id: "linear".to_owned(),
                bot_id: Some("bot_killed".to_owned()),
                return_to: "https://app.example/oauth/callback".to_owned(),
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let back = service.allow(&started.authorize_url);
    let done: CompleteConnectorOAuthResponse = rpc
        .unary(
            connectors_service::methods::COMPLETE_CONNECTOR_O_AUTH,
            &CompleteConnectorOAuthRequest {
                state: back.state,
                code: back.code,
                error: None,
                issuer: Some(back.issuer),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let call = ExecuteConnectorToolRequest {
        bot_id: "bot_killed".to_owned(),
        connection_id: done.connection.unwrap().id,
        tool_name: "list_issues".to_owned(),
        args_json: "{}".to_owned(),
        tainted: Some(false),
        guardrail_approved: Some(false),
    };
    let execute = async || {
        rpc.unary(
            connectors_service::methods::EXECUTE_CONNECTOR_TOOL,
            &call,
            RpcCallOptions::default(),
        )
        .await
    };

    service.end_access_tokens();
    service.break_token_endpoint(Some(outage));
    let kill = async {
        while service.refreshes().is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let [runtime] = runtime_child_pids(daemon.pid)[..] else {
            panic!("one Runtime");
        };
        sigkill_pid(runtime);
        wait_for_runtime_exit(runtime).await;
    };
    let (interrupted, ()) = tokio::join!(execute(), kill);
    interrupted.unwrap_err();

    service.break_token_endpoint(None);
    let answer: ExecuteConnectorToolResponse = execute().await.unwrap();
    let listed: ListConnectorsResponse = rpc
        .unary(
            connectors_service::methods::LIST_CONNECTORS,
            &ListConnectorsRequest { bot_id: None },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    daemon.stop();
    let _ = std::fs::remove_dir_all(&root);
    (answer, listed.connections[0].status.clone())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_runtime_killed_before_the_service_refreshed_refreshes_again() {
    let (answer, status) = killed_during_a_refresh(FakeOutage::Hanging).await;
    assert!(answer.ok, "{answer:?}");
    assert_eq!(status, "active");
}

/// The service ended the old refresh token, and nobody holds the new one.
#[tokio::test(flavor = "multi_thread")]
async fn a_runtime_killed_before_it_saved_the_new_token_asks_for_a_sign_in() {
    let (answer, status) = killed_during_a_refresh(FakeOutage::HangingAnswer).await;
    assert_eq!(answer.code, "connection_reauth_required", "{answer:?}");
    assert_eq!(status, "reauth_required");
}
