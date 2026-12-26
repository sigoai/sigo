//! `Disconnect`: the service is asked to end the sign-in, and nothing of it stays on the computer.

use serde_json::json;
use sigo_connectors::test_support::{FakeOutage, FakeService, FakeSignIn, FakeTool, catalog_at};
use sigo_types::error::codes;

use crate::sign_in::{linear, sign_in};
use crate::support::{BOT, Fixture, paste_token};

/// A connection to Linear that two Bots use and a third one does not.
async fn used_by_two_bots(service: &FakeService) -> (Fixture, String) {
    let fixture = Fixture::new(catalog_at(&[("linear", service)]));
    let id = sign_in(&fixture, service).await.connection.unwrap().id;
    fixture.set_level("bot_beta", &id, "read").await;
    fixture.set_level("bot_gamma", &id, "off").await;
    (fixture, id)
}

#[tokio::test]
async fn disconnecting_ends_the_sign_in_at_the_service_and_for_every_bot() {
    let service = linear(FakeSignIn::registering().with_client_secrets()).await;
    let (fixture, id) = used_by_two_bots(&service).await;

    let ended = fixture.disconnect(&id).await.unwrap();

    assert_eq!(ended.connection_id, id);
    let bots: Vec<_> = ended
        .ended_grants
        .iter()
        .map(|grant| (grant.bot_id.as_str(), grant.level.as_str()))
        .collect();
    assert_eq!(bots, [(BOT, "write"), ("bot_beta", "read")]);
    assert_eq!(ended.manual_revocation, None);
    let revoked: Vec<_> = service
        .revocations()
        .into_iter()
        .map(|form| form["token"].clone())
        .collect();
    assert_eq!(revoked, ["refresh-token-1", "access-token-1"]);

    let left = fixture.list().await;
    assert_eq!((left.connections, left.grants), (Vec::new(), Vec::new()));
    assert!(fixture.tools(BOT).is_empty());
    let refused = fixture.execute(&id, "list_issues", json!({})).await;
    assert_eq!(refused.code, "connection_not_found");
    assert_eq!(service.calls(), []);

    let again = fixture.disconnect(&id).await.unwrap_err();
    assert_eq!(again.domain_code, codes::CONNECTION_NOT_FOUND);
}

#[tokio::test]
async fn a_service_that_does_not_confirm_is_named_and_the_sign_in_is_deleted_all_the_same() {
    for outage in [
        FakeOutage::Unreachable,
        FakeOutage::Unavailable,
        FakeOutage::LostAnswer,
    ] {
        let service = linear(FakeSignIn::registering()).await;
        let (fixture, id) = used_by_two_bots(&service).await;
        service.break_revocation(Some(outage));

        let by_hand = fixture
            .disconnect(&id)
            .await
            .unwrap()
            .manual_revocation
            .unwrap();

        assert_eq!(
            by_hand.message,
            "Linear did not confirm that the sign-in ended. To be sure, remove Sigo in the settings of Linear."
        );
        assert_eq!(
            by_hand.url.as_deref(),
            Some("https://linear.app/settings/account/security")
        );
        let left = fixture.list().await;
        assert_eq!((left.connections, left.grants), (Vec::new(), Vec::new()));
    }
}

#[tokio::test]
async fn a_pasted_token_is_the_owners_to_delete() {
    let service = FakeService::start(vec![FakeTool::read("list_issues", "ok")]).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &service)]));
    let connected = fixture.connect_token(paste_token("linear", "lin-token"));
    let id = connected.await.unwrap().connection.unwrap().id;
    let by_hand = fixture
        .disconnect(&id)
        .await
        .unwrap()
        .manual_revocation
        .unwrap();
    assert!(by_hand.message.contains("delete it"), "{by_hand:?}");
    assert_eq!(fixture.list().await.connections, []);
}

#[tokio::test]
async fn an_added_server_without_a_sign_in_leaves_nothing_to_do() {
    let service = FakeService::start(vec![FakeTool::read("search", "ok")]).await;
    let fixture = Fixture::new(catalog_at(&[]));
    let id = fixture.add_server(service.url(), BOT).await;
    let ended = fixture.disconnect(&id).await.unwrap();
    assert_eq!(ended.manual_revocation, None);
    assert_eq!(ended.ended_grants.len(), 1);
    assert_eq!(fixture.list().await.connections, []);
}

#[tokio::test]
async fn turning_a_bot_off_leaves_the_connection_and_the_other_bots() {
    let service = linear(FakeSignIn::registering()).await;
    let (fixture, id) = used_by_two_bots(&service).await;
    fixture.set_level("bot_beta", &id, "off").await;
    assert_eq!(fixture.status().await, "active");
    assert!(fixture.execute(&id, "list_issues", json!({})).await.ok);
    assert_eq!(service.revocations().len(), 0);
}
