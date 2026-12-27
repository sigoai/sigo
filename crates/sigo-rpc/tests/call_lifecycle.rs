//! Deadlines, cancellation, and trace propagation of served calls (ADR-0081 section 5).

mod support;

use std::sync::Arc;
use std::time::Duration;

use sigo_rpc::{
    ResponseFrame, RpcCallOptions, RpcClient, StatusCode, current_trace_id, run_to_completion,
};
use support::{
    METHOD, SERVICE, TestService, open_raw_call, read_frames, session_pair, test_router,
};
use tokio::sync::mpsc;

/// Reports when a handler future is dropped.
struct DropProbe(mpsc::UnboundedSender<&'static str>);

impl Drop for DropProbe {
    fn drop(&mut self) {
        let _ = self.0.send("dropped");
    }
}

fn statuses(frames: &[ResponseFrame]) -> Vec<Option<StatusCode>> {
    frames
        .iter()
        .map(|frame| match frame {
            ResponseFrame::Message(_) => None,
            ResponseFrame::Trailer(trailer) => Some(trailer.status_code()),
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn expiry_drops_the_handler_and_sends_only_a_deadline_trailer() {
    let (client, server_session) = session_pair();
    let (events_tx, mut events) = mpsc::unbounded_channel();
    let router = test_router(TestService::new(SERVICE).handle_unary_bytes(
        "Call",
        move |_request, ctx| {
            let events = events_tx.clone();
            async move {
                let _probe = DropProbe(events.clone());
                let child_ctx = ctx.clone();
                tokio::spawn(async move {
                    child_ctx.cancelled().await;
                    let _ = events.send("cancelled");
                });
                std::future::pending().await
            }
        },
    ));
    let _dispatch = router.spawn_dispatch(server_session, Arc::new("test"));

    let started = tokio::time::Instant::now();
    let stream = open_raw_call(&client, 100, "expiry").await;
    let frames = read_frames(&stream).await;
    assert_eq!(statuses(&frames), [Some(StatusCode::DeadlineExceeded)]);
    assert_eq!(started.elapsed().as_millis() / 10, 10);
    let mut seen = [events.recv().await.unwrap(), events.recv().await.unwrap()];
    seen.sort_unstable();
    assert_eq!(seen, ["cancelled", "dropped"]);
}

#[tokio::test(start_paused = true)]
async fn a_handler_that_stops_on_cancellation_cannot_turn_expiry_into_ok() {
    let (client, server_session) = session_pair();
    let router = test_router(TestService::new(SERVICE).handle(
        "Call",
        |_request, _response, ctx| async move {
            ctx.cancelled().await;
            Ok(())
        },
    ));
    let _dispatch = router.spawn_dispatch(server_session, Arc::new("test"));

    let stream = open_raw_call(&client, 50, "").await;
    let frames = read_frames(&stream).await;
    assert_eq!(statuses(&frames), [Some(StatusCode::DeadlineExceeded)]);
}

#[tokio::test(start_paused = true)]
async fn the_deadline_trailer_follows_a_frame_that_was_waiting_for_credit() {
    const LARGE: usize = 1024 * 1024;
    let (client, server_session) = session_pair();
    let router = test_router(TestService::new(SERVICE).handle(
        "Call",
        |_request, response, _ctx| async move {
            loop {
                let _ = response.send_bytes(&vec![7; LARGE]).await;
            }
        },
    ));
    let _dispatch = router.spawn_dispatch(server_session, Arc::new("test"));

    let stream = open_raw_call(&client, 100, "").await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let frames = read_frames(&stream).await;
    let (last, messages) = frames.split_last().unwrap();
    assert_eq!(
        statuses(std::slice::from_ref(last)),
        [Some(StatusCode::DeadlineExceeded)]
    );
    assert_ne!(messages, []);
    for message in messages {
        assert!(matches!(message, ResponseFrame::Message(bytes) if bytes.len() == LARGE));
    }
}

#[tokio::test]
async fn dropping_a_client_call_cancels_the_server_handler() {
    let (client_session, server_session) = session_pair();
    let (events_tx, mut events) = mpsc::unbounded_channel();
    let router = test_router(TestService::new(SERVICE).handle_unary_bytes(
        "Call",
        move |_request, ctx| {
            let events = events_tx.clone();
            async move {
                let _ = events.send("started");
                ctx.cancelled().await;
                let _ = events.send("cancelled");
                Ok(Vec::new())
            }
        },
    ));
    let _dispatch = router.spawn_dispatch(server_session, Arc::new("test"));
    let client = RpcClient::new(client_session);

    let mut call = Box::pin(client.unary_bytes(METHOD, Vec::new(), RpcCallOptions::default()));
    tokio::select! {
        _ = &mut call => panic!("the handler never replies"),
        event = events.recv() => assert_eq!(event, Some("started")),
    }
    drop(call);
    let event = tokio::time::timeout(Duration::from_secs(5), events.recv()).await;
    assert_eq!(event.unwrap(), Some("cancelled"));
}

#[tokio::test]
async fn calls_without_a_trace_id_get_one_and_nested_calls_inherit_it() {
    let (inner_client, inner_session) = session_pair();
    let inner_router = test_router(
        TestService::new(SERVICE).handle_unary_bytes("Call", |_request, ctx| async move {
            Ok(ctx.trace_id.to_string().into_bytes())
        }),
    );
    let _inner = inner_router.spawn_dispatch(inner_session, Arc::new("test"));
    let inner_client = Arc::new(RpcClient::new(inner_client));

    let (client_session, outer_session) = session_pair();
    let outer_router = test_router(TestService::new(SERVICE).handle_unary_bytes(
        "Call",
        move |_request, ctx| {
            let inner_client = Arc::clone(&inner_client);
            async move {
                let inner = inner_client
                    .unary_bytes(METHOD, Vec::new(), RpcCallOptions::default())
                    .await
                    .unwrap();
                assert_eq!(inner, ctx.trace_id.as_str().as_bytes());
                Ok(inner)
            }
        },
    ));
    let _outer = outer_router.spawn_dispatch(outer_session, Arc::new("test"));

    let is_generated = |id: &[u8]| id.len() == 16 && id.iter().all(u8::is_ascii_hexdigit);

    // An empty ID on the wire: the router generates one.
    let stream = open_raw_call(&client_session, 0, "").await;
    let frames = read_frames(&stream).await;
    assert!(matches!(&frames[0], ResponseFrame::Message(id) if is_generated(id)));

    // The client generates a different one for each call, unless the caller chose it.
    let client = RpcClient::new(client_session);
    let mut ids = Vec::new();
    for trace_id in ["", "", "chosen", "trace-界"] {
        let options = RpcCallOptions {
            trace_id: trace_id.into(),
            ..Default::default()
        };
        ids.push(
            client
                .unary_bytes(METHOD, Vec::new(), options)
                .await
                .unwrap(),
        );
    }
    assert!(is_generated(&ids[0]) && is_generated(&ids[1]));
    assert_ne!(ids[0], ids[1]);
    assert_eq!(ids[2], b"chosen");
    assert_eq!(ids[3], "trace-界".as_bytes());
}

#[tokio::test(start_paused = true)]
async fn work_run_to_completion_outlives_the_deadline() {
    let (client, server_session) = session_pair();
    let (events_tx, mut events) = mpsc::unbounded_channel();
    let router = test_router(TestService::new(SERVICE).handle_unary_bytes(
        "Call",
        move |_request, _ctx| {
            let events = events_tx.clone();
            run_to_completion(async move {
                tokio::time::sleep(Duration::from_millis(300)).await;
                let _ = events.send(current_trace_id());
                Ok(Vec::new())
            })
        },
    ));
    let _dispatch = router.spawn_dispatch(server_session, Arc::new("test"));

    let stream = open_raw_call(&client, 100, "durable").await;
    let frames = read_frames(&stream).await;
    assert_eq!(statuses(&frames), [Some(StatusCode::DeadlineExceeded)]);
    assert!(events.try_recv().is_err());
    assert_eq!(events.recv().await.unwrap().unwrap().as_str(), "durable");
}

#[tokio::test]
async fn cancelling_one_session_token_cancels_only_that_sessions_calls_and_drains_tracker() {
    use tokio_util::sync::CancellationToken;
    use tokio_util::task::TaskTracker;

    let (client_a_session, server_a_session) = session_pair();
    let (client_b_session, server_b_session) = session_pair();
    let (events_tx, mut events) = mpsc::unbounded_channel();
    let router = test_router(TestService::new(SERVICE).handle_unary_bytes(
        "Call",
        move |request, ctx| {
            let events = events_tx.clone();
            async move {
                let tag = String::from_utf8_lossy(&request).into_owned();
                let _ = events.send(format!("started:{tag}"));
                if tag == "ping" {
                    return Ok(b"pong".to_vec());
                }
                ctx.cancelled().await;
                let _ = events.send(format!("cancelled:{tag}"));
                Ok(Vec::new())
            }
        },
    ));

    let subsystem_token = CancellationToken::new();
    let session_a_token = subsystem_token.child_token();
    let session_b_token = subsystem_token.child_token();
    let tracker_a = TaskTracker::new();
    let tracker_b = TaskTracker::new();

    {
        let router = Arc::clone(&router);
        let token = session_a_token.clone();
        tracker_a.spawn(async move {
            router
                .serve_session(server_a_session, Arc::new("session-a"), token)
                .await;
        });
    }
    {
        let router = Arc::clone(&router);
        let token = session_b_token.clone();
        tracker_b.spawn(async move {
            router
                .serve_session(server_b_session, Arc::new("session-b"), token)
                .await;
        });
    }

    let client_a = RpcClient::new(client_a_session);
    let client_b = RpcClient::new(client_b_session);

    let call_a = tokio::spawn(async move {
        client_a
            .unary_bytes(METHOD, b"a".to_vec(), RpcCallOptions::default())
            .await
    });
    let client_b_for_hold = client_b.clone();
    let call_b = tokio::spawn(async move {
        client_b_for_hold
            .unary_bytes(METHOD, b"b".to_vec(), RpcCallOptions::default())
            .await
    });

    let mut started = [
        tokio::time::timeout(Duration::from_secs(3), events.recv())
            .await
            .unwrap()
            .unwrap(),
        tokio::time::timeout(Duration::from_secs(3), events.recv())
            .await
            .unwrap()
            .unwrap(),
    ];
    started.sort();
    assert_eq!(started, ["started:a", "started:b"]);

    // Cancelling session A terminates only session A's calls and empties tracker A.
    session_a_token.cancel();
    tracker_a.close();
    tokio::time::timeout(Duration::from_secs(3), tracker_a.wait())
        .await
        .expect("session A tracker must drain on session cancellation");
    assert!(tracker_a.is_empty());
    let _ = call_a.await;

    let cancelled = tokio::time::timeout(Duration::from_secs(3), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cancelled, "cancelled:a");

    // Session B remains live and continues serving new RPCs.
    assert!(!session_b_token.is_cancelled());
    assert!(!tracker_b.is_empty());
    let pong = client_b
        .unary_bytes(METHOD, b"ping".to_vec(), RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(pong, b"pong");

    // Cancelling the parent subsystem token terminates session B cleanly with zero lingering tasks.
    subsystem_token.cancel();
    tracker_b.close();
    tokio::time::timeout(Duration::from_secs(3), tracker_b.wait())
        .await
        .expect("session B tracker must drain on subsystem cancellation");
    assert!(tracker_b.is_empty());
    let _ = call_b.await;
}
