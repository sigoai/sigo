//! Services of the catalog: signing in with a pasted token, and calling the tools they list.

use std::sync::atomic::Ordering;

use serde_json::json;
use sigo_connectors::test_support::{FakeCall, FakeService, FakeTool, catalog_at};
use sigo_protocol::connectors::v2::{
    CompleteConnectorOAuthRequest, ConnectorsService, DisconnectConnectorRequest,
    ExecuteConnectorToolRequest, SetConnectionGrantRequest, StartConnectorOAuthRequest,
};
use sigo_rpc::StatusCode;
use sigo_types::error::codes;
use sigo_types::time::Clock;

use crate::support::{BOT, Fixture, TestAuthorizer, TestCaller, paste_token};

fn account(id: u32, login: &str) -> FakeTool {
    FakeTool::read("get_me", json!({ "id": id, "login": login }).to_string())
}

/// A GitHub whose token `gh-token` belongs to octocat.
async fn github() -> FakeService {
    let service = FakeService::start(vec![
        account(707, "octocat"),
        FakeTool::read("list_issues", "#42 Rust connectors ready"),
        FakeTool::write("create_issue", "#43"),
    ])
    .await;
    service.accept_only(&["gh-token"]);
    service
}

async fn connect_github(fixture: &Fixture) -> String {
    let connected = fixture
        .connect_token(paste_token("github", "gh-token"))
        .await
        .unwrap();
    connected.connection.unwrap().id
}

#[tokio::test]
async fn the_catalog_lists_the_services_that_ship_with_this_release() {
    let fixture = Fixture::new(catalog_at(&[]));
    let listed = fixture.list().await;
    let entries: Vec<(&str, &str, &[String])> = listed
        .catalog
        .iter()
        .map(|entry| (&*entry.id, &*entry.server_url, &*entry.sign_in))
        .collect();
    assert_eq!(
        entries,
        [
            (
                "github",
                "https://api.githubcopilot.com/mcp/",
                &["token".to_owned()][..]
            ),
            (
                "linear",
                "https://mcp.linear.app/mcp",
                &["oauth".to_owned(), "token".to_owned()][..]
            ),
        ]
    );
    assert!(fixture.max_leases.load(Ordering::SeqCst) >= 1);
}

#[tokio::test]
async fn a_bot_calls_a_read_tool_of_github_after_the_owner_pastes_a_token() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)]));

    let connected = fixture
        .connect_token(paste_token("github", " gh-token "))
        .await
        .unwrap();
    let connection = connected.connection.unwrap();
    assert_eq!(connection.status, "active");
    assert_eq!(connection.kind, "catalog");
    assert_eq!(connection.updated_at, fixture.clock.now().0);
    assert_eq!(connection.display_name, "GitHub (octocat)");
    assert_eq!(connection.external_account_label, "octocat");
    assert_eq!(connected.grant.unwrap().level, "write");
    assert!(!format!("{:?}", fixture.list().await).contains("gh-token"));

    let tools = fixture.tools(BOT);
    let tool = tools
        .iter()
        .find(|tool| tool.name == "github_list_issues")
        .unwrap();
    assert_eq!(tool.effect, "read");
    assert_eq!(tool.connection_id, connection.id);
    assert!(tool.description.contains("<untrusted_content"));
    assert!(fixture.tools("bot_beta").is_empty());

    let called = fixture
        .execute(
            &tool.connection_id,
            &tool.remote_tool_name,
            json!({ "repo": "app" }),
        )
        .await;
    assert!(called.ok, "{called:?}");
    assert!(called.tainted);
    assert!(called.text.contains("<untrusted_content"));
    assert!(called.text.contains("#42 Rust connectors ready"));
    assert_eq!(
        service.calls().last(),
        Some(&FakeCall {
            token: Some("gh-token".to_owned()),
            tool: "list_issues".to_owned(),
            args: json!({ "repo": "app" }),
        })
    );
}

#[tokio::test]
async fn a_tool_that_the_catalog_does_not_name_asks_before_it_writes() {
    let service = github().await;
    let mut catalog = catalog_at(&[("github", &service)]);
    catalog[0].own_write_tools = &["star_repository"];
    let fixture = Fixture::new(catalog);
    let id = connect_github(&fixture).await;
    service.set_tools(vec![
        FakeTool::write("create_issue", "#43"),
        FakeTool::write("star_repository", "starred"),
    ]);

    let asked = fixture.execute(&id, "create_issue", json!({})).await;
    assert_eq!(
        (asked.outcome.as_str(), asked.code.as_str()),
        ("park_for_decision", "external_send")
    );
    let own = fixture.execute(&id, "star_repository", json!({})).await;
    assert!(own.ok, "{own:?}");
    let tainted = fixture
        .execute_request(ExecuteConnectorToolRequest {
            bot_id: BOT.to_owned(),
            connection_id: id.clone(),
            tool_name: "star_repository".to_owned(),
            tainted: Some(true),
            ..Default::default()
        })
        .await;
    assert_eq!(tainted.code, "tainted_write");

    // The tools follow the server without a review.
    let names: Vec<String> = fixture.tools(BOT).into_iter().map(|t| t.name).collect();
    assert_eq!(names, ["github_create_issue", "github_star_repository"]);
    let gone = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(gone.code, "unknown_tool");
}

