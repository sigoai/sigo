use std::sync::Arc;
use tokio_util::sync::CancellationToken;

use sigo_access::{RelayDeviceContext, SessionCaller};
use sigo_environment_store::EnvironmentStore;
use sigo_explainers::{ExplainerOutbox, sees_publications};
use tokio::sync::watch;

#[tokio::test]
async fn relinking_fences_an_existing_publication_session() {
    let dir = std::env::temp_dir().join(format!("sigo-publication-{}", uuid::Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let environment = EnvironmentStore::new(&dir);
    environment.load_or_create_environment_id().await.unwrap();
    environment
        .save_account_link("https://service.example", &"owner-1".parse().unwrap(), None)
        .await
        .unwrap();

    let stop = CancellationToken::new();
    let shutdown = stop.clone();
    let (_link, changes) = watch::channel(0);
    let outbox = ExplainerOutbox::start(
        environment.clone(),
        None,
        shutdown,
        changes,
        Arc::new(|_| {}),
    )
    .await
    .unwrap();
    let (device, _, _) = RelayDeviceContext::new(
        "1".repeat(64).parse().unwrap(),
        [9; 65],
        "key".into(),
        None,
        None,
        None,
    );
    let caller = SessionCaller::Relay(Arc::clone(&device));
    assert!(!sees_publications(&environment, &caller).await);
    outbox.attach_session(&device).await;
    assert!(sees_publications(&environment, &caller).await);
    environment
        .save_account_link("https://service.example", &"owner-2".parse().unwrap(), None)
        .await
        .unwrap();
    assert!(!sees_publications(&environment, &caller).await);

    stop.cancel();
    outbox.shutdown().await;
    std::fs::remove_dir_all(dir).unwrap();
}
