//! Signing in to GitHub with a code: the owner enters it on a page of the service, on any device.

use std::fs;
use std::time::Duration;

use serde_json::json;
use sigo_connectors::test_support::{FakeCodeAnswer, FakeService, FakeTool, catalog_at};
use sigo_protocol::connectors::v2::poll_connector_device_sign_in_response::Outcome;
use sigo_protocol::connectors::v2::{
    ConnectorDeviceSignInDone, ConnectorsService, PollConnectorDeviceSignInRequest,
    StartConnectorDeviceSignInRequest, StartConnectorDeviceSignInResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::time::Clock;

use crate::support::{BOT, Fixture, TestAuthorizer, TestCaller, paste_token};

async fn github() -> FakeService {
    let account = json!({ "id": 707, "login": "octocat" }).to_string();
    let service = FakeService::start(vec![
        FakeTool::read("get_me", account),
        FakeTool::read("list_issues", "#42 is open"),
    ])
    .await;
    service.offer_device_sign_in();
    service
}

fn request() -> StartConnectorDeviceSignInRequest {
    StartConnectorDeviceSignInRequest {
        connector_id: "github".to_owned(),
        bot_id: Some(BOT.to_owned()),
        ..Default::default()
    }
}

async fn start(
    fixture: &Fixture,
    request: StartConnectorDeviceSignInRequest,
) -> Result<StartConnectorDeviceSignInResponse, Trailer> {
    ConnectorsService::<TestAuthorizer>::start_connector_device_sign_in(
        &fixture.rpc,
        TestCaller,
        request,
    )
    .await
}

async fn poll(fixture: &Fixture, sign_in_id: &str) -> Result<Outcome, Trailer> {
    ConnectorsService::<TestAuthorizer>::poll_connector_device_sign_in(
        &fixture.rpc,
        TestCaller,
        PollConnectorDeviceSignInRequest {
            sign_in_id: sign_in_id.to_owned(),
        },
    )
    .await
    .map(|response| response.outcome.unwrap())
}

/// Milliseconds until the next poll of a sign-in that still waits.
async fn waits(fixture: &Fixture, sign_in_id: &str) -> i64 {
    match poll(fixture, sign_in_id).await.unwrap() {
        Outcome::Waiting(waiting) => waiting.retry_after_ms,
        Outcome::Done(done) => panic!("signed in: {done:?}"),
    }
}

async fn done(fixture: &Fixture, sign_in_id: &str) -> ConnectorDeviceSignInDone {
    match poll(fixture, sign_in_id).await.unwrap() {
        Outcome::Done(done) => *done,
        Outcome::Waiting(waiting) => panic!("still waits: {waiting:?}"),
    }
}

/// The owner enters the code and allows Sigo.
async fn sign_in(
    fixture: &Fixture,
    service: &FakeService,
    request: StartConnectorDeviceSignInRequest,
) -> ConnectorDeviceSignInDone {
    let started = start(fixture, request).await.unwrap();
    service.answer_code(FakeCodeAnswer::Allowed);
    fixture.clock.advance(Duration::from_secs(5));
    done(fixture, &started.sign_in_id).await
}

#[tokio::test]
async fn the_owner_enters_the_code_and_the_bot_reads_and_writes() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;

    let started = start(&fixture, request()).await.unwrap();
    assert_eq!(started.user_code, "WDJB-0001");
    assert_eq!(started.verification_url, "https://github.com/login/device");
    assert_eq!(started.expires_at - fixture.clock.now().0, 899_000);
    assert_eq!(started.retry_after_ms, 5000);

    fixture.clock.advance(Duration::from_secs(5));
    assert_eq!(waits(&fixture, &started.sign_in_id).await, 5000);
    assert_eq!(fixture.list().await.connections, []);

    service.answer_code(FakeCodeAnswer::Allowed);
    fixture.clock.advance(Duration::from_secs(5));
    let signed_in = done(&fixture, &started.sign_in_id).await;
    let connection = signed_in.connection.clone().unwrap();
    assert_eq!(connection.status, "active");
    assert_eq!(connection.external_account_label, "octocat");
    assert_eq!(signed_in.grant.as_ref().unwrap().level, "write");
    assert_eq!(signed_in.choose_access_retry_after_ms, None);
    let read = fixture
        .execute(&connection.id, "list_issues", json!({}))
        .await;
    assert!(read.ok, "{read:?}");
    let used = service.calls().last().unwrap().token.clone();
    assert_eq!(used.as_deref(), Some("device-access-1"));

    // A client that lost the answer asks again. The service is not asked for a second token.
    let asked = service.device_requests().len();
    assert_eq!(done(&fixture, &started.sign_in_id).await, signed_in);
    assert_eq!(service.device_requests().len(), asked);
    assert_eq!(fixture.list().await.connections.len(), 1);

    // Sigo has no secret to send, and says only what the service documents.
    for form in service.device_requests() {
        assert_eq!(form["client_id"], "Iv23liaWb7D5YXBzadsQ");
        assert!(!form.contains_key("client_secret"));
        assert!(!form.contains_key("resource"));
    }
}

