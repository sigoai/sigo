//! Adding a server by its address: how it signs in, the first review, the places of the plan, and
//! what the owner reads when it does not work.

use serde_json::json;
use sigo_connectors::test_support::{FakeGuard, FakeService, FakeSignIn, FakeTool, catalog_at};
use sigo_protocol::connectors::v2::add_mcp_server_request::SignIn;
use sigo_protocol::connectors::v2::add_mcp_server_response::Outcome;
use sigo_protocol::connectors::v2::{
    CompleteConnectorOAuthRequest, ConnectionView, ConnectorsService, ExecuteConnectorToolRequest,
    McpDiscoverSignIn, McpNoSignIn, McpTokenSignIn, StartConnectorOAuthResponse,
};
use sigo_rpc::Trailer;
use sigo_types::error::codes;

use crate::support::{BOT, Fixture, TestAuthorizer, TestCaller, added, paste_token};

fn discover() -> SignIn {
    SignIn::Discover(McpDiscoverSignIn {
        return_to: "https://app.example/oauth/callback".to_owned(),
    })
}

fn token(token: &str) -> SignIn {
    SignIn::Token(McpTokenSignIn {
        token: token.to_owned(),
    })
}

const NOBODY: SignIn = SignIn::None(McpNoSignIn {});

async fn wiki() -> FakeService {
    FakeService::start(vec![
        FakeTool::read("search_pages", "Payments runbook"),
        FakeTool::write("delete_page", "deleted"),
    ])
    .await
}

async fn page(fixture: &Fixture, service: &FakeService) -> StartConnectorOAuthResponse {
    match fixture
        .ask_to_add(service.url(), discover())
        .await
        .unwrap()
        .outcome
    {
        Some(Outcome::SignIn(started)) => started,
        other => panic!("no page: {other:?}"),
    }
}

/// The owner allows Sigo on the page of the server.
async fn come_back(
    fixture: &Fixture,
    service: &FakeService,
    started: &StartConnectorOAuthResponse,
) -> Result<ConnectionView, Trailer> {
    let back = service.allow(&started.authorize_url);
    ConnectorsService::<TestAuthorizer>::complete_connector_o_auth(
        &fixture.rpc,
        TestCaller,
        CompleteConnectorOAuthRequest {
            state: back.state,
            code: back.code,
            error: None,
            issuer: Some(back.issuer),
        },
    )
    .await
    .map(|done| done.connection.unwrap())
}

#[tokio::test]
async fn a_server_that_says_how_to_sign_in_is_used_only_after_the_review() {
    let service = wiki().await;
    service.offer_sign_in(FakeSignIn::registering());
    let fixture = Fixture::new(catalog_at(&[])).await;

    let started = page(&fixture, &service).await;
    assert_eq!(fixture.list().await.connections, []);
    let connection = come_back(&fixture, &service, &started).await.unwrap();
    assert_eq!(connection.kind, "owner_added");
    assert_eq!(connection.display_name, "Fake MCP");
    assert_eq!(connection.status, "unreviewed");
    let manifest = connection.mcp_manifest.as_ref().unwrap();
    assert_eq!(manifest.approved_at, 0);
    let kinds: Vec<_> = manifest
        .tools
        .iter()
        .map(|tool| (tool.name.as_str(), tool.drift_kind.as_deref()))
        .collect();
    assert_eq!(
        kinds,
        [
            ("delete_page", Some("added")),
            ("search_pages", Some("added"))
        ]
    );

    // Not even with an approval of the call itself.
    assert_eq!(fixture.find(BOT, "page").await.len(), 0);
    let early = fixture
        .execute_request(ExecuteConnectorToolRequest {
            bot_id: BOT.to_owned(),
            connection_id: connection.id.clone(),
            tool_name: "search_pages".to_owned(),
            guardrail_approved: Some(true),
            ..Default::default()
        })
        .await;
    assert_eq!(
        (early.outcome.as_str(), early.code.as_str()),
        ("denied", "connection_not_active")
    );
    assert_eq!(service.calls(), []);

    fixture.allow_tools(&connection).await;
    assert_eq!(fixture.list().await.connections[0].status, "active");
    for tool in ["search_pages", "delete_page"] {
        for _ in 0..2 {
            let asked = fixture.execute(&connection.id, tool, json!({})).await;
            assert_eq!(asked.outcome, "park_for_decision", "{tool}");
        }
    }
    let read = fixture
        .execute_request(ExecuteConnectorToolRequest {
            bot_id: BOT.to_owned(),
            connection_id: connection.id.clone(),
            tool_name: "search_pages".to_owned(),
            guardrail_approved: Some(true),
            ..Default::default()
        })
        .await;
    assert!(read.ok, "{read:?}");
    assert_eq!(service.calls()[0].token.as_deref(), Some("access-token-1"));
}

