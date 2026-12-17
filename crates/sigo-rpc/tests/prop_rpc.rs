//! Property tests for RPC framing and the call lifecycle (ADR-0085 section 2, P1 item 5).

mod support;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use proptest::collection::{hash_map, vec};
use proptest::prelude::*;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_rpc::{
    AuthPolicy, MethodTable, OpenHeader, ResponseFrame, RpcAuthorizer, RpcCallOptions,
    RpcCapability, RpcClient, RpcContext, RpcError, RpcRouter, RpcServer, StatusCode, Trailer,
    decode_open_header, decode_response_frame, encode_message_frame, encode_open_header,
    encode_trailer_frame,
};
use sigo_types::test_support::PropTier;
use support::{METHOD, open_raw_call, read_frames, session_pair};
use tokio::sync::watch;

fn trailer() -> impl Strategy<Value = Trailer> {
    (
        any::<i32>(),
        any::<String>(),
        any::<String>(),
        hash_map(any::<String>(), any::<String>(), 0..4),
    )
        .prop_map(|(status, domain_code, message, details)| Trailer {
            status,
            domain_code,
            message,
            details,
        })
}

/// Runs `test` on a current-thread runtime whose clock advances only when every task is idle.
fn simulate<F: Future<Output = Result<(), TestCaseError>>>(test: F) -> Result<(), TestCaseError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap()
        .block_on(test)
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_open_header_round_trips(
        method in ".+",
        deadline_ms in any::<u64>(),
        trace_id in any::<String>(),
    ) {
        let header = OpenHeader { method, deadline_ms, trace_id };
        prop_assert_eq!(decode_open_header(&encode_open_header(&header)), Ok(header));
    }

    #[test]
    fn prop_response_frames_round_trip(payload in vec(any::<u8>(), 0..512), trailer in trailer()) {
        prop_assert_eq!(
            decode_response_frame(&encode_message_frame(&payload)),
            Ok(ResponseFrame::Message(payload))
        );
        prop_assert_eq!(
            decode_response_frame(&encode_trailer_frame(&trailer)),
            Ok(ResponseFrame::Trailer(trailer))
        );
    }

    #[test]
    fn prop_malformed_frames_never_panic(
        tag in prop_oneof![Just(0u8), Just(1u8), any::<u8>()],
        body in vec(any::<u8>(), 0..256),
        trailer in trailer(),
        cut in any::<prop::sample::Index>(),
    ) {
        let _ = decode_open_header(&body);
        let mut frame = vec![tag];
        frame.extend_from_slice(&body);
        let decoded = decode_response_frame(&frame);
        prop_assert!(tag <= 1 || decoded.is_err());

        let encoded = encode_trailer_frame(&trailer);
        let _ = decode_response_frame(&encoded[..cut.index(encoded.len())]);
    }
}

/// What a scripted server sends before it half-closes the stream.
#[derive(Debug, Clone)]
enum Sent {
    Message(Vec<u8>),
    Trailer(StatusCode),
}

fn sent() -> impl Strategy<Value = Sent> {
    prop_oneof![
        3 => vec(any::<u8>(), 0..32).prop_map(Sent::Message),
        1 => Just(Sent::Trailer(StatusCode::Ok)),
        1 => Just(Sent::Trailer(StatusCode::Conflict)),
    ]
}