#[tokio::test]
async fn an_owner_who_has_not_chosen_repositories_is_connected_and_told() {
    let service = github().await;
    service.install_app(false);
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    let started = start(&fixture, request()).await.unwrap();
    service.answer_code(FakeCodeAnswer::Allowed);
    fixture.clock.advance(Duration::from_secs(5));

    let first = done(&fixture, &started.sign_in_id).await;
    assert_eq!(first.choose_access_retry_after_ms, Some(5000));
    let connection = first.connection.unwrap();
    assert_eq!(connection.status, "active");
    let read = fixture
        .execute(&connection.id, "list_issues", json!({}))
        .await;
    assert!(read.ok, "{read:?}");

    // The service is asked no more often than that.
    fixture.clock.advance(Duration::from_secs(3));
    let early = done(&fixture, &started.sign_in_id).await;
    assert_eq!(early.choose_access_retry_after_ms, Some(2000));
    assert_eq!(service.installation_requests(), 1);
    fixture.clock.advance(Duration::from_secs(2));
    let still = done(&fixture, &started.sign_in_id).await;
    assert_eq!(still.choose_access_retry_after_ms, Some(5000));

    service.install_app(true);
    fixture.clock.advance(Duration::from_secs(5));
    let chosen = done(&fixture, &started.sign_in_id).await;
    assert_eq!(chosen.choose_access_retry_after_ms, None);
    assert_eq!(chosen.connection.unwrap().id, connection.id);
    let asked = service.installation_requests();
    fixture.clock.advance(Duration::from_secs(5));
    done(&fixture, &started.sign_in_id).await;
    assert_eq!(service.installation_requests(), asked);
}

#[tokio::test]
async fn the_service_is_asked_no_more_often_than_it_allows() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    let id = start(&fixture, request()).await.unwrap().sign_in_id;
    let token_requests = || service.device_requests().len() - 1;

    // However often clients ask.
    assert_eq!(waits(&fixture, &id).await, 5000);
    fixture.clock.advance(Duration::from_secs(2));
    assert_eq!(waits(&fixture, &id).await, 3000);
    assert_eq!(token_requests(), 0);
    fixture.clock.advance(Duration::from_secs(3));
    let (first, second) = tokio::join!(waits(&fixture, &id), waits(&fixture, &id));
    assert_eq!((first, second), (5000, 5000));
    assert_eq!(token_requests(), 1);

    // Asked to slow down, it stays slow.
    service.answer_code(FakeCodeAnswer::SlowDown);
    fixture.clock.advance(Duration::from_secs(5));
    assert_eq!(waits(&fixture, &id).await, 10_000);
    fixture.clock.advance(Duration::from_secs(9));
    assert_eq!(waits(&fixture, &id).await, 1000);
    assert_eq!(token_requests(), 2);
    fixture.clock.advance(Duration::from_secs(1));
    assert_eq!(waits(&fixture, &id).await, 10_000);
    assert_eq!(token_requests(), 3);

    // A failure of the service says nothing about the code, so the sign-in goes on.
    service.answer_code(FakeCodeAnswer::Down);
    fixture.clock.advance(Duration::from_secs(10));
    assert_eq!(waits(&fixture, &id).await, 20_000);
    service.answer_code(FakeCodeAnswer::Allowed);
    fixture.clock.advance(Duration::from_secs(20));
    done(&fixture, &id).await;
}

