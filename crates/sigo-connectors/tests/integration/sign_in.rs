//! Signing in by OAuth: the Host daemon finds how the service signs in, names itself, and exchanges
//! what the browser brought back.

use std::fs;
use std::time::Duration;

use serde_json::json;
use sigo_connectors::test_support::{FakeReturn, FakeService, FakeSignIn, FakeTool, catalog_at};
use sigo_protocol::connectors::v2::{
    CompleteConnectorOAuthRequest, CompleteConnectorOAuthResponse, ConnectionView,
    ConnectorsService, StartConnectorOAuthRequest, StartConnectorOAuthResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::time::Clock;

use crate::support::{BOT, Fixture, TestAuthorizer, TestCaller};

const RETURN_TO: &str = "https://app.example/oauth/callback";
const SERVICE: &str = "https://api.sigo.example";
const CLIENT_DOCUMENT: &str = "https://api.sigo.example/oauth/client.json";

pub(crate) async fn linear(offer: FakeSignIn) -> FakeService {
    let service = FakeService::start(vec![FakeTool::read("list_issues", "PAY-7 is open")]).await;
    service.offer_sign_in(offer);
    service
}

fn request() -> StartConnectorOAuthRequest {
    StartConnectorOAuthRequest {
        connector_id: "linear".to_owned(),
        bot_id: Some(BOT.to_owned()),
        return_to: RETURN_TO.to_owned(),
        ..Default::default()
    }
}

async fn start(
    fixture: &Fixture,
    request: StartConnectorOAuthRequest,
) -> Result<StartConnectorOAuthResponse, Trailer> {
    ConnectorsService::<TestAuthorizer>::start_connector_o_auth(&fixture.rpc, TestCaller, request)
        .await
}

fn returned(back: FakeReturn) -> CompleteConnectorOAuthRequest {
    CompleteConnectorOAuthRequest {
        state: back.state,
        code: back.code,
        error: None,
        issuer: Some(back.issuer),
    }
}

async fn complete(
    fixture: &Fixture,
    request: CompleteConnectorOAuthRequest,
) -> Result<CompleteConnectorOAuthResponse, Trailer> {
    ConnectorsService::<TestAuthorizer>::complete_connector_o_auth(
        &fixture.rpc,
        TestCaller,
        request,
    )
    .await
}

pub(crate) async fn sign_in(
    fixture: &Fixture,
    service: &FakeService,
) -> CompleteConnectorOAuthResponse {
    let started = start(fixture, request()).await.unwrap();
    let back = service.allow(&started.authorize_url);
    complete(fixture, returned(back)).await.unwrap()
}

/// Signs in to any service of the catalog for a Bot, or signs `reconnect` in again as Settings does,
/// for none.
pub(crate) async fn sign_in_to(
    fixture: &Fixture,
    service: &FakeService,
    connector_id: &str,
    reconnect: Option<&str>,
) -> ConnectionView {
    let request = StartConnectorOAuthRequest {
        connector_id: connector_id.to_owned(),
        bot_id: reconnect.is_none().then(|| BOT.to_owned()),
        reconnect_connection_id: reconnect.map(str::to_owned),
        ..request()
    };
    let started = start(fixture, request).await.unwrap();
    let back = service.allow(&started.authorize_url);
    let done = complete(fixture, returned(back)).await.unwrap();
    done.connection.unwrap()
}

#[tokio::test]
async fn the_owner_signs_in_and_the_bot_reads_and_writes() {
    let service = linear(FakeSignIn::registering()).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;

    let started = start(&fixture, request()).await.unwrap();
    assert_eq!(started.redirect_uri, format!("{SERVICE}/oauth/callback"));
    // What the server asks for when it refuses, and not the scopes in its metadata.
    assert!(started.authorize_url.contains("scope=read+write"));
    assert!(started.expires_at > fixture.clock.now().0);
    assert_eq!(fixture.list().await.connections, []);

    let back = service.allow(&started.authorize_url);
    assert_eq!(back.state, started.state);
    let done = complete(&fixture, returned(back)).await.unwrap();
    let connection = done.connection.unwrap();
    assert_eq!(connection.status, "active");
    assert_eq!(connection.scopes, ["read", "write"]);
    assert_eq!(done.grant.unwrap().level, "write");
    assert_eq!(
        fixture.grants(&connection.id).await,
        [(BOT.to_owned(), "write".to_owned())]
    );

    let [registered] = &service.registrations()[..] else {
        panic!("one registration");
    };
    assert_eq!(registered["client_name"], "Sigo");
    assert_eq!(
        registered["redirect_uris"],
        json!([format!("{SERVICE}/oauth/callback")])
    );
    // The fake service itself refuses a wrong verifier, resource, redirect or client.
    assert_eq!(service.token_requests().len(), 1);

    let read = fixture
        .execute(&connection.id, "list_issues", json!({}))
        .await;
    assert!(read.ok, "{read:?}");
    assert_eq!(
        service.calls().last().unwrap().token.as_deref(),
        Some("access-token-1")
    );
}

fn client_of(started: &StartConnectorOAuthResponse) -> String {
    let url = url::Url::parse(&started.authorize_url).unwrap();
    url.query_pairs()
        .find(|(key, _)| key == "client_id")
        .unwrap()
        .1
        .into_owned()
}

#[tokio::test]
async fn a_service_that_reads_client_documents_gets_no_registration() {
    let offer = FakeSignIn::registering().reading_client_document(CLIENT_DOCUMENT);
    let service = linear(offer.clone()).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;
    let started = start(&fixture, request()).await.unwrap();
    assert_eq!(client_of(&started), CLIENT_DOCUMENT);
    let back = service.allow(&started.authorize_url);
    complete(&fixture, returned(back)).await.unwrap();
    assert_eq!(service.registrations().len(), 0);

    // The services an owner signs in to may not reach a self-hosted account service.
    let service = linear(offer).await;
    let fixture = Fixture::self_hosted(catalog_at(&[("linear", &service)])).await;
    sign_in(&fixture, &service).await;
    assert_eq!(service.registrations().len(), 1);
}

#[tokio::test]
async fn a_registration_is_used_again_with_its_secret() {
    let service = linear(FakeSignIn::registering().with_client_secrets()).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;
    let first = sign_in(&fixture, &service).await.connection.unwrap();
    let second = sign_in(&fixture, &service).await.connection.unwrap();
    assert_ne!(first.id, second.id);
    assert_eq!(service.registrations().len(), 1);
    assert_eq!(service.token_requests().len(), 2);
}

#[tokio::test]
async fn a_registration_that_the_service_forgot_is_replaced() {
    let service = linear(FakeSignIn::registering()).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;

    // The service says so when the code is exchanged.
    let started = start(&fixture, request()).await.unwrap();
    let back = service.allow(&started.authorize_url);
    service.forget_clients();
    let refused = complete(&fixture, returned(back)).await.unwrap_err();
    assert_eq!(refused.domain_code, codes::SIGN_IN_FAILED);
    sign_in(&fixture, &service).await;
    assert_eq!(service.registrations().len(), 2);

    // Or on its own page, and then nobody comes back. Trying again works, now and later.
    service.forget_clients();
    start(&fixture, request()).await.unwrap();
    sign_in(&fixture, &service).await;
    assert_eq!(service.registrations().len(), 3);

    service.forget_clients();
    start(&fixture, request()).await.unwrap();
    fixture.clock.advance(Duration::from_mins(11));
    sign_in(&fixture, &service).await;
    assert_eq!(service.registrations().len(), 4);
}

#[tokio::test]
async fn a_sign_in_that_does_not_finish_connects_nothing_and_says_what_to_do() {
    let service = linear(FakeSignIn::registering()).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;

    // Cancelled or refused on the page of the service.
    for (error, words) in [
        ("access_denied", "cancelled"),
        ("server_error", "server_error"),
        ("<b>pwned</b>", "unknown_error"),
    ] {
        let started = start(&fixture, request()).await.unwrap();
        let back = service.allow(&started.authorize_url);
        let ended = complete(
            &fixture,
            CompleteConnectorOAuthRequest {
                code: String::new(),
                error: Some(error.to_owned()),
                ..returned(back.clone())
            },
        )
        .await
        .unwrap_err();
        assert_eq!(ended.domain_code, codes::SIGN_IN_FAILED);
        assert!(ended.message.contains(words), "{}", ended.message);
        assert!(ended.message.contains("Try again"), "{}", ended.message);
        // It is over: a code that turns up later is not taken.
        let late = complete(&fixture, returned(back)).await.unwrap_err();
        assert_eq!(late.domain_code, codes::INVALID_OAUTH_STATE);
    }

    // A state that this computer did not give out.
    let started = start(&fixture, request()).await.unwrap();
    let mut back = service.allow(&started.authorize_url);
    back.state = "another-state".to_owned();
    let unknown = complete(&fixture, returned(back)).await.unwrap_err();
    assert_eq!(unknown.domain_code, codes::INVALID_OAUTH_STATE);
    assert!(
        unknown.message.contains("Start it again"),
        "{}",
        unknown.message
    );

    // An answer from another authorization server, or from nobody.
    for issuer in [Some("https://evil.example".to_owned()), None] {
        let started = start(&fixture, request()).await.unwrap();
        let back = service.allow(&started.authorize_url);
        let mixed_up = complete(
            &fixture,
            CompleteConnectorOAuthRequest {
                issuer,
                ..returned(back)
            },
        )
        .await
        .unwrap_err();
        assert_eq!(mixed_up.domain_code, codes::SIGN_IN_FAILED);
    }

    // Too late.
    let started = start(&fixture, request()).await.unwrap();
    let back = service.allow(&started.authorize_url);
    fixture.clock.advance(Duration::from_mins(10));
    let late = complete(&fixture, returned(back)).await.unwrap_err();
    assert_eq!(late.domain_code, codes::INVALID_OAUTH_STATE);
    assert!(late.message.contains("took too long"), "{}", late.message);

    // No code ever reached the service, and nothing is left.
    assert_eq!(service.token_requests().len(), 0);
    let left = fixture.list().await;
    assert_eq!((left.connections, left.grants), (vec![], vec![]));
}

#[tokio::test]
async fn an_expired_connection_is_signed_in_again_in_place() {
    let service = linear(FakeSignIn::registering()).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;
    let id = sign_in(&fixture, &service).await.connection.unwrap().id;
    service.end_sign_ins();
    let expired = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(expired.code, "connection_reauth_required");

    let started = start(
        &fixture,
        StartConnectorOAuthRequest {
            reconnect_connection_id: Some(id.clone()),
            ..request()
        },
    )
    .await
    .unwrap();
    let back = service.allow(&started.authorize_url);
    let done = complete(&fixture, returned(back)).await.unwrap();
    assert_eq!(done.connection.unwrap().id, id);
    assert_eq!(fixture.list().await.connections.len(), 1);
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);

    let gone = start(
        &fixture,
        StartConnectorOAuthRequest {
            reconnect_connection_id: Some("conn_gone".to_owned()),
            ..request()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(gone.domain_code, codes::CONNECTION_NOT_FOUND);
}

#[tokio::test]
async fn no_secret_of_a_sign_in_is_readable_on_disk() {
    let service = linear(FakeSignIn::registering().with_client_secrets()).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;
    sign_in(&fixture, &service).await;
    // One more that is still open, so its verifier is saved too.
    let open = start(&fixture, request()).await.unwrap();

    let mut on_disk = Vec::new();
    for file in fs::read_dir(fixture.dir.path()).unwrap() {
        let path = file.unwrap().path();
        if path.is_file() {
            on_disk.extend(fs::read(path).unwrap());
        }
    }
    let holds = |text: &str| {
        on_disk
            .windows(text.len())
            .any(|window| window == text.as_bytes())
    };
    assert!(holds(&open.state), "the sign-in is saved");
    let verifier = service.token_requests()[0]["code_verifier"].clone();
    for secret in [
        "access-token-1",
        "refresh-token-1",
        "client-secret-1",
        "code_verifier",
        &verifier,
    ] {
        assert!(!holds(secret), "{secret} is on disk");
    }
}

#[tokio::test]
async fn a_service_that_sigo_cannot_sign_in_to_asks_for_a_token() {
    let offer = FakeSignIn::registering;
    for offer in [
        offer().without_s256(),
        offer().without_metadata(),
        offer().without_registration(),
    ] {
        let service = linear(offer).await;
        let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;
        let refused = start(&fixture, request()).await.unwrap_err();
        assert_eq!(refused.domain_code, codes::UNSUPPORTED);
        assert!(
            refused.message.contains("Paste an API token"),
            "{}",
            refused.message
        );
    }

    let fixture = Fixture::new(catalog_at(&[])).await;
    let github = StartConnectorOAuthRequest {
        connector_id: "github".to_owned(),
        ..request()
    };
    let refused = start(&fixture, github).await.unwrap_err();
    assert_eq!(refused.domain_code, codes::UNSUPPORTED);
}

#[tokio::test]
async fn a_service_out_of_reach_is_not_an_answer() {
    let service = linear(FakeSignIn::registering()).await;
    let catalog = catalog_at(&[("linear", &service)]);
    drop(service);
    tokio::task::yield_now().await;
    let fixture = Fixture::new(catalog).await;
    let failed = start(&fixture, request()).await.unwrap_err();
    assert_eq!(failed.status, StatusCode::Unavailable as i32);
    assert!(failed.message.contains("Check its connection"));
}
