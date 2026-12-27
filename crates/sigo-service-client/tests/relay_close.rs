//! A local close of a Relay data channel must not lose the frames sent right before it.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use sigo_service_client::RelayDataChannel;
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::{Message, protocol::Role};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

/// A paired channel and the Relay end of its socket.
async fn paired_channel() -> (RelayDataChannel, WebSocketStream<TcpStream>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tcp = TcpStream::connect(listener.local_addr().unwrap())
        .await
        .unwrap();
    let (peer, _) = listener.accept().await.unwrap();
    let stream =
        WebSocketStream::from_raw_socket(MaybeTlsStream::Plain(tcp), Role::Client, None).await;
    let mut relay = WebSocketStream::from_raw_socket(peer, Role::Server, None).await;
    let mut channel = RelayDataChannel::from_stream(stream);
    relay.send(Message::text("paired")).await.unwrap();
    channel
        .wait_paired(Some(Duration::from_secs(2)))
        .await
        .unwrap();
    (channel, relay)
}

#[tokio::test]
async fn a_local_close_waits_until_the_peer_received_the_last_frame() {
    let (channel, mut relay) = paired_channel().await;
    let (sender, _receiver, closer) = channel.split();
    sender.send(vec![7]).await.unwrap();
    closer.close("device revoked");

    let frame = relay.next().await.unwrap().unwrap();
    assert_eq!(frame, Message::binary(vec![7]));
    // Input that nobody reads any more must not end the wait.
    relay.send(Message::binary(vec![1])).await.unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(100), relay.next())
            .await
            .is_err(),
        "the socket closed before the peer received the last frame"
    );

    relay.send(Message::text("received")).await.unwrap();
    let end = tokio::time::timeout(Duration::from_secs(1), relay.next())
        .await
        .expect("the socket must close once the last frame is received");
    assert!(matches!(end, Some(Ok(Message::Close(_)))), "{end:?}");
}

#[tokio::test]
async fn a_peer_that_never_confirms_cannot_keep_a_closed_channel_open() {
    let (channel, mut relay) = paired_channel().await;
    let (sender, _receiver, closer) = channel.split();
    sender.send(vec![7]).await.unwrap();
    closer.close("device revoked");
    assert!(matches!(relay.next().await, Some(Ok(Message::Binary(_)))));
    let end = tokio::time::timeout(Duration::from_secs(5), relay.next())
        .await
        .expect("an unconfirmed frame must not hold the socket");
    assert!(matches!(end, Some(Ok(Message::Close(_)))), "{end:?}");
}