#[tokio::test]
async fn a_server_that_does_not_say_how_takes_a_token_or_nobody() {
    let closed = wiki().await;
    closed.accept_only(&["t0ken"]);
    let fixture = Fixture::new(catalog_at(&[])).await;
    for (sign_in, code) in [
        (discover(), codes::TOKEN_REQUIRED),
        (NOBODY, codes::SIGN_IN_REQUIRED),
        (token("wrong"), codes::AUTH_FAILED),
        (token("two words"), codes::AUTH_FAILED),
    ] {
        let refused = fixture.ask_to_add(closed.url(), sign_in).await.unwrap_err();
        assert_eq!(refused.domain_code, code, "{refused:?}");
    }
    assert_eq!(fixture.list().await.connections, []);
    let pasted = fixture
        .ask_to_add(closed.url(), token(" Bearer t0ken\n"))
        .await;
    assert_eq!(added(pasted.unwrap()).status, "unreviewed");

    let open = wiki().await;
    for sign_in in [discover(), NOBODY] {
        let answer = fixture.ask_to_add(open.url(), sign_in).await.unwrap();
        assert_eq!(added(answer).status, "unreviewed");
    }
    assert_eq!(fixture.list().await.connections.len(), 2);

    // It has a page to sign in, but no way for Sigo to use it.
    let half = wiki().await;
    half.offer_sign_in(FakeSignIn::registering().without_registration());
    let refused = fixture.ask_to_add(half.url(), discover()).await;
    assert_eq!(refused.unwrap_err().domain_code, codes::TOKEN_REQUIRED);
}

/// Some servers show what they have to everybody and ask who calls only later.
#[tokio::test]
async fn a_server_that_opens_its_door_and_asks_later_is_signed_in_to() {
    for guard in [FakeGuard::Tools, FakeGuard::Calls] {
        let service = wiki().await;
        service.offer_sign_in(FakeSignIn::registering());
        service.guard_only(guard);
        let fixture = Fixture::new(catalog_at(&[])).await;
        let started = page(&fixture, &service).await;
        assert_eq!(fixture.list().await.connections, []);
        come_back(&fixture, &service, &started).await.unwrap();

        let silent = wiki().await;
        silent.accept_only(&["t0ken"]);
        silent.guard_only(guard);
        let refused = fixture.ask_to_add(silent.url(), discover()).await;
        assert_eq!(refused.unwrap_err().domain_code, codes::TOKEN_REQUIRED);
    }
}

/// Nothing but a real call shows that this server wants a sign-in, so the first one ends the
/// connection. Reconnecting must not add it without a sign-in once more.
#[tokio::test]
async fn a_server_that_refused_a_call_is_signed_in_to_when_it_is_reconnected() {
    let service = wiki().await;
    service.offer_sign_in(FakeSignIn::registering());
    service.guard_only(FakeGuard::KnownTools);
    let fixture = Fixture::new(catalog_at(&[])).await;
    let first = added(fixture.ask_to_add(service.url(), discover()).await.unwrap());
    fixture.allow_tools(&first).await;
    let read = async || {
        fixture
            .execute_request(ExecuteConnectorToolRequest {
                bot_id: BOT.to_owned(),
                connection_id: first.id.clone(),
                tool_name: "search_pages".to_owned(),
                guardrail_approved: Some(true),
                ..Default::default()
            })
            .await
    };
    assert_eq!(read().await.code, "connection_reauth_required");

    let started = page(&fixture, &service).await;
    let again = come_back(&fixture, &service, &started).await.unwrap();
    assert_eq!((&again.id, again.status.as_str()), (&first.id, "active"));
    assert!(read().await.ok);
}

#[tokio::test]
async fn two_addresses_are_two_connectors() {
    let (first, second) = (wiki().await, wiki().await);
    let fixture = Fixture::new(catalog_at(&[])).await;
    let one = fixture.add_server(first.url(), BOT).await;
    let two = fixture.add_server(second.url(), BOT).await;
    assert_ne!(one, two);
    // One does not take the place of the other in the Bot.
    for id in [&one, &two] {
        assert_eq!(
            fixture.grants(id).await,
            [(BOT.to_owned(), "write".to_owned())]
        );
    }
    second.set_tools(vec![FakeTool::write("other", "")]);
    fixture.execute(&two, "other", json!({})).await;
    let status = |id: &str, all: &[ConnectionView]| {
        all.iter()
            .find(|connection| connection.id == id)
            .unwrap()
            .status
            .clone()
    };
    let all = fixture.list().await.connections;
    assert_eq!(status(&one, &all), "active");
    assert_eq!(status(&two, &all), "changed");
}