#[tokio::test]
async fn a_bot_without_a_grant_never_reaches_the_service() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)]));
    let id = connect_github(&fixture).await;
    let before = service.calls().len();
    let set = |level: &str| SetConnectionGrantRequest {
        bot_id: BOT.to_owned(),
        connection_id: id.clone(),
        level: level.to_owned(),
    };

    for (level, code) in [("read", "grant_read_only"), ("off", "grant_off")] {
        ConnectorsService::<TestAuthorizer>::set_connection_grant(
            &fixture.rpc,
            TestCaller,
            set(level),
        )
        .await
        .unwrap();
        let refused = fixture.execute(&id, "create_issue", json!({})).await;
        assert_eq!(
            (refused.outcome.as_str(), refused.code.as_str()),
            ("denied", code)
        );
    }
    assert!(fixture.tools(BOT).is_empty());
    assert_eq!(service.calls().len(), before);
}

#[tokio::test]
async fn a_refused_token_connects_nothing() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)]));
    let refused = fixture
        .connect_token(paste_token("github", "someone-elses"))
        .await
        .unwrap_err();
    assert_eq!(refused.domain_code, codes::AUTH_FAILED);
    assert!(fixture.list().await.connections.is_empty());
}

#[tokio::test]
async fn an_expired_sign_in_is_repaired_in_place_and_keeps_every_grant() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)]));
    let id = connect_github(&fixture).await;
    ConnectorsService::<TestAuthorizer>::set_connection_grant(
        &fixture.rpc,
        TestCaller,
        SetConnectionGrantRequest {
            bot_id: BOT.to_owned(),
            connection_id: id.clone(),
            level: "read".to_owned(),
        },
    )
    .await
    .unwrap();

    service.accept_only(&["new-token", "other-token"]);
    let expired = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(expired.code, "connection_reauth_required");
    assert_eq!(
        fixture.list().await.connections[0].status,
        "reauth_required"
    );

    let reconnect = |token: &str| {
        let mut request = paste_token("github", token);
        request.reconnect_connection_id = Some(id.clone());
        request
    };
    // Another account would get the grants that were given for this one.
    service.set_tools(vec![account(9, "hubot")]);
    let other = fixture
        .connect_token(reconnect("other-token"))
        .await
        .unwrap_err();
    assert_eq!(other.domain_code, codes::ACCOUNT_MISMATCH);
    assert!(other.message.contains("octocat"), "{}", other.message);

    service.set_tools(vec![
        account(707, "octocat"),
        FakeTool::read("list_issues", "back"),
    ]);
    let repaired = fixture.connect_token(reconnect("new-token")).await.unwrap();
    assert_eq!(repaired.connection.unwrap().id, id);
    assert_eq!(repaired.grant.unwrap().level, "read");
    assert_eq!(fixture.list().await.connections.len(), 1);
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
}

#[tokio::test]
async fn linear_connects_without_saying_whose_account_it_is() {
    let tools = (0..150)
        .map(|n| FakeTool::read(&format!("tool_{n}"), "ok"))
        .collect();
    let service = FakeService::start(tools).await;
    service.list_in_pages_of(60);
    let fixture = Fixture::new(catalog_at(&[("linear", &service)]));
    let connected = fixture
        .connect_token(paste_token("linear", "lin-token"))
        .await
        .unwrap()
        .connection
        .unwrap();
    assert_eq!(connected.display_name, "Linear");
    assert_eq!(connected.external_account_label, "");
    assert_eq!(fixture.tools(BOT).len(), 150);
}

#[tokio::test]
async fn an_oauth_sign_in_says_to_paste_a_token_for_now() {
    let fixture = Fixture::new(catalog_at(&[]));
    let refused = ConnectorsService::<TestAuthorizer>::start_connector_o_auth(
        &fixture.rpc,
        TestCaller,
        StartConnectorOAuthRequest {
            connector_id: "linear".to_owned(),
            return_to: "https://app.example/oauth/callback".to_owned(),
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(refused.status, StatusCode::FailedPrecondition as i32);
    assert!(refused.message.contains("Paste an API token"));

    let unknown = ConnectorsService::<TestAuthorizer>::complete_connector_o_auth(
        &fixture.rpc,
        TestCaller,
        CompleteConnectorOAuthRequest {
            state: "a-state-nobody-started".to_owned(),
            code: "code".to_owned(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(unknown.domain_code, codes::INVALID_OAUTH_STATE);
}

#[tokio::test]
async fn a_disconnected_service_runs_nothing() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)]));
    let id = connect_github(&fixture).await;
    let disconnected = ConnectorsService::<TestAuthorizer>::disconnect_connector(
        &fixture.rpc,
        TestCaller,
        DisconnectConnectorRequest {
            connection_id: id.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(disconnected.connection.unwrap().status, "disconnected");
    let refused = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(refused.code, "connection_not_active");
    assert!(fixture.tools(BOT).is_empty());
}