/// The results a client must report for `script`, ending with the first `None` or error.
fn expected_results(script: &[Sent]) -> Vec<Result<Option<Vec<u8>>, StatusCode>> {
    let mut results = Vec::new();
    let mut saw_trailer = false;
    for sent in script {
        match sent {
            Sent::Message(_) if saw_trailer => {
                results.push(Err(StatusCode::Internal));
                return results;
            }
            Sent::Message(bytes) => results.push(Ok(Some(bytes.clone()))),
            Sent::Trailer(_) if saw_trailer => {
                results.push(Err(StatusCode::Internal));
                return results;
            }
            Sent::Trailer(StatusCode::Ok) => saw_trailer = true,
            Sent::Trailer(status) => {
                results.push(Err(*status));
                return results;
            }
        }
    }
    results.push(if saw_trailer {
        Ok(None)
    } else {
        Err(StatusCode::Internal)
    });
    results
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]

    #[test]
    fn prop_client_rejects_frames_after_the_trailer_and_eof_without_one(
        script in vec(sent(), 0..6),
    ) {
        simulate(async {
            let (client_session, server_session) = session_pair();
            let replies = script.clone();
            tokio::spawn(async move {
                let stream = server_session.accept_stream().await.unwrap();
                for reply in replies {
                    let frame = match reply {
                        Sent::Message(bytes) => encode_message_frame(&bytes),
                        Sent::Trailer(status) => {
                            encode_trailer_frame(&Trailer::error(status, "", ""))
                        }
                    };
                    // The client resets the stream on a violation.
                    if stream.send(frame).await.is_err() {
                        break;
                    }
                }
                stream.close();
                server_session.closed().await;
            });

            let client = RpcClient::new(client_session);
            let mut call = client.open_call(METHOD, RpcCallOptions::default()).unwrap();
            call.close_requests();
            let mut results = Vec::new();
            loop {
                let result = call.recv_response_bytes().await.map_err(|err| match err {
                    RpcError::Status { status, .. } => StatusCode::try_from(status).unwrap(),
                    other => panic!("unexpected error: {other}"),
                });
                let done = !matches!(result, Ok(Some(_)));
                results.push(result);
                if done {
                    break;
                }
            }
            prop_assert_eq!(results, expected_results(&script));
            Ok(())
        })?;
    }

    #[test]
    fn prop_expired_calls_always_end_with_deadline_exceeded(
        deadline_ms in 1u64..1_000,
        steps in vec(0u64..400, 0..6),
        stops_on_cancel in any::<bool>(),
    ) {
        simulate(async {
            let (client, server_session) = session_pair();
            let server = RpcServer::new(server_session);
            let work_ms: u64 = steps.iter().sum();
            server.handle(METHOD, Arc::new(move |_request, response, ctx| {
                let steps = steps.clone();
                Box::pin(async move {
                    for step in steps {
                        tokio::select! {
                            () = tokio::time::sleep(Duration::from_millis(step)) => {}
                            () = ctx.cancelled(), if stops_on_cancel => return Ok(()),
                        }
                        let _ = response.send_bytes(&[1]).await;
                    }
                    Ok(())
                })
            }));
            let _dispatch = server.spawn_dispatch();

            let stream = open_raw_call(&client, deadline_ms, "").await;
            let frames = read_frames(&stream).await;
            let Some((ResponseFrame::Trailer(trailer), messages)) = frames.split_last() else {
                return Err(TestCaseError::fail("the last frame is not a trailer"));
            };
            prop_assert!(messages.iter().all(|frame| matches!(frame, ResponseFrame::Message(_))));
            // Sleeps round up to the next millisecond, so calls near the boundary may go either way.
            if work_ms >= deadline_ms {
                prop_assert_eq!(trailer.status_code(), StatusCode::DeadlineExceeded);
            } else if work_ms + 10 < deadline_ms {
                prop_assert_eq!(trailer.status_code(), StatusCode::Ok);
            }
            Ok(())
        })?;
    }

    #[test]
    fn prop_revocation_and_cancellation_cleanup_across_all_stream_shapes(
        shape in prop_oneof![
            Just(StreamShape::Unary),
            Just(StreamShape::ServerStream),
            Just(StreamShape::ClientStream),
            Just(StreamShape::BidiStream),
            Just(StreamShape::RawStream),
        ],
        trigger in prop_oneof![Just(Interrupt::ClientCancel), Just(Interrupt::DeviceRevoke)],
        cooperative in any::<bool>(),
        payloads in vec(vec(any::<u8>(), 1..64), 0..4),
    ) {
        simulate(async {
            let (client_session, server_session) = session_pair();
            let (rev_tx, rev_rx) = watch::channel(false);
            let live_tasks = Arc::new(AtomicUsize::new(0));
            let (started_tx, mut started_rx) = tokio::sync::mpsc::unbounded_channel::<()>();

            let router = Arc::new(build_cleanup_router(
                shape,
                cooperative,
                trigger,
                Arc::clone(&live_tasks),
                started_tx,
            ));

            let router_task = {
                let server_session = server_session.clone();
                let router = Arc::clone(&router);
                let caller = TestCaller { revocation: rev_rx };
                tokio::spawn(async move {
                    if let Some(stream) = server_session.accept_stream().await {
                        router
                            .dispatch_stream(stream, &caller, Some(&router.methods))
                            .await;
                    }
                })
            };

            let client = RpcClient::new(client_session.clone());
            match shape {
                StreamShape::Unary => {
                    let mut call = client
                        .open_call(shape.method(), RpcCallOptions::default())
                        .unwrap();
                    call.send_request_bytes(payloads.first().cloned().unwrap_or_default())
                        .await
                        .unwrap();
                    call.close_requests();
                    let _ = started_rx.recv().await;
                    match trigger {
                        Interrupt::ClientCancel => {
                            call.cancel();
                            drop(call);
                        }
                        Interrupt::DeviceRevoke => {
                            let _ = rev_tx.send(true);
                            let _ = call.recv_response_bytes().await;
                            drop(call);
                        }
                    }
                }
                StreamShape::ServerStream => {
                    let mut call = client
                        .server_stream_bytes(
                            shape.method(),
                            payloads.first().cloned().unwrap_or_default(),
                            RpcCallOptions::default(),
                        )
                        .await
                        .unwrap();
                    let _ = started_rx.recv().await;
                    // Read at most one initial message before interrupting.
                    let _ = call.recv_response_bytes().await;
                    match trigger {
                        Interrupt::ClientCancel => {
                            call.cancel();
                            drop(call);
                        }
                        Interrupt::DeviceRevoke => {
                            let _ = rev_tx.send(true);
                            while matches!(call.recv_response_bytes().await, Ok(Some(_))) {}
                            drop(call);
                        }
                    }
                }
                StreamShape::ClientStream => {
                    let mut call = client
                        .open_call(shape.method(), RpcCallOptions::default())
                        .unwrap();
                    let _ = started_rx.recv().await;
                    for chunk in &payloads {
                        let _ = call.send_request_bytes(chunk.clone()).await;
                    }
                    match trigger {
                        Interrupt::ClientCancel => {
                            call.cancel();
                            drop(call);
                        }
                        Interrupt::DeviceRevoke => {
                            let _ = rev_tx.send(true);
                            let _ = call.recv_response_bytes().await;
                            drop(call);
                        }
                    }
                }
                StreamShape::BidiStream => {
                    let mut call = client
                        .open_call(shape.method(), RpcCallOptions::default())
                        .unwrap();
                    let _ = started_rx.recv().await;
                    for chunk in &payloads {
                        if call.send_request_bytes(chunk.clone()).await.is_err() {
                            break;
                        }
                        if matches!(call.recv_response_bytes().await, Ok(Some(_))) {
                            // Received echoed frame.
                        }
                    }
                    match trigger {
                        Interrupt::ClientCancel => {
                            call.cancel();
                            drop(call);
                        }
                        Interrupt::DeviceRevoke => {
                            let _ = rev_tx.send(true);
                            while matches!(call.recv_response_bytes().await, Ok(Some(_))) {}
                            drop(call);
                        }
                    }
                }
                StreamShape::RawStream => {
                    let meta = encode_open_header(&OpenHeader {
                        method: shape.method().into(),
                        deadline_ms: 0,
                        trace_id: String::new(),
                    });
                    let stream = client_session
                        .open_stream(
                            StreamOptions::new(StreamPriority::InteractiveTerminal)
                                .with_metadata(meta),
                        )
                        .unwrap();
                    let _ = started_rx.recv().await;
                    for chunk in &payloads {
                        if stream.send(chunk.clone()).await.is_err() {
                            break;
                        }
                        let _ = stream.recv().await;
                    }
                    match trigger {
                        Interrupt::ClientCancel => {
                            stream.reset();
                        }
                        Interrupt::DeviceRevoke => {
                            let _ = rev_tx.send(true);
                            while matches!(stream.recv().await, Ok(Some(_))) {}
                            stream.close();
                        }
                    }
                }
            }

            // Wait for the server dispatch task (including revocation grace & drain) to finish.
            tokio::time::timeout(Duration::from_secs(2), router_task)
                .await
                .map_err(|_| TestCaseError::fail("server dispatch did not terminate"))?
                .map_err(|_| TestCaseError::fail("server dispatch panicked"))?;

            // Let spawned helper tasks and mux close/reset frames settle.
            for _ in 0..40 {
                if live_tasks.load(Ordering::Acquire) == 0
                    && client_session.active_stream_count() == 0
                    && server_session.active_stream_count() == 0
                    && client_session.buffered_bytes() == 0
                    && server_session.buffered_bytes() == 0
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }

            prop_assert_eq!(live_tasks.load(Ordering::Acquire), 0, "leaked handler/child task");
            prop_assert_eq!(client_session.active_stream_count(), 0, "client active streams");
            prop_assert_eq!(server_session.active_stream_count(), 0, "server active streams");
            prop_assert_eq!(client_session.buffered_bytes(), 0, "client residual buffer");
            prop_assert_eq!(server_session.buffered_bytes(), 0, "server residual buffer");
            Ok(())
        })?;
    }
}

