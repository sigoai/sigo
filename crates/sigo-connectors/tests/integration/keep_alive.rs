//! Keeping a sign-in alive: it is refreshed before it runs out, and only the service ends it.

use std::time::Duration;

use serde_json::json;
use sigo_connectors::test_support::{FakeOutage, FakeService, FakeSignIn, FakeTool, catalog_at};

use crate::sign_in::{linear, sign_in};
use crate::support::{BOT, Fixture, fenced_lines, paste_token};

/// Longer than a token of the fake service lasts.
const TWO_HOURS: Duration = Duration::from_hours(2);

async fn signed_in(offer: FakeSignIn) -> (FakeService, Fixture, String) {
    let service = linear(offer).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;
    let id = sign_in(&fixture, &service).await.connection.unwrap().id;
    (service, fixture, id)
}

fn last_token(service: &FakeService) -> Option<String> {
    service.calls().last().unwrap().token.clone()
}

/// The refresh token that each refresh sent.
fn refreshed_with(service: &FakeService) -> Vec<String> {
    let forms = service.refreshes();
    forms
        .into_iter()
        .map(|form| form["refresh_token"].clone())
        .collect()
}

#[tokio::test]
async fn a_token_that_ran_out_is_refreshed_before_the_call() {
    let offer = FakeSignIn::registering().with_client_secrets();
    let (service, fixture, id) = signed_in(offer).await;

    fixture.clock.advance(TWO_HOURS);
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    assert_eq!(last_token(&service).as_deref(), Some("access-token-2"));

    // The new refresh token replaced the old one, and the new token has its own time.
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    fixture.clock.advance(TWO_HOURS);
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    assert_eq!(
        refreshed_with(&service),
        ["refresh-token-1", "refresh-token-2"]
    );
    assert_eq!(fixture.status().await, "active");
}

#[tokio::test]
async fn a_service_that_keeps_its_refresh_token_is_refreshed_with_it_again() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering().without_rotation()).await;
    for _ in 0..2 {
        fixture.clock.advance(TWO_HOURS);
        assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    }
    assert_eq!(
        refreshed_with(&service),
        ["refresh-token-1", "refresh-token-1"]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn calls_that_meet_an_old_token_together_share_one_refresh() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    let call = || fixture.execute(&id, "list_issues", json!({}));

    fixture.clock.advance(TWO_HOURS);
    let (a, b, c) = tokio::join!(call(), call(), call());
    assert!(a.ok && b.ok && c.ok, "{a:?} {b:?} {c:?}");
    assert_eq!(service.refreshes().len(), 1);

    // Before its time, so every call learns it from a `401`.
    service.end_access_tokens();
    let (a, b, c) = tokio::join!(call(), call(), call());
    assert!(a.ok && b.ok && c.ok, "{a:?} {b:?} {c:?}");
    assert_eq!(service.refreshes().len(), 2);
}

/// GitHub ends the old token at the moment of the refresh, so a call that is on its way gets a `401`
/// for a token that was good when it left.
#[tokio::test(flavor = "multi_thread")]
async fn a_call_on_its_way_during_a_refresh_retries_with_the_stored_token() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    let call = || fixture.execute(&id, "list_issues", json!({}));

    service.pause_calls();
    let refresh_meanwhile = async {
        service.held_calls(1).await;
        fixture.clock.advance(TWO_HOURS);
        let later = async {
            service.held_calls(2).await;
            service.resume_calls();
        };
        tokio::join!(call(), later).0
    };
    let (on_its_way, second) = tokio::join!(call(), refresh_meanwhile);

    assert!(on_its_way.ok && second.ok, "{on_its_way:?} {second:?}");
    assert_eq!(service.refreshes().len(), 1);
    assert_eq!(fixture.status().await, "active");
    // Neither tool ran twice.
    assert_eq!(service.calls().len(), 2);
}

#[tokio::test]
async fn a_refused_token_is_refreshed_once_and_the_call_goes_through() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    service.end_access_tokens();
    let read = fixture.execute(&id, "list_issues", json!({})).await;
    assert!(read.ok, "{read:?}");
    assert_eq!(service.refreshes().len(), 1);
    assert_eq!(fixture.status().await, "active");
}

#[tokio::test]
async fn a_service_that_refuses_the_new_token_too_ends_the_sign_in() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    // It lists the tools, then takes no token for the call.
    service.refuse_calls("401 Unauthorized");
    let refused = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(refused.code, "connection_reauth_required");
    assert_eq!(service.refreshes().len(), 1);
    assert_eq!(fixture.status().await, "reauth_required");
}

