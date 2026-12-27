//! What the owner is asked for when a Bot lacks a service, and when that is done.

use std::sync::atomic::Ordering;

use serde_json::json;
use sigo_connectors::test_support::{FakeService, FakeSignIn, FakeTool, catalog_at};
use sigo_connectors::{AccessStanding, AccessStep, MissingAccess, WantedAccess};
use sigo_types::id::ConnectionId;

use crate::sign_in::{linear, sign_in, sign_in_to};
use crate::support::{BOT, Fixture, paste_token};

const OTHER_BOT: &str = "bot_beta";

fn service(id: &str) -> WantedAccess {
    WantedAccess::Service(id.parse().unwrap())
}

fn connection(id: &str) -> WantedAccess {
    WantedAccess::Connection(id.parse().unwrap())
}

/// A sign-in to Linear that `BOT` uses.
async fn connected() -> (FakeService, Fixture, String) {
    let linear = linear(FakeSignIn::registering()).await;
    let fixture = Fixture::new(catalog_at(&[("linear", &linear)])).await;
    let id = sign_in(&fixture, &linear).await.connection.unwrap().id;
    (linear, fixture, id)
}

/// The service ends the sign-in, and a call finds out.
async fn end_sign_in(linear: &FakeService, fixture: &Fixture, id: &str) {
    linear.end_sign_ins();
    let answer = fixture.execute(id, "list_issues", json!({})).await;
    assert_eq!(answer.code, "connection_reauth_required", "{answer:?}");
}

#[tokio::test]
async fn a_service_that_works_for_the_bot_needs_nothing() {
    let (_linear, fixture, id) = connected().await;
    assert_eq!(fixture.missing(BOT, service("linear")).await, None);
    assert_eq!(fixture.missing(BOT, connection(&id)).await, None);
}

#[tokio::test]
async fn a_service_without_a_connection_has_to_be_connected() {
    let (_linear, fixture, _) = connected().await;
    let github = FakeService::start(vec![FakeTool::read(
        "get_me",
        r#"{"login":"zio-314","id":7}"#,
    )])
    .await;
    let empty = Fixture::new(catalog_at(&[("github", &github)])).await;
    let missing = empty.missing(BOT, service("github")).await.unwrap();
    assert_eq!(missing.step, AccessStep::Connect);
    assert_eq!(missing.service, "GitHub");
    assert_eq!(missing.connection_id, None);
    assert_eq!(empty.standing(&missing).await, AccessStanding::StillMissing);

    empty
        .connect_token(paste_token("github", "token"))
        .await
        .unwrap();
    assert_eq!(empty.standing(&missing).await, AccessStanding::Granted);

    // Nothing to connect that the catalog does not have.
    assert_eq!(fixture.missing(BOT, service("nowhere")).await, None);
}

#[tokio::test]
async fn a_sign_in_that_ended_has_to_be_renewed() {
    let (linear, fixture, id) = connected().await;
    end_sign_in(&linear, &fixture, &id).await;

    let missing = fixture.missing(BOT, connection(&id)).await.unwrap();
    assert_eq!(missing.step, AccessStep::Reconnect);
    assert_eq!(missing.service, "Linear");
    assert_eq!(
        missing.connection_id.as_ref().map(ConnectionId::as_str),
        Some(&*id)
    );
    assert_eq!(
        fixture.missing(BOT, service("linear")).await.as_ref(),
        Some(&missing)
    );
    assert_eq!(
        fixture.standing(&missing).await,
        AccessStanding::StillMissing
    );

    sign_in_to(&fixture, &linear, "linear", Some(&id)).await;
    assert_eq!(fixture.standing(&missing).await, AccessStanding::Granted);
}

#[tokio::test]
async fn a_connection_that_the_bot_may_not_use_has_to_be_turned_on() {
    let (_linear, fixture, id) = connected().await;
    let wanted = WantedAccess::Connection(id.parse().unwrap());
    let missing = fixture.missing(OTHER_BOT, wanted).await.unwrap();
    assert_eq!(missing.step, AccessStep::TurnOn);
    assert_eq!(
        fixture.missing(OTHER_BOT, service("linear")).await.as_ref(),
        Some(&missing)
    );
    assert_eq!(
        fixture.standing_for(OTHER_BOT, &missing).await,
        AccessStanding::StillMissing
    );
    fixture.set_level(OTHER_BOT, &id, "write").await;
    assert_eq!(
        fixture.standing_for(OTHER_BOT, &missing).await,
        AccessStanding::Granted
    );
}