#[tokio::test]
async fn an_address_that_is_added_again_keeps_its_review_and_takes_the_new_credential() {
    let service = wiki().await;
    service.accept_only(&["old", "new"]);
    let fixture = Fixture::with_places(1, catalog_at(&[])).await;
    let first = added(
        fixture
            .ask_to_add(service.url(), token("old"))
            .await
            .unwrap(),
    );
    fixture.allow_tools(&first).await;

    service.accept_only(&["new"]);
    let expired = fixture.execute(&first.id, "search_pages", json!({})).await;
    assert_eq!(expired.code, "connection_reauth_required");
    let again = added(
        fixture
            .ask_to_add(service.url(), token("new"))
            .await
            .unwrap(),
    );
    assert_eq!(
        (again.id, again.status.as_str()),
        (first.id.clone(), "active")
    );

    // What changed in between still waits for the owner.
    service.set_tools(vec![FakeTool::read("search_pages", "")]);
    let changed = added(
        fixture
            .ask_to_add(service.url(), token("new"))
            .await
            .unwrap(),
    );
    assert_eq!(changed.status, "changed");
}

#[tokio::test]
async fn a_full_plan_refuses_a_new_server_but_not_a_catalog_service() {
    let github = FakeService::start(vec![FakeTool::read("list_issues", "")]).await;
    let (first, second) = (wiki().await, wiki().await);
    second.offer_sign_in(FakeSignIn::registering());
    let fixture = Fixture::with_places(1, catalog_at(&[("github", &github)])).await;
    fixture
        .connect_token(paste_token("github", "ghp"))
        .await
        .unwrap();
    let limit = async || fixture.list().await.added_server_limit.unwrap();
    assert_eq!(limit().await.used, 0);

    // The place is taken while the owner is on the page of the other server.
    let started = page(&fixture, &second).await;
    let id = fixture.add_server(first.url(), BOT).await;
    let late = come_back(&fixture, &second, &started).await.unwrap_err();
    let full = fixture
        .ask_to_add(second.url(), discover())
        .await
        .unwrap_err();
    for refused in [late, full] {
        assert_eq!(refused.domain_code, codes::LIMIT_EXCEEDED);
        assert_eq!(
            refused.message,
            "Your Pro plan has room for 1 server added by URL. Disconnect one you no longer use, or compare plans. Services from the list do not count."
        );
    }
    let now = limit().await;
    assert_eq!((now.plan.as_str(), now.servers, now.used), ("Pro", 1, 1));
    fixture
        .connect_token(paste_token("github", "ghp2"))
        .await
        .unwrap();

    fixture.disconnect(&id).await.unwrap();
    let started = page(&fixture, &second).await;
    come_back(&fixture, &second, &started).await.unwrap();
}

#[tokio::test]
async fn what_is_wrong_with_an_address_is_said_with_the_next_step() {
    let fixture = Fixture::new(catalog_at(&[])).await;
    let gone = {
        let service = wiki().await;
        service.url().to_owned()
    };
    let refused = async |url: &str| {
        let error = fixture.ask_to_add(url, discover()).await.unwrap_err();
        (error.domain_code, error.message)
    };
    let (code, message) = refused(&gone).await;
    assert_eq!(code, codes::SERVER_UNREACHABLE);
    assert!(message.contains("Check the spelling"), "{message}");

    let other = wiki().await;
    for (status, kind, body, code, next) in [
        (
            "200 OK",
            "text/html; charset=utf-8",
            "<html>",
            codes::NOT_MCP_SERVER,
            "web page",
        ),
        (
            "404 Not Found",
            "application/json",
            r#"{"error":"nothing"}"#,
            codes::NOT_MCP_SERVER,
            "/mcp",
        ),
        (
            "503 Service Unavailable",
            "text/html",
            "<html>",
            codes::SERVER_UNREACHABLE,
            "Try again later",
        ),
    ] {
        other.answer_only(status, kind, body);
        let (found, message) = refused(other.url()).await;
        assert_eq!(found, code, "{status}");
        assert!(message.contains(next), "{message}");
    }
    let empty = FakeService::start(Vec::new()).await;
    assert_eq!(refused(empty.url()).await.0, codes::NOT_MCP_SERVER);
    assert_eq!(refused("npx -y @acme/wiki-mcp").await.0, codes::UNSUPPORTED);
    assert_eq!(fixture.list().await.connections, []);
}