#[tokio::test]
async fn an_ended_sign_in_keeps_its_tools_and_says_what_to_do() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    fixture.clock.advance(TWO_HOURS);
    service.end_sign_ins();

    for _ in 0..2 {
        let refused = fixture.execute(&id, "list_issues", json!({})).await;
        assert_eq!(refused.outcome, "denied");
        assert_eq!(refused.code, "connection_reauth_required");
        assert_eq!(
            refused.message,
            "The sign-in to Linear expired. Reconnect it in Connectors."
        );
    }
    // The service said it once, and is not asked again.
    assert_eq!(service.refreshes().len(), 1);
    assert_eq!(fixture.status().await, "reauth_required");
    let found = fixture.search(BOT, "list issues").await;
    assert_eq!(fenced_lines(&found)[0]["toolName"], "list_issues");
    assert!(found.ends_with("The sign-in to Linear expired. Reconnect it in Connectors."));
    let listed = fixture.describe(BOT).await;
    assert!(listed.contains("sign-in expired: the owner"), "{listed}");
    assert_eq!(
        fixture.grants(&id).await,
        [(BOT.to_owned(), "write".to_owned())]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refresh_that_does_not_get_through_changes_nothing() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    let call = || fixture.execute(&id, "list_issues", json!({}));

    for outage in [FakeOutage::Unreachable, FakeOutage::Unavailable] {
        service.break_token_endpoint(Some(outage));
        // About to run out, but still good: the owner notices nothing.
        fixture.clock.advance(Duration::from_secs(3600 - 30));
        assert!(call().await.ok);

        fixture.clock.advance(Duration::from_mins(1));
        let failed = call().await;
        assert_eq!(
            (failed.outcome.as_str(), failed.code.as_str()),
            ("error", "sign_in_not_renewed")
        );
        assert!(failed.message.contains("Try again"), "{}", failed.message);
        assert_eq!(fixture.status().await, "active");

        service.break_token_endpoint(None);
        assert!(call().await.ok);
    }

    // The same when the service refused the token first.
    service.end_access_tokens();
    service.break_token_endpoint(Some(FakeOutage::Unavailable));
    assert_eq!(call().await.code, "sign_in_not_renewed");
    assert_eq!(fixture.status().await, "active");
    service.break_token_endpoint(None);
    assert!(call().await.ok);
}

#[tokio::test]
async fn a_call_that_the_service_forbids_does_not_end_the_sign_in() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    service.refuse_calls("403 Forbidden");
    let forbidden = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(forbidden.code, "mcp_forbidden");
    assert_eq!(fixture.status().await, "active");
    assert_eq!(service.refreshes().len(), 0);
}

/// A client that the service forgot cannot refresh. The token may still be good, and when it is not,
/// the service has said so twice.
#[tokio::test]
async fn a_forgotten_client_uses_its_token_to_the_end() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    service.forget_clients();
    fixture.clock.advance(TWO_HOURS);
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    service.end_access_tokens();
    let refused = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(refused.code, "connection_reauth_required");
}

#[tokio::test]
async fn a_pasted_token_that_the_service_refuses_ends_at_once() {
    let service = FakeService::start(vec![FakeTool::read("list_issues", "ok")]).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)])).await;
    let connected = fixture.connect_token(paste_token("linear", "lin-token"));
    let id = connected.await.unwrap().connection.unwrap().id;
    service.end_access_tokens();
    let refused = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(refused.code, "connection_reauth_required");
}

/// A refresh is one request and one write, so a crash falls before the request, between the two, or
/// after the write.
#[tokio::test]
async fn a_crash_around_a_refresh_leaves_a_whole_credential() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    let catalog = || catalog_at(&[("linear", &service)]);
    let before = fixture.left_by_a_crash();
    let between = fixture.left_by_a_crash();

    // Before the request: the restarted Runtime refreshes.
    let restarted = Fixture::open(before, catalog()).await.unwrap();
    restarted.clock.advance(TWO_HOURS);
    assert!(restarted.execute(&id, "list_issues", json!({})).await.ok);

    // After the write: it has the new credential, with the new time.
    let after = Fixture::open(restarted.left_by_a_crash(), catalog())
        .await
        .unwrap();
    after.clock.advance(TWO_HOURS);
    assert!(after.execute(&id, "list_issues", json!({})).await.ok);
    assert_eq!(service.refreshes().len(), 1);

    // Between the two: the service took the old refresh token already, and says so.
    let restarted = Fixture::open(between, catalog()).await.unwrap();
    restarted.clock.advance(TWO_HOURS);
    let refused = restarted.execute(&id, "list_issues", json!({})).await;
    assert_eq!(refused.code, "connection_reauth_required");
    assert_eq!(restarted.status().await, "reauth_required");
}

/// The owner stops the turn while its token is refreshed. The service has ended the old one, so the
/// new one must still be saved.
#[tokio::test(flavor = "multi_thread")]
async fn a_refresh_outlives_the_call_that_needed_it() {
    let (service, fixture, id) = signed_in(FakeSignIn::registering()).await;
    fixture.clock.advance(TWO_HOURS);
    let mut call = Box::pin(fixture.execute(&id, "list_issues", json!({})));
    // Runs the call until its refresh reached the service, and drops it there.
    while service.refreshes().is_empty() {
        let _ = tokio::time::timeout(Duration::from_micros(50), &mut call).await;
    }
    drop(call);
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    assert_eq!(service.refreshes().len(), 1);
}