#[tokio::test]
async fn a_code_that_is_refused_or_too_old_connects_nothing_and_says_what_to_do() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    let ends = async |answer: FakeCodeAnswer, after: u64| {
        let id = start(&fixture, request()).await.unwrap().sign_in_id;
        service.answer_code(answer);
        fixture.clock.advance(Duration::from_secs(after));
        let ended = poll(&fixture, &id).await.unwrap_err();
        // It is over, whatever the service says later.
        service.answer_code(FakeCodeAnswer::Allowed);
        let later = poll(&fixture, &id).await.unwrap_err();
        assert_eq!(later.domain_code, codes::INVALID_OAUTH_STATE);
        ended
    };

    let denied = ends(FakeCodeAnswer::Denied, 5).await;
    assert_eq!(denied.domain_code, codes::SIGN_IN_FAILED);
    assert!(denied.message.contains("cancelled"), "{}", denied.message);
    assert!(denied.message.contains("Try again"), "{}", denied.message);

    // The service says so, or its time is over on this computer.
    for (answer, after) in [(FakeCodeAnswer::Expired, 5), (FakeCodeAnswer::Pending, 899)] {
        let expired = ends(answer, after).await;
        assert_eq!(expired.domain_code, codes::INVALID_OAUTH_STATE);
        assert!(expired.message.contains("new code"), "{}", expired.message);
    }

    let left = fixture.list().await;
    assert_eq!((left.connections, left.grants), (vec![], vec![]));
}

#[tokio::test]
async fn a_connection_made_with_a_token_is_signed_in_again_with_a_code() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    service.accept_only(&["pasted"]);
    let pasted = fixture.connect_token(paste_token("github", "pasted")).await;
    let id = pasted.unwrap().connection.unwrap().id;
    service.accept_only(&[]);
    let expired = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(expired.code, "connection_reauth_required");

    let again = StartConnectorDeviceSignInRequest {
        reconnect_connection_id: Some(id.clone()),
        ..request()
    };
    let repaired = sign_in(&fixture, &service, again.clone()).await;
    assert_eq!(repaired.connection.unwrap().id, id);
    assert_eq!(fixture.list().await.connections.len(), 1);
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);

    // Somebody else entered the code.
    let other = json!({ "id": 9, "login": "hubot" }).to_string();
    service.set_tools(vec![FakeTool::read("get_me", other)]);
    let started = start(&fixture, again).await.unwrap();
    service.answer_code(FakeCodeAnswer::Allowed);
    fixture.clock.advance(Duration::from_secs(5));
    let refused = poll(&fixture, &started.sign_in_id).await.unwrap_err();
    assert_eq!(refused.domain_code, codes::ACCOUNT_MISMATCH);

    let gone = StartConnectorDeviceSignInRequest {
        reconnect_connection_id: Some("conn_gone".to_owned()),
        ..request()
    };
    let gone = start(&fixture, gone).await.unwrap_err();
    assert_eq!(gone.domain_code, codes::CONNECTION_NOT_FOUND);
}

#[tokio::test]
async fn a_sign_in_leaves_no_secret_on_disk() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    sign_in(&fixture, &service, request()).await;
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
    assert!(holds(&open.sign_in_id), "the sign-in is saved");
    for secret in ["device-access-1", "device-refresh-1", "device-code-2"] {
        assert!(!holds(secret), "{secret} is on disk");
    }
}

