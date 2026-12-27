mod support;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::mux_frames::StreamPriority;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_rpc::{
    OpenHeader, RpcCallOptions, RpcClient, RpcError, ServerPushStream, StatusCode, Trailer,
    decode_open_header, decode_response_frame, encode_message_frame, encode_open_header,
    encode_trailer_frame,
};
use support::{SERVICE, TestService, test_router};
use tokio::sync::oneshot;

/// Empty, truncated and overlong framing bytes fail with a typed status that names the defect
/// (SIGO-1173).
#[test]
fn malformed_framing_bytes_fail_with_a_status_naming_the_defect() {
    let message_of = |error: RpcError| match error {
        RpcError::Status {
            status, message, ..
        } => (status, message),
        other => panic!("expected a status error, got {other:?}"),
    };
    let invalid = StatusCode::InvalidArgument as i32;
    let internal = StatusCode::Internal as i32;

    let (status, message) = message_of(decode_open_header(&[]).unwrap_err());
    assert_eq!(
        (status, message.as_str()),
        (invalid, "Missing RPC OpenHeader metadata.")
    );
    // OpenHeader.method (field 1) promises 16 bytes and carries 2.
    let (status, message) = message_of(decode_open_header(&[0x0a, 0x10, b'/', b's']).unwrap_err());
    assert_eq!(status, invalid);
    assert!(
        message.starts_with("Invalid RPC OpenHeader metadata"),
        "{message}"
    );
    // A length field far beyond the input.
    let overlong = [0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f];
    let (status, message) = message_of(decode_open_header(&overlong).unwrap_err());
    assert_eq!(status, invalid);
    assert!(
        message.starts_with("Invalid RPC OpenHeader metadata"),
        "{message}"
    );

    let (status, message) = message_of(decode_response_frame(&[]).unwrap_err());
    assert_eq!(
        (status, message.as_str()),
        (internal, "Received empty RPC response frame.")
    );
    let truncated_trailer = [&[0x01][..], &overlong].concat();
    let (status, message) = message_of(decode_response_frame(&truncated_trailer).unwrap_err());
    assert_eq!(status, internal);
    assert!(
        message.starts_with("Failed to decode RPC Trailer"),
        "{message}"
    );
}

#[test]
fn open_header_and_trailer_wire_framing_round_trip() {
    let header = OpenHeader {
        method: "/sigo.environment.v1.EnvironmentService/Hello".into(),
        deadline_ms: 5000,
        trace_id: "trace-abc-123".into(),
    };
    let encoded = encode_open_header(&header);
    let decoded = decode_open_header(&encoded).unwrap();
    assert_eq!(decoded, header);

    let msg_frame = encode_message_frame(b"\x08\x01");
    assert_eq!(msg_frame[0], 0x00);
    assert_eq!(
        decode_response_frame(&msg_frame).unwrap(),
        sigo_rpc::ResponseFrame::Message(b"\x08\x01".to_vec())
    );

    let mut details = HashMap::new();
    details.insert("min_version".into(), "2.0.0".into());
    let trailer = Trailer::error(
        StatusCode::FailedPrecondition,
        "update_client",
        "Client version is too old.",
    )
    .with_details(details);
    let trailer_frame = encode_trailer_frame(&trailer);
    assert_eq!(trailer_frame[0], 0x01);
    assert_eq!(
        decode_response_frame(&trailer_frame).unwrap(),
        sigo_rpc::ResponseFrame::Trailer(trailer)
    );
}

#[test]
fn domain_kind_projects_to_the_same_status_with_or_without_a_trailer() {
    use sigo_types::error::{DomainError, ErrorKind};

    for (kind, status) in ErrorKind::ALL.into_iter().zip([
        StatusCode::Cancelled,
        StatusCode::InvalidArgument,
        StatusCode::DeadlineExceeded,
        StatusCode::NotFound,
        StatusCode::AlreadyExists,
        StatusCode::PermissionDenied,
        StatusCode::Unauthenticated,
        StatusCode::FailedPrecondition,
        StatusCode::Conflict,
        StatusCode::Unimplemented,
        StatusCode::Internal,
        StatusCode::Unavailable,
    ]) {
        assert_eq!(StatusCode::from(kind), status);
        let domain = DomainError::new(kind, "example", "Example.").with_detail("key", "value");
        assert_eq!(
            Trailer::from(domain),
            Trailer::error(status, "example", "Example.")
                .with_details(HashMap::from([("key".into(), "value".into())]))
        );
    }
}