#[tokio::test]
async fn an_ended_sign_in_that_the_bot_may_not_use_is_connected_again() {
    let (linear, fixture, id) = connected().await;
    end_sign_in(&linear, &fixture, &id).await;
    let missing = fixture.missing(OTHER_BOT, service("linear")).await.unwrap();
    assert_eq!(missing.step, AccessStep::Connect);
    assert_eq!(
        missing.connection_id.as_ref().map(ConnectionId::as_str),
        Some(&*id)
    );

    // Turned on alone, it still does not work.
    fixture.set_level(OTHER_BOT, &id, "write").await;
    assert_eq!(
        fixture.standing_for(OTHER_BOT, &missing).await,
        AccessStanding::StillMissing
    );
    sign_in_to(&fixture, &linear, "linear", Some(&id)).await;
    assert_eq!(
        fixture.standing_for(OTHER_BOT, &missing).await,
        AccessStanding::Granted
    );
}

#[tokio::test]
async fn turning_off_and_disconnecting_withdraw_what_was_asked() {
    let (linear, fixture, id) = connected().await;
    end_sign_in(&linear, &fixture, &id).await;
    let reconnect = fixture.missing(BOT, connection(&id)).await.unwrap();

    fixture.set_level(BOT, &id, "off").await;
    let withdrawn = |why: &str| AccessStanding::Withdrawn(why.to_owned());
    assert_eq!(
        fixture.standing(&reconnect).await,
        withdrawn("Linear was turned off for this Bot.")
    );

    let turn_on = MissingAccess {
        step: AccessStep::TurnOn,
        ..reconnect.clone()
    };
    fixture.disconnect(&id).await.unwrap();
    for missing in [&reconnect, &turn_on] {
        assert_eq!(
            fixture.standing(missing).await,
            withdrawn("Linear was disconnected.")
        );
    }
    // Somebody can still sign in to the service.
    let connect = MissingAccess {
        step: AccessStep::Connect,
        ..reconnect
    };
    assert_eq!(
        fixture.standing(&connect).await,
        AccessStanding::StillMissing
    );
}

#[tokio::test]
async fn an_account_that_the_owner_replaced_is_not_asked_for() {
    let github = FakeService::start(vec![FakeTool::read("list", "ok")]).await;
    let fixture = Fixture::new(catalog_at(&[("github", &github)])).await;
    let connect = || fixture.connect_token(paste_token("github", "token"));
    let first = connect().await.unwrap().connection.unwrap().id;
    connect().await.unwrap();
    assert_eq!(fixture.missing(BOT, connection(&first)).await, None);
}

#[tokio::test]
async fn an_added_server_is_named_by_its_host() {
    let server = FakeService::start(vec![FakeTool::read("read_page", "ok")]).await;
    let fixture = Fixture::new(vec![]).await;
    let id = fixture.add_server(server.url(), BOT).await;
    let missing = fixture.missing(OTHER_BOT, connection(&id)).await.unwrap();
    assert_eq!(missing.step, AccessStep::TurnOn);
    assert_eq!(missing.connector_id.as_str(), "mcp");
    assert_eq!(missing.service, "127.0.0.1");
    assert_eq!(missing.account, None);
    fixture.disconnect(&id).await.unwrap();
    assert!(matches!(
        fixture.standing_for(OTHER_BOT, &missing).await,
        AccessStanding::Withdrawn(_)
    ));
}

#[tokio::test]
async fn every_change_of_access_is_announced() {
    let (linear, fixture, id) = connected().await;
    let changes = fixture.count_changes();
    let mut seen = 0;
    let mut announced = |what: &str| {
        let now = changes.load(Ordering::SeqCst);
        assert!(now > seen, "{what} was not announced");
        seen = now;
    };
    fixture.set_level(BOT, &id, "read").await;
    announced("a level");
    end_sign_in(&linear, &fixture, &id).await;
    announced("the end of a sign-in");
    sign_in_to(&fixture, &linear, "linear", Some(&id)).await;
    announced("a new sign-in");
    fixture.disconnect(&id).await.unwrap();
    announced("a disconnect");
}
