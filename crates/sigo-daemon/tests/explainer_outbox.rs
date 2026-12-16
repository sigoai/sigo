use sigo_daemon::explainer_outbox::store::{Outbox, Publication, Scope, Stage, SubmitOutcome};
use sigo_service_client::explainers::ExplainerPublication;
use uuid::Uuid;

#[test]
fn keeps_a_sealed_intent_across_restart_until_a_receipt_arrives() {
    let dir = std::env::temp_dir().join(format!("sigo-explainer-test-{}", Uuid::new_v4()));
    let scope = Scope {
        service: "https://service.example".into(),
        account: "account-1".into(),
        environment: "computer-1".into(),
    };
    let first = Uuid::new_v4().to_string();
    let second = Uuid::new_v4().to_string();
    let input = Publication {
        html: "<h1>私有</h1>".into(),
        title: "Example".into(),
        source_note: "Public interface fixture.".into(),
        ..Default::default()
    };

    let store = Outbox::open(&dir).unwrap();
    assert_eq!(
        store.submit(&scope, &first, &input).unwrap(),
        SubmitOutcome::WaitingForOwner
    );
    assert_eq!(
        store.submit(&scope, &second, &input).unwrap(),
        SubmitOutcome::WaitingForOwner
    );
    assert!(store.next(&scope, 100).unwrap().is_none());
    let request = store.pending(&scope).unwrap().unwrap();
    let different = Scope {
        account: "different-account".into(),
        ..scope.clone()
    };
    assert!(!store.decide(&different, &request.id, true).unwrap());
    assert!(store.decide(&scope, &request.id, true).unwrap());
    let current = store.next(&scope, 100).unwrap().unwrap();
    assert_eq!(current.id, first);
    assert_eq!(current.stage, Stage::Raw);
    store.seal(&scope, &first, "<h1>Sealed</h1>").unwrap();
    store.defer(&scope, &first, 150).unwrap();
    drop(store);

    let store = Outbox::open(&dir).unwrap();
    let replacement = Publication {
        html: "<h1>Do not replace the saved revision</h1>".into(),
        ..input.clone()
    };
    assert_eq!(
        store.submit(&scope, &first, &replacement).unwrap(),
        SubmitOutcome::AlreadyQueued
    );
    assert!(store.next(&scope, 149).unwrap().is_none());
    let replay = store.next(&scope, 150).unwrap().unwrap();
    assert_eq!(replay.id, first);
    assert_eq!(replay.stage, Stage::Sealed);
    assert_eq!(replay.input.html, "<h1>Sealed</h1>");
    assert_eq!(replay.input.title, input.title);
    assert_eq!(replay.input.source_note, input.source_note);
    assert!(store.pending(&scope).unwrap().is_none());
    assert!(!store.decide(&scope, &request.id, false).unwrap());

    let receipt = ExplainerPublication {
        id: Uuid::new_v4().to_string(),
        version: 1,
        warning: None,
    };
    store.complete(&scope, &first, &receipt).unwrap();
    assert_eq!(store.next(&scope, 150).unwrap().unwrap().id, second);
    drop(store);
    std::fs::remove_dir_all(dir).unwrap();
}