#[tokio::test]
async fn a_service_without_codes_or_out_of_reach_says_so() {
    let service = github().await;
    let catalog = catalog_at(&[("github", &service)]);
    let fixture = Fixture::new(catalog).await;
    let linear = StartConnectorDeviceSignInRequest {
        connector_id: "linear".to_owned(),
        ..request()
    };
    let refused = start(&fixture, linear).await.unwrap_err();
    assert_eq!(refused.domain_code, codes::UNSUPPORTED);

    drop(service);
    tokio::task::yield_now().await;
    let failed = start(&fixture, request()).await.unwrap_err();
    assert_eq!(failed.status, StatusCode::Unavailable as i32);
    assert!(failed.message.contains("Check its connection"));
}

/// Longer than a token of the service lasts.
const NINE_HOURS: Duration = Duration::from_hours(9);

fn last_token(service: &FakeService) -> Option<String> {
    service.calls().last().unwrap().token.clone()
}

#[tokio::test]
async fn a_sign_in_with_a_code_is_refreshed_without_a_client_secret() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    let signed_in = sign_in(&fixture, &service, request()).await;
    let id = signed_in.connection.unwrap().id;

    // Ahead of time, then after a `401`.
    fixture.clock.advance(NINE_HOURS);
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    assert_eq!(last_token(&service).as_deref(), Some("device-access-2"));
    service.end_access_tokens();
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    assert_eq!(last_token(&service).as_deref(), Some("device-access-3"));

    let mut refreshes = service.device_requests();
    refreshes.retain(|form| {
        form.get("grant_type")
            .is_some_and(|kind| kind == "refresh_token")
    });
    let sent: Vec<_> = refreshes
        .iter()
        .map(|form| form.keys().map(String::as_str).collect::<Vec<_>>())
        .collect();
    assert_eq!(sent, [["client_id", "grant_type", "refresh_token"]; 2]);
    assert_eq!(refreshes[1]["refresh_token"], "device-refresh-2");

    // GitHub says `bad_refresh_token`, with HTTP 200, when the owner removed Sigo there.
    service.remove_app();
    let ended = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(ended.code, "connection_reauth_required");
    assert_eq!(fixture.status().await, "reauth_required");
}

#[tokio::test]
async fn the_look_for_installations_refreshes_the_sign_in_too() {
    let service = github().await;
    service.install_app(false);
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    let started = start(&fixture, request()).await.unwrap();
    service.answer_code(FakeCodeAnswer::Allowed);
    fixture.clock.advance(Duration::from_secs(5));
    done(&fixture, &started.sign_in_id).await;

    service.end_access_tokens();
    service.install_app(true);
    fixture.clock.advance(Duration::from_secs(5));
    let chosen = done(&fixture, &started.sign_in_id).await;
    assert_eq!(chosen.choose_access_retry_after_ms, None);
    assert_eq!(chosen.connection.unwrap().status, "active");
}

/// GitHub has no way to end a sign-in without the client secret that is meant for this, so the owner
/// is told where to do it.
#[tokio::test]
async fn disconnecting_deletes_the_sign_in_and_says_where_to_end_it() {
    let service = github().await;
    let fixture = Fixture::new(catalog_at(&[("github", &service)])).await;
    let signed_in = sign_in(&fixture, &service, request()).await;
    let id = signed_in.connection.unwrap().id;
    let asked = service.device_requests().len();

    let by_hand = fixture.disconnect(&id).await.unwrap().manual_revocation;
    let by_hand = by_hand.unwrap();
    assert_eq!(
        by_hand.message,
        "Sigo cannot end the sign-in at GitHub. To end it there, remove Sigo in the settings of GitHub."
    );
    assert_eq!(
        by_hand.url.as_deref(),
        Some("https://github.com/settings/apps/authorizations")
    );
    assert_eq!(service.device_requests().len(), asked);
    let left = fixture.list().await;
    assert_eq!((left.connections, left.grants), (vec![], vec![]));
}
