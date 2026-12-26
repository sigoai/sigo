mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use sigo_access::{DaemonAuthorizer, DeviceId, RelayDeviceContext, SessionCaller};
use sigo_environment_store::EnvironmentStore;
use sigo_explainers::{
    ExplainerHost, ExplainerOutbox, Explainers, NativeCallers, PublicationCredential,
};
use sigo_protocol::explainers::v1::{
    DecidePublicationConsentRequest, DecidePublicationConsentResponse,
    GetPublicationConsentRequest, GetPublicationConsentResponse, SubmitPublicationRequest,
    SubmitPublicationResponse, decide_publication_consent_request::Choice,
    explainer_publication_service::methods, submit_publication_response::Outcome,
};
use sigo_protocol::files::v1::{
    AuthorizeFollowUpRequest, AuthorizeFollowUpResponse, source_comparison_service,
};
use sigo_rpc::{RpcCallOptions, RpcError, RpcRouter};
use sigo_types::error::codes;
use sigo_types::peer::PeerCredentials;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::watch;

#[tokio::test]
async fn authorize_follow_up_rejects_untrusted_relay_before_remote_write_gate_and_after_logout() {
    let base = PathBuf::from("/tmp").join(format!("sigo-auth-followup-{}", uuid::Uuid::new_v4()));
    let state_dir = base.join("state");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    let state = common::host(&state_dir, false);
    assert!(!state.allow_remote_writes);

    let access = state.access.clone();
    let explainers = Explainers::new(state, None, watch::channel(0).1);
    let router =
        Arc::new(explainers.register(RpcRouter::new(DaemonAuthorizer::new(access.clone(), false))));

    // 1. An untrusted/pending Relay device must get session_required (Unauthenticated),
    //    never probing allow_remote_writes (PermissionDenied).
    let (untrusted_ctx, _logout_rx, _rev_rx) = RelayDeviceContext::new(
        "1111111111111111111111111111111111111111111111111111111111111111"
            .parse::<DeviceId>()
            .unwrap(),
        [9u8; sigo_channel::limits::POINT_SIZE],
        "env-key".to_owned(),
        None,
        None,
        None,
    );
    let client = connect(&router, SessionCaller::Relay(Arc::clone(&untrusted_ctx)));
    let request = AuthorizeFollowUpRequest {
        operation_id: "op-1".into(),
        account_id: "acct".into(),
        intent_digest: "A".repeat(43),
        repository_identity: "a".repeat(64),
        commit: "b".repeat(40),
        agent: "codex".into(),
    };
    let err = client
        .unary::<_, AuthorizeFollowUpResponse>(
            source_comparison_service::methods::AUTHORIZE_FOLLOW_UP,
            &request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        RpcError::Status { status, ref domain_code, .. }
            if status == sigo_rpc::StatusCode::Unauthenticated as i32
                && domain_code == codes::SESSION_REQUIRED
    ));
    drop(client);

    // 2. A trusted Relay device gets PermissionDenied / remote_write_disabled on
    //    allow_remote_writes = false, and after Logout it immediately drops back to
    //    session_required.
    let device_id: DeviceId = "2222222222222222222222222222222222222222222222222222222222222222"
        .parse()
        .unwrap();
    common::trust_device(&state_dir, &access, &device_id).await;
    let watch = access.watch_device(&device_id);
    let added_at = access.device_enrollment(&device_id).await.unwrap();
    let (trusted_ctx, _logout_rx, _rev_rx) = RelayDeviceContext::new(
        device_id,
        [8u8; sigo_channel::limits::POINT_SIZE],
        "env-key".to_owned(),
        None,
        None,
        Some((watch, added_at)),
    );
    let client = connect(&router, SessionCaller::Relay(Arc::clone(&trusted_ctx)));
    let err = client
        .unary::<_, AuthorizeFollowUpResponse>(
            source_comparison_service::methods::AUTHORIZE_FOLLOW_UP,
            &request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        RpcError::Status { status, ref domain_code, .. }
            if status == sigo_rpc::StatusCode::PermissionDenied as i32
                && domain_code == codes::REMOTE_WRITE_DISABLED
    ));

    assert!(trusted_ctx.logout(&access, None));
    assert!(!trusted_ctx.is_active_trusted(&access));
    let err = client
        .unary::<_, AuthorizeFollowUpResponse>(
            source_comparison_service::methods::AUTHORIZE_FOLLOW_UP,
            &request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        RpcError::Status { status, ref domain_code, .. }
            if status == sigo_rpc::StatusCode::Unauthenticated as i32
                && domain_code == codes::SESSION_REQUIRED
    ));

    drop(client);
    let _ = fs::remove_dir_all(&base);
}

