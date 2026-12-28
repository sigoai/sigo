//! Services of the catalog: signing in with a pasted token, and calling the tools they list.

use std::sync::atomic::Ordering;

use serde_json::json;
use sigo_connectors::catalog_ids;
use sigo_connectors::test_support::{FakeCall, FakeService, FakeSignIn, FakeTool, catalog_at};
use sigo_protocol::connectors::v2::{
    ConnectorsService, ExecuteConnectorToolRequest, SetConnectionGrantRequest,
};
use sigo_types::error::codes;
use sigo_types::time::Clock;

use crate::sign_in::sign_in_to;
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
    let fixture = Fixture::new(catalog_at(&[])).await;
    let listed = fixture.list().await;
    let ids: Vec<&str> = listed.catalog.iter().map(|entry| &*entry.id).collect();
    assert_eq!(ids, catalog_ids().collect::<Vec<_>>());
    let github = &listed.catalog[0];
    assert_eq!(github.id, "github");
    assert_eq!(github.server_url, "https://api.githubcopilot.com/mcp/");
    assert_eq!(github.sign_in, ["device_code", "token"]);
    assert!(fixture.max_leases.load(Ordering::SeqCst) >= 1);
}

#[tokio::test]
async fn a_bot_calls_a_read_tool_of_github_after_the_owner_pastes_a_token() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;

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

    let [tool] = &fixture.find(BOT, "list issues").await[..] else {
        panic!("one tool");
    };
    assert_eq!(tool["toolName"], "list_issues");
    assert_eq!(tool["service"], "GitHub");
    assert_eq!(tool["effect"], "read");
    assert_eq!(tool["connectionId"], *connection.id);
    assert_eq!(
        fixture.find("bot_beta", "list issues").await,
        Vec::<serde_json::Value>::new()
    );

    let called = fixture
        .execute(&connection.id, "list_issues", json!({ "repo": "app" }))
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
    let fixture = Fixture::new(catalog).await;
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
    assert_eq!(
        fixture.find_names(BOT, "repository").await,
        ["star_repository"]
    );
    assert_eq!(fixture.find_names(BOT, "list issues").await, [""; 0]);
    let gone = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(gone.code, "unknown_tool");
}

#[tokio::test]
async fn a_bot_without_a_grant_never_reaches_the_service() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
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
    assert_eq!(
        fixture.find(BOT, "issue").await,
        Vec::<serde_json::Value>::new()
    );
    assert_eq!(service.calls().len(), before);
}

#[tokio::test]
async fn a_refused_token_connects_nothing() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    let refused = fixture
        .connect_token(paste_token("github", "someone-elses"))
        .await
        .unwrap_err();
    assert_eq!(refused.domain_code, codes::AUTH_FAILED);
    assert_eq!(fixture.list().await.connections, []);
}

#[tokio::test]
async fn an_expired_sign_in_is_repaired_in_place_and_keeps_every_grant() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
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

/// `Reconnect` keeps the grants, so it must not leave the name of an account that nobody confirmed.
#[tokio::test]
async fn an_account_that_is_not_confirmed_is_not_shown() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    let id = connect_github(&fixture).await;
    let mut request = paste_token("github", "gh-token");
    request.reconnect_connection_id = Some(id.clone());

    // It can say whose account it is, and does not.
    service.set_tools(vec![FakeTool::read("get_me", "").failing("down")]);
    for request in [request.clone(), paste_token("github", "gh-token")] {
        let refused = fixture.connect_token(request).await.unwrap_err();
        assert_eq!(refused.domain_code, codes::SIGN_IN_FAILED);
        assert!(refused.message.contains("Try again"), "{}", refused.message);
    }
    let kept = fixture.list().await.connections.remove(0);
    assert_eq!(kept.external_account_label, "octocat");

    // It has no way to say it any more.
    service.set_tools(vec![FakeTool::read("list_issues", "ok")]);
    let connected = fixture.connect_token(request).await.unwrap();
    let connection = connected.connection.unwrap();
    assert_eq!(connection.id, id);
    assert_eq!(connection.external_account_label, "");
    assert_eq!(connection.external_account_id, "");
    assert_eq!(connection.display_name, "GitHub");
}

#[tokio::test]
async fn linear_says_whose_account_it_is_inside_the_user() {
    let user = json!({ "user": { "id": "u-1", "name": "Ada" } });
    let tools = (1..150)
        .map(|n| FakeTool::read(&format!("tool_{n}"), "ok"))
        .chain([FakeTool::read("GetCurrentUser", user.to_string())])
        .collect();
    let service = FakeService::start(tools).await;
    service.list_in_pages_of(60);
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;
    let connected = fixture
        .connect_token(paste_token("linear", "lin-token"))
        .await
        .unwrap()
        .connection
        .unwrap();
    assert_eq!(connected.external_account_label, "Ada");
    assert_eq!(connected.external_account_id, "linear:u-1");
    assert!(
        fixture
            .search(BOT, "runs")
            .await
            .starts_with("150 tools match")
    );
}

/// The shapes that the services answered on 2026-12-26, with made-up values.
#[tokio::test]
async fn a_signed_in_service_says_whose_account_it_is() {
    for (id, tool, account) in [
        (
            "sentry",
            FakeTool::read(
                "whoami",
                json!({ "user": { "id": "42", "name": "Ada", "email": "ada@example.com" } })
                    .to_string(),
            ),
            ("sentry:42", "Ada"),
        ),
        (
            "notion",
            FakeTool::read(
                "notion-get-self",
                json!({
                    "workspace": { "id": "w-1", "name": "Payments wiki" },
                    "user": { "id": "u-1", "name": "Ada" }
                })
                .to_string(),
            ),
            ("notion:w-1", "Payments wiki"),
        ),
        (
            "vercel",
            FakeTool::read(
                "get_auth_user",
                json!({ "result": { "user": { "id": "v-1", "username": "ada" } } }).to_string(),
            )
            .with_null_structure(),
            ("vercel:v-1", "ada"),
        ),
        (
            "cloudflare",
            FakeTool::read(
                "whoami",
                json!({ "id": "c-1", "email": "ada@example.com" }).to_string(),
            ),
            ("cloudflare:c-1", "ada@example.com"),
        ),
    ] {
        let service = FakeService::start(vec![tool]).await;
        service.offer_sign_in(FakeSignIn::registering());
        let fixture = Fixture::new(catalog_at(&[(id, &service)])).await;
        let connection = sign_in_to(&fixture, &service, id, None).await;
        assert_eq!(
            (
                &*connection.external_account_id,
                &*connection.external_account_label
            ),
            account
        );
    }
}

/// Cloudflare does not mark its lookups as read-only, and `execute` can change anything.
#[tokio::test]
async fn cloudflare_looks_things_up_without_a_question_and_asks_before_it_executes() {
    let service = FakeService::start(vec![
        FakeTool::write("docs", "Workers KV"),
        FakeTool::write("search", "GET /zones"),
        FakeTool::write("execute", "done"),
    ])
    .await;
    service.offer_sign_in(FakeSignIn::registering());
    let fixture = Fixture::new(catalog_at(&[("cloudflare", &service)])).await;
    let id = sign_in_to(&fixture, &service, "cloudflare", None).await.id;
    for tool in ["docs", "search"] {
        assert!(fixture.execute(&id, tool, json!({})).await.ok, "{tool}");
    }
    let asked = fixture.execute(&id, "execute", json!({})).await;
    assert_eq!(asked.code, "external_send");
}
