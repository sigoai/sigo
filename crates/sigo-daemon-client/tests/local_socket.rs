#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::time::Duration;

use prost::Message;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon_client::{LocalClientError, LocalDaemonClient};
use sigo_host_state::{DAEMON_SOCKET_FILE, ensure_private_socket_dir};
use sigo_protocol::environment::v1::{
    GetAccountLinkStatusResponse, LinkedAccountInfo, PingResponse, core_management_service,
    environment_service,
};
use sigo_rpc::{Trailer, decode_open_header, encode_message_frame, encode_trailer_frame};
use tokio::net::UnixListener;
use uuid::Uuid;

#[tokio::test]
async fn local_daemon_client_connects_over_unix_socket_and_executes_ping() {
    let dir = PathBuf::from("/tmp").join(format!("sigo-daemon-client-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();

    // Missing socket reports permission/missing error cleanly.
    let missing = LocalDaemonClient::connect(&dir, Duration::from_millis(200))
        .await
        .err()
        .unwrap();
    assert!(matches!(missing, LocalClientError::Permissions(_)));

    let sock_path = dir.join(DAEMON_SOCKET_FILE);
    let listener = UnixListener::bind(&sock_path).unwrap();
    fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o600)).unwrap();

    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let session =
            MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())
                .unwrap();
        let rpc_stream = session.accept_stream().await.unwrap();
        let header = decode_open_header(&rpc_stream.options().metadata).unwrap();
        assert_eq!(header.method, environment_service::methods::PING);
        let _req_frame = rpc_stream.recv().await.unwrap();

        let body = PingResponse {}.encode_to_vec();
        rpc_stream.send(encode_message_frame(&body)).await.unwrap();
        rpc_stream
            .send(encode_trailer_frame(&Trailer::ok()))
            .await
            .unwrap();
        rpc_stream.close();

        for account_name in [Some("Ada".into()), None] {
            let stream = session.accept_stream().await.unwrap();
            let header = decode_open_header(&stream.options().metadata).unwrap();
            assert_eq!(
                header.method,
                core_management_service::methods::GET_ACCOUNT_LINK_STATUS
            );
            let _req_frame = stream.recv().await.unwrap();
            let body = GetAccountLinkStatusResponse {
                linked: Some(LinkedAccountInfo {
                    service: "https://api.sigo.test".into(),
                    account_id: "acct-1".into(),
                    account_name,
                }),
                login: None,
            }
            .encode_to_vec();
            stream.send(encode_message_frame(&body)).await.unwrap();
            stream
                .send(encode_trailer_frame(&Trailer::ok()))
                .await
                .unwrap();
            stream.close();
        }
    });

    let client = LocalDaemonClient::connect(&dir, Duration::from_secs(2))
        .await
        .unwrap();
    let () = client.ping(Duration::from_secs(2)).await.unwrap();
    for expected in [Some("Ada"), None] {
        let link = client
            .local_account_link(Duration::from_secs(2))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(link.account_name.as_deref(), expected);
    }
    client.close();
    server.await.unwrap();

    let _ = fs::remove_dir_all(&dir);
}