struct Host {
    client: sigo_rpc::RpcClient,
    outbox: ExplainerOutbox,
    shutdown: watch::Sender<bool>,
    _link: watch::Sender<u64>,
}

impl Host {
    async fn start(dir: &Path, online: bool) -> Self {
        let host = common::host(dir, false);
        let authorizer = DaemonAuthorizer::new(host.access.clone(), false);
        let (shutdown, stop) = watch::channel(false);
        let (link, changes) = watch::channel(0);
        let credential = online.then(|| -> sigo_explainers::CredentialReader {
            Arc::new(|_| {
                Box::pin(async {
                    Some(PublicationCredential {
                        account_id: "owner".parse().unwrap(),
                        bearer: "fixture".to_owned().into(),
                    })
                })
            })
        });
        let outbox = ExplainerOutbox::start(
            host.environment.clone(),
            credential,
            stop,
            changes.clone(),
            Arc::new(|_| {}),
        )
        .await
        .unwrap();
        let services = Explainers::new(host, Some(outbox.clone()), changes);
        let router = Arc::new(services.register(RpcRouter::new(authorizer)));
        let client = connect(
            &router,
            SessionCaller::Local(PeerCredentials {
                is_local_owner: true,
                ..PeerCredentials::non_owner()
            }),
        );
        Self {
            client,
            outbox,
            shutdown,
            _link: link,
        }
    }

    async fn stop(self) {
        drop(self.client);
        self.shutdown.send(true).unwrap();
        self.outbox.shutdown().await;
    }

    async fn pending(&self) -> GetPublicationConsentResponse {
        self.client
            .unary(
                methods::GET_PUBLICATION_CONSENT,
                &GetPublicationConsentRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn an_offline_publication_survives_restart_and_requires_consent_once() {
    let dir = std::env::temp_dir().join(format!("sigo-publication-{}", uuid::Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let environment = EnvironmentStore::new(&dir);
    environment.load_or_create_environment_id().await.unwrap();
    environment
        .save_account_link(&origin, &"owner".parse().unwrap(), None)
        .await
        .unwrap();

    let offline = Host::start(&dir, false).await;
    let request = SubmitPublicationRequest {
        title: "Offline guide".into(),
        html: "<html><body>Offline guide</body></html>".into(),
        source_note: "The local guide".into(),
        ..Default::default()
    };
    let submitted: SubmitPublicationResponse = offline
        .client
        .unary(
            methods::SUBMIT_PUBLICATION,
            &request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(submitted.outcome, Outcome::WaitingForOwner as i32);
    let consent = offline.pending().await.pending.unwrap();
    assert_eq!(consent.title, "Offline guide");
    offline.stop().await;

    let online = Host::start(&dir, true).await;
    assert_eq!(online.pending().await.pending.unwrap().id, consent.id);
    let _: DecidePublicationConsentResponse = online
        .client
        .unary(
            methods::DECIDE_PUBLICATION_CONSENT,
            &DecidePublicationConsentRequest {
                id: consent.id,
                choice: Choice::KeepOnSigo as i32,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();

    let (mut socket, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
        .await
        .unwrap()
        .unwrap();
    let mut bytes = vec![];
    let mut buf = [0; 4096];
    while !bytes.ends_with(b"}") {
        let size = tokio::time::timeout(Duration::from_secs(5), socket.read(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert_ne!(size, 0);
        bytes.extend_from_slice(&buf[..size]);
    }
    let body = String::from_utf8(bytes).unwrap();
    assert!(body.contains(&submitted.publish_id));
    assert!(body.contains("Offline guide"));
    let response = r#"{"id":"0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10","version":2,"thumbnail":1}"#;
    let http = format!(
        "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",
        response.len()
    );
    socket.write_all(http.as_bytes()).await.unwrap();
    drop(socket);
    assert!(online.pending().await.pending.is_none());
    online.stop().await;
    fs::remove_dir_all(dir).unwrap();
}

fn connect(
    router: &Arc<RpcRouter<DaemonAuthorizer>>,
    caller: SessionCaller,
) -> sigo_rpc::RpcClient {
    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};

    let (server, client) = tokio::net::UnixStream::pair().unwrap();
    let server =
        MuxSession::open_local_unix(server, SessionRole::Responder, SessionOptions::default())
            .unwrap();
    let router = Arc::clone(router);
    tokio::spawn(async move {
        router
            .serve_session(
                server,
                Arc::new(caller),
                tokio_util::sync::CancellationToken::new(),
            )
            .await;
    });
    sigo_rpc::RpcClient::new(
        MuxSession::open_local_unix(client, SessionRole::Initiator, SessionOptions::default())
            .unwrap(),
    )
}