#[derive(Debug, Clone, Copy)]
enum StreamShape {
    Unary,
    ServerStream,
    ClientStream,
    BidiStream,
    RawStream,
}

impl StreamShape {
    fn method(self) -> &'static str {
        match self {
            Self::Unary => "/sigo.prop.v1.Svc/Unary",
            Self::ServerStream => "/sigo.prop.v1.Svc/ServerStream",
            Self::ClientStream => "/sigo.prop.v1.Svc/ClientStream",
            Self::BidiStream => "/sigo.prop.v1.Svc/BidiStream",
            Self::RawStream => "/sigo.prop.v1.Svc/RawStream",
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum Interrupt {
    ClientCancel,
    DeviceRevoke,
}

struct TaskGuard(Arc<AtomicUsize>);

impl TaskGuard {
    fn enter(counter: &Arc<AtomicUsize>) -> Self {
        counter.fetch_add(1, Ordering::AcqRel);
        Self(Arc::clone(counter))
    }
}

impl Drop for TaskGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

struct TestCaller {
    revocation: watch::Receiver<bool>,
}

struct TestCap;

impl RpcCapability for TestCap {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

struct TestAuth;

impl RpcAuthorizer for TestAuth {
    type Caller = TestCaller;
    type PublicCtx = TestCap;
    type LocalOwnerCtx = TestCap;
    type RelayDeviceCtx = TestCap;
    type TrustedRelayCtx = TestCap;
    type WorkbenchCtx = TestCap;
    type RuntimeInternalCtx = TestCap;

    fn caller_kind(&self, _caller: &TestCaller) -> &'static str {
        "relay"
    }

    fn revocation_signal(&self, caller: &TestCaller) -> Option<watch::Receiver<bool>> {
        Some(caller.revocation.clone())
    }

    fn authorize_public(&self, _: &TestCaller, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_local_owner(&self, _: &TestCaller, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_relay_device(&self, _: &TestCaller, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_trusted_relay(&self, _: &TestCaller, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_workbench(&self, _: &TestCaller, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_runtime_internal(
        &self,
        _: &TestCaller,
        _: RpcContext,
    ) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_remote_write(&self, _: &TestCaller) -> Result<(), Trailer> {
        Ok(())
    }
}

struct CleanupFixture {
    router: RpcRouter<TestAuth>,
    methods: MethodTable,
}

impl CleanupFixture {
    async fn dispatch_stream(
        &self,
        stream: sigo_channel::session::MuxStream,
        caller: &TestCaller,
        unmigrated: Option<&MethodTable>,
    ) {
        self.router
            .dispatch_stream(stream, caller, unmigrated)
            .await;
    }
}

fn spawn_cancel_helper(ctx: &RpcContext, live_tasks: &Arc<AtomicUsize>) {
    let helper_ctx = ctx.clone();
    let guard = TaskGuard::enter(live_tasks);
    tokio::spawn(async move {
        let _guard = guard;
        helper_ctx.cancelled().await;
    });
}

fn build_cleanup_router(
    shape: StreamShape,
    cooperative: bool,
    trigger: Interrupt,
    live_tasks: Arc<AtomicUsize>,
    started_tx: tokio::sync::mpsc::UnboundedSender<()>,
) -> CleanupFixture {
    let mut router = RpcRouter::new(TestAuth);
    let methods = MethodTable::new();

    match shape {
        StreamShape::Unary => {
            let live = Arc::clone(&live_tasks);
            let started = started_tx;
            methods.handle_unary_bytes(shape.method(), move |_body, ctx| {
                let live = Arc::clone(&live);
                let started = started.clone();
                async move {
                    let _guard = TaskGuard::enter(&live);
                    spawn_cancel_helper(&ctx, &live);
                    let _ = started.send(());
                    if cooperative || matches!(trigger, Interrupt::ClientCancel) {
                        ctx.cancelled().await;
                        Ok(Vec::new())
                    } else {
                        std::future::pending().await
                    }
                }
            });
        }
        StreamShape::ServerStream => {
            let live = Arc::clone(&live_tasks);
            let started = started_tx;
            methods.handle(
                shape.method(),
                Arc::new(move |req, resp, ctx| {
                    let live = Arc::clone(&live);
                    let started = started.clone();
                    Box::pin(async move {
                        let _guard = TaskGuard::enter(&live);
                        spawn_cancel_helper(&ctx, &live);
                        let _ = req.recv_bytes().await;
                        let _ = started.send(());
                        let _ = resp.send_bytes(&[1, 2, 3]).await;
                        if cooperative {
                            ctx.cancelled().await;
                            Ok(())
                        } else if matches!(trigger, Interrupt::ClientCancel) {
                            // Keep streaming without checking `ctx.cancelled()`; mux RESET
                            // must still terminate the send loop and clean up.
                            loop {
                                tokio::time::sleep(Duration::from_millis(5)).await;
                                if resp.send_bytes(&[1, 2, 3]).await.is_err() {
                                    return Ok(());
                                }
                            }
                        } else {
                            std::future::pending().await
                        }
                    })
                }),
            );
        }
        StreamShape::ClientStream => {
            let live = Arc::clone(&live_tasks);
            let started = started_tx;
            methods.handle(
                shape.method(),
                Arc::new(move |req, resp, ctx| {
                    let live = Arc::clone(&live);
                    let started = started.clone();
                    Box::pin(async move {
                        let _guard = TaskGuard::enter(&live);
                        spawn_cancel_helper(&ctx, &live);
                        let _ = started.send(());
                        loop {
                            let next = if cooperative {
                                tokio::select! {
                                    () = ctx.cancelled() => return Ok(()),
                                    item = req.recv_bytes() => item,
                                }
                            } else {
                                req.recv_bytes().await
                            };
                            match next {
                                Ok(Some(_)) => {}
                                Ok(None) => {
                                    let _ = resp.send_bytes(&[42]).await;
                                    return Ok(());
                                }
                                Err(_) => return Ok(()),
                            }
                        }
                    })
                }),
            );
        }
        StreamShape::BidiStream => {
            let live = Arc::clone(&live_tasks);
            let started = started_tx;
            methods.handle(
                shape.method(),
                Arc::new(move |req, resp, ctx| {
                    let live = Arc::clone(&live);
                    let started = started.clone();
                    Box::pin(async move {
                        let _guard = TaskGuard::enter(&live);
                        spawn_cancel_helper(&ctx, &live);
                        let _ = started.send(());
                        loop {
                            let next = if cooperative {
                                tokio::select! {
                                    () = ctx.cancelled() => return Ok(()),
                                    item = req.recv_bytes() => item,
                                }
                            } else {
                                req.recv_bytes().await
                            };
                            match next {
                                Ok(Some(bytes)) => {
                                    if resp.send_bytes(&bytes).await.is_err() {
                                        return Ok(());
                                    }
                                }
                                Ok(None) | Err(_) => return Ok(()),
                            }
                        }
                    })
                }),
            );
        }
        StreamShape::RawStream => {
            let live = Arc::clone(&live_tasks);
            let started = started_tx;
            router.register_raw_stream(
                shape.method(),
                AuthPolicy::Workbench,
                move |stream, _caller, ctx| {
                    let live = Arc::clone(&live);
                    let started = started.clone();
                    async move {
                        let _guard = TaskGuard::enter(&live);
                        spawn_cancel_helper(&ctx, &live);
                        let _ = started.send(());
                        loop {
                            let next = if cooperative {
                                tokio::select! {
                                    () = ctx.cancelled() => {
                                        stream.close();
                                        return;
                                    }
                                    item = stream.recv() => item,
                                }
                            } else {
                                stream.recv().await
                            };
                            match next {
                                Ok(Some(bytes)) => {
                                    if stream.send(bytes).await.is_err() {
                                        return;
                                    }
                                }
                                Ok(None) | Err(_) => return,
                            }
                        }
                    }
                },
            );
        }
    }

    CleanupFixture { router, methods }
}
