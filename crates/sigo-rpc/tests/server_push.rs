mod support;

use std::error::Error;
use std::time::Duration;

use sigo_channel::mux_frames::StreamPriority;
use sigo_channel::session::MuxSession;
use sigo_rpc::{OpenHeader, RpcClient, ServerPushStream};

fn push(server: &MuxSession) -> ServerPushStream {
    ServerPushStream::open(
        server,
        "/test/Push",
        "trace",
        StreamPriority::Control,
        false,
    )
    .unwrap()
}

#[tokio::test]
async fn malformed_push_message_preserves_its_decode_source_and_display() {
    let (session, server) = support::session_pair();
    let client = RpcClient::new(session);
    let sender = push(&server);
    sender.send_bytes(&[0x80]).await.unwrap();
    let mut call = tokio::time::timeout(Duration::from_secs(2), client.accept_server_stream())
        .await
        .unwrap()
        .unwrap();
    let error = call.recv_response::<OpenHeader>().await.unwrap_err();
    assert!(error.source().unwrap().is::<prost::DecodeError>());
    assert_eq!(
        error.to_string(),
        "RPC protocol error: failed to decode response protobuf: failed to decode Protobuf message: invalid varint"
    );
}

#[tokio::test]
async fn excess_pending_pushes_reset_and_acceptance_recovers() {
    use sigo_channel::limits::MAX_STREAMS;

    let (session, server) = support::session_pair();
    let client = RpcClient::new(session);
    // RESET releases the mux slot while the pending push still occupies a queue slot.
    for _ in 0..MAX_STREAMS {
        let sender = push(&server);
        sender.send_bytes(b"snapshot").await.unwrap();
        sender.reset();
    }
    let overflow = push(&server);
    tokio::time::timeout(Duration::from_secs(2), overflow.cancelled())
        .await
        .unwrap();

    tokio::time::timeout(Duration::from_secs(2), async {
        for _ in 0..MAX_STREAMS {
            assert!(client.accept_server_stream().await.is_some());
        }
    })
    .await
    .unwrap();
    let next = push(&server);
    let mut received = tokio::time::timeout(Duration::from_secs(2), client.accept_server_stream())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(received.stream_id(), next.stream_id());
    next.reset();
    let error = received.recv_response_bytes().await.unwrap_err();
    assert!(
        error
            .source()
            .unwrap()
            .is::<sigo_channel::error::MuxError>()
    );
    assert_eq!(error.to_string(), "Stream reset.");
    drop(received);
    drop(client);

    let abandoned = push(&server);
    tokio::time::timeout(Duration::from_secs(2), abandoned.cancelled())
        .await
        .unwrap();
}