#[tokio::test]
async fn unary_streaming_bidi_structured_trailer_reset_cancel_and_server_push() {
    let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );

    let client = RpcClient::new(client_session);

    // 5. Cancellation via mux RESET.
    let (started_tx, started_rx) = oneshot::channel();
    let (cancelled_tx, cancelled_rx) = oneshot::channel();
    let started_tx = Arc::new(std::sync::Mutex::new(Some(started_tx)));
    let cancelled_tx = Arc::new(std::sync::Mutex::new(Some(cancelled_tx)));

    let router = test_router(
        TestService::new(SERVICE)
            // 1. Unary echo + trace_id verification.
            .handle_unary_bytes("Echo", |req, ctx| async move {
                assert_eq!(ctx.trace_id.as_str(), "trace-echo");
                assert_eq!(ctx.deadline_ms, 5000);
                let mut out = b"echo:".to_vec();
                out.extend_from_slice(&req);
                Ok(out)
            })
            // 2. Structured error Trailer with domain_code and details.
            .handle_unary_bytes("NeedsApproval", |_req, _ctx| async move {
                let mut details = HashMap::new();
                details.insert("approval_id".into(), "apr-99".into());
                Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    "approval_required",
                    "Device approval required.",
                )
                .with_details(details))
            })
            // 3. Server streaming.
            .handle("Count", |req, resp, _ctx| async move {
                let body = req.recv_bytes().await.unwrap().unwrap();
                let count = body[0];
                for i in 0..count {
                    resp.send_bytes(&[i]).await.unwrap();
                }
                Ok(())
            })
            // 4. Bidirectional streaming.
            .handle("BidiUpper", |req, resp, _ctx| async move {
                while let Some(chunk) = req.recv_bytes().await.unwrap() {
                    let upper: Vec<u8> =
                        chunk.into_iter().map(|b| b.to_ascii_uppercase()).collect();
                    resp.send_bytes(&upper).await.unwrap();
                }
                Ok(())
            })
            .handle("WaitForever", move |req, _resp, ctx| {
                let started_tx = Arc::clone(&started_tx);
                let cancelled_tx = Arc::clone(&cancelled_tx);
                async move {
                    let _ = req.recv_bytes().await;
                    if let Some(tx) = started_tx.lock().unwrap().take() {
                        let _ = tx.send(());
                    }
                    ctx.cancelled().await;
                    if let Some(tx) = cancelled_tx.lock().unwrap().take() {
                        let _ = tx.send(());
                    }
                    Err(Trailer::error(StatusCode::Cancelled, "", "cancelled"))
                }
            }),
    );

    let _dispatch = router.spawn_dispatch(server_session.clone(), Arc::new("test"));

    // Test unary OK.
    let reply = client
        .unary_bytes(
            "/sigo.test.v1.Test/Echo",
            b"hello".to_vec(),
            RpcCallOptions {
                deadline_ms: 5000,
                trace_id: "trace-echo".into(),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(reply, b"echo:hello");

    // Test structured error Trailer.
    let err = client
        .unary_bytes(
            "/sigo.test.v1.Test/NeedsApproval",
            Vec::new(),
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    match err {
        RpcError::Status {
            status,
            domain_code,
            message,
            details,
        } => {
            assert_eq!(status, StatusCode::PermissionDenied as i32);
            assert_eq!(domain_code, "approval_required");
            assert_eq!(message, "Device approval required.");
            assert_eq!(
                details.get("approval_id").map(String::as_str),
                Some("apr-99")
            );
        }
        other => panic!("unexpected error: {other:?}"),
    }

    // Test unimplemented method.
    let err = client
        .unary_bytes(
            "/sigo.test.v1.Test/Missing",
            Vec::new(),
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        RpcError::Status { status, .. } if status == StatusCode::Unimplemented as i32
    ));

    // Test server streaming.
    let mut sstream = client
        .server_stream_bytes(
            "/sigo.test.v1.Test/Count",
            vec![4],
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let mut items = Vec::new();
    while let Some(item) = sstream.recv_response_bytes().await.unwrap() {
        items.push(item);
    }
    assert_eq!(items, vec![vec![0], vec![1], vec![2], vec![3]]);

    // Test bidirectional streaming.
    let mut bidi = client
        .open_call("/sigo.test.v1.Test/BidiUpper", RpcCallOptions::default())
        .unwrap();
    bidi.send_request_bytes(b"foo".to_vec()).await.unwrap();
    assert_eq!(bidi.recv_response_bytes().await.unwrap().unwrap(), b"FOO");
    bidi.send_request_bytes(b"bar".to_vec()).await.unwrap();
    assert_eq!(bidi.recv_response_bytes().await.unwrap().unwrap(), b"BAR");
    bidi.close_requests();
    assert!(bidi.recv_response_bytes().await.unwrap().is_none());

    // Test RESET cancels server handler.
    let call = client
        .open_call("/sigo.test.v1.Test/WaitForever", RpcCallOptions::default())
        .unwrap();
    call.send_request_bytes(b"go".to_vec()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), started_rx)
        .await
        .unwrap()
        .unwrap();
    call.cancel();
    tokio::time::timeout(Duration::from_secs(2), cancelled_rx)
        .await
        .expect("server handler must be cancelled by RESET")
        .unwrap();

    // Test server-initiated push stream (even stream ID = 2).
    let push = ServerPushStream::open(
        &server_session,
        "/sigo.inbox.v1.InboxService/Watch",
        "early-trace",
        StreamPriority::Metadata,
        false,
    )
    .unwrap();
    assert_eq!(push.stream_id() % 2, 0);
    assert_eq!(push.stream_id(), 2);
    let push_task = tokio::spawn(async move {
        push.send_bytes(b"snapshot-1").await.unwrap();
        push.finish_ok().await.unwrap();
    });

    let mut received_push =
        tokio::time::timeout(Duration::from_secs(2), client.accept_server_stream())
            .await
            .unwrap()
            .unwrap();
    assert_eq!(received_push.stream_id(), 2);
    assert_eq!(
        received_push.header().method,
        "/sigo.inbox.v1.InboxService/Watch"
    );
    assert_eq!(received_push.header().trace_id, "early-trace");
    assert_eq!(
        received_push.recv_response_bytes().await.unwrap().unwrap(),
        b"snapshot-1"
    );
    assert!(received_push.recv_response_bytes().await.unwrap().is_none());
    push_task.await.unwrap();
}

#[tokio::test]
async fn routed_sessions_can_call_back_before_replying() {
    let (host, runtime) = support::session_pair();
    let client = RpcClient::for_routed_session(host.clone());
    let callback = RpcClient::for_routed_session(runtime.clone());
    let host_router = test_router(
        TestService::new(SERVICE).handle_unary_bytes("Echo", |req, _| async move { Ok(req) }),
    );
    let runtime_router = test_router(TestService::new(SERVICE).handle_unary_bytes(
        "Call",
        move |req, _| {
            let callback = callback.clone();
            async move {
                callback
                    .unary_bytes("/sigo.test.v1.Test/Echo", req, RpcCallOptions::default())
                    .await
                    .map_err(|_| {
                        Trailer::error(StatusCode::Unavailable, "callback", "Callback failed.")
                    })
            }
        },
    ));
    let host_task = host_router.spawn_dispatch(host.clone(), Arc::new("host"));
    let runtime_task = runtime_router.spawn_dispatch(runtime, Arc::new("runtime"));
    let result = tokio::time::timeout(
        Duration::from_secs(2),
        client.unary_bytes(
            support::METHOD,
            b"reverse".to_vec(),
            RpcCallOptions::default(),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(result, b"reverse");
    host.close("test complete");
    host_task.await.unwrap();
    runtime_task.await.unwrap();
}

#[tokio::test]
async fn one_router_serves_streams_from_independent_sessions() {
    let router = test_router(
        TestService::new(SERVICE).handle_unary_bytes("Echo", |req, _ctx| async move { Ok(req) }),
    );

    for payload in [b"first".to_vec(), b"second".to_vec()] {
        let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let client = RpcClient::new(MuxSession::open_local(
            client_carrier,
            SessionRole::Initiator,
            SessionOptions::default(),
        ));
        let server_session = MuxSession::open_local(
            server_carrier,
            SessionRole::Responder,
            SessionOptions::default(),
        );
        let router = Arc::clone(&router);
        let serving = tokio::spawn(async move {
            let stream = server_session.accept_stream().await.unwrap();
            router.dispatch_stream(stream, &"test").await;
            server_session
        });
        let reply = client
            .unary_bytes(
                "/sigo.test.v1.Test/Echo",
                payload.clone(),
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(reply, payload);
        serving.await.unwrap();
    }
}

#[tokio::test]
async fn response_sink_from_push_sends_typed_messages_on_server_initiated_stream() {
    let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let client = RpcClient::new(client_session);

    let push = ServerPushStream::open(
        &server_session,
        "/sigo.terminals.v1.InboxService/StreamInbox",
        "push-trace",
        StreamPriority::Metadata,
        false,
    )
    .unwrap();
    let sink = sigo_rpc::ResponseSink::<OpenHeader>::from_push(push.clone());
    let expected = OpenHeader {
        method: "/sigo.terminals.v1.InboxService/StreamInbox".to_owned(),
        deadline_ms: 0,
        trace_id: "frame-1".to_owned(),
    };
    let sent = expected.clone();
    let push_task = tokio::spawn(async move {
        sink.send(&sent).await.unwrap();
        push.finish_ok().await.unwrap();
    });

    let mut received = tokio::time::timeout(Duration::from_secs(2), client.accept_server_stream())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(received.stream_id() % 2, 0);
    let frame: OpenHeader = received.recv_response().await.unwrap().unwrap();
    assert_eq!(frame, expected);
    assert!(
        received
            .recv_response::<OpenHeader>()
            .await
            .unwrap()
            .is_none()
    );
    push_task.await.unwrap();
}
