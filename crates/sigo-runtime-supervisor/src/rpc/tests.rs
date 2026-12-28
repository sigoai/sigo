use std::fs;

use sigo_channel::session::{SessionOptions, SessionRole};
use sigo_environment_store::{EndedLink, LinkEnd};
use sigo_protocol::runtime::v1::{
    GetLinkedIdentityRequest, GetSavedCoreSocketRequest, RuntimeHostServiceClient,
    RuntimeRelayPresence,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError};
use sigo_service_client::EnvironmentSigner;
use tokio::net::UnixStream;
use uuid::Uuid;

use super::*;

#[tokio::test]
async fn host_rechecks_link_and_selection_on_each_private_call() {
    let path = std::env::temp_dir().join(format!("sigo-runtime-host-{}", Uuid::new_v4()));
    let store = EnvironmentStore::new(&path);
    let (parent, child) = UnixStream::pair().unwrap();
    let parent =
        MuxSession::open_local_unix(parent, SessionRole::Initiator, SessionOptions::default())
            .unwrap();
    let child =
        MuxSession::open_local_unix(child, SessionRole::Responder, SessionOptions::default())
            .unwrap();
    let task = tokio::spawn(serve_runtime_requests(
        parent,
        path.clone(),
        CancellationToken::new(),
        None,
    ));
    let client = RuntimeHostServiceClient::new(RpcClient::new(child.clone()));
    let options = || RpcCallOptions {
        deadline_ms: 2000,
        ..Default::default()
    };
    let identity = || async {
        client
            .get_linked_identity(&GetLinkedIdentityRequest {}, options())
            .await
            .unwrap()
            .identity
    };
    let selection = || async {
        client
            .get_saved_core_socket(&GetSavedCoreSocketRequest {}, options())
            .await
            .unwrap()
            .socket
    };
    assert!(identity().await.is_none());
    assert!(selection().await.is_none());
    assert!(!path.exists());

    let key = EnvironmentSigner::generate().unwrap();
    let service = "https://sigo.example";
    let account = "account".parse().unwrap();
    store
        .set_environment_id(&"env-1".parse().unwrap())
        .await
        .unwrap();
    store.save_relay_identity(&key).await.unwrap();
    store
        .save_account_link(service, &account, None)
        .await
        .unwrap();
    let linked = identity().await.unwrap();
    assert_eq!(linked.environment_id, "env-1");
    assert_eq!(linked.service_origin, service);
    let request = AuthorizeRelayRequestRequest {
        identity: Some(linked),
        operation: Some(Operation::Presence(RuntimeRelayPresence {})),
        body_sha256: vec![9; 32],
    };
    let authorize = |request: &AuthorizeRelayRequestRequest| {
        let request = request.clone();
        let client = client.clone();
        async move { client.authorize_relay_request(&request, options()).await }
    };
    let signed = authorize(&request).await.unwrap();
    assert!(signed.authorization.starts_with("Sigo-Environment "));
    assert!(!format!("{signed:?}").contains(&signed.authorization));
    let mut invalid = request.clone();
    invalid.body_sha256.pop();
    assert!(authorize(&invalid).await.is_err());
    invalid = request.clone();
    invalid.operation = Some(Operation::AckDeliveryId("../other".to_owned()));
    assert!(authorize(&invalid).await.is_err());
    invalid = request.clone();
    invalid.identity.as_mut().unwrap().service_origin = "https://wrong.example".to_owned();
    assert!(matches!(
        authorize(&invalid).await,
        Err(RpcError::Status { .. })
    ));
    store.save_core_selection("/tmp/first.sock").await.unwrap();
    assert_eq!(selection().await.as_deref(), Some("/tmp/first.sock"));
    store.save_core_selection("/tmp/next.sock").await.unwrap();
    assert_eq!(selection().await.as_deref(), Some("/tmp/next.sock"));
    let row = store.read_active_account_link().await.unwrap().unwrap();
    store
        .mark_account_link_ended_cas(
            service,
            &account,
            row.linked_at,
            EndedLink::now(LinkEnd::Unlinked),
        )
        .await
        .unwrap();
    assert!(identity().await.is_none());
    assert!(authorize(&request).await.is_err());
    child.close("test complete");
    task.await.unwrap();
    fs::remove_dir_all(path).unwrap();
}
