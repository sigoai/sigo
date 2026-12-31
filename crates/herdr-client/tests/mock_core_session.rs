use herdr_client::error::{CoreError, CoreSessionErrorCode, CoreSessionErrorStage};
use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::framing::{
    CONTROL_CHANNEL, CoreFrame, FrameKind, Grid, decode_credit_payload, drain_lines, encode_frame,
    encode_resize_payload,
};
use herdr_client::session::{
    AdoptedAttachSpec, AttachFeatures, CoreRpcCallOptions, CoreSession, CoreSessionOptions,
    HeartbeatOutcome, HeartbeatTrigger, probe_core_alive,
};
use herdr_client::types::{
    AgentStatusState, BlockedKind, CoreErrorKind, EventsSubscribeParams, InterruptOutcome,
    MachineState, ReadHow, ScreenExactness, TerminalAttachParams, TerminalInterruptParams,
    TerminalListParams, TerminalReadParams, TerminalState,
};
use herdr_client::viewer::{TerminalViewer, ViewerEvent, ViewerOptions};
use serde_json::{Value, json};
use std::error::Error;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};

fn temp_socket_path(label: &str) -> PathBuf {
    static COUNTER: AtomicUsize = AtomicUsize::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    // Keep path short so Unix sun_path limit (104 bytes on macOS) is never exceeded.
    std::env::temp_dir().join(format!(
        "hc-mock-{label}-{}-{n}-{}.sock",
        std::process::id(),
        nanos % 1_000_000
    ))
}

async fn read_ndjson_line(stream: &mut UnixStream, buf: &mut Vec<u8>) -> Option<Value> {
    let mut chunk = [0u8; 4096];
    loop {
        if let Ok(lines) = drain_lines(buf)
            && let Some(first) = lines.into_iter().next()
        {
            return serde_json::from_slice(&first).ok();
        }
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

async fn read_one_frame(stream: &mut UnixStream, buf: &mut Vec<u8>) -> Option<CoreFrame> {
    let mut chunk = [0u8; 4096];
    loop {
        if buf.len() >= 9 {
            let len = u32::from_le_bytes([buf[5], buf[6], buf[7], buf[8]]) as usize;
            if buf.len() >= 9 + len {
                let channel = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
                let kind = FrameKind::from_u8(buf[4]);
                let payload = buf[9..9 + len].to_vec();
                buf.drain(..9 + len);
                return Some(CoreFrame {
                    channel,
                    kind,
                    payload,
                });
            }
        }
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

fn hello_reply(id: u64, core_id: &str, framed: bool, extra_features: &[&str]) -> String {
    let reply = json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "generation": 1,
            "version": "0.99.0-future",
            "core": { "id": core_id, "name": "mock-core", "future_core_meta": 7 },
            "framed": framed,
            "features": extra_features,
            "methods": ["hello", "terminal.list", "events.subscribe", "terminal.attach"],
            "future_top_level": "ignored"
        }
    });
    format!("{reply}\n")
}

#[tokio::test]
async fn connection_and_handshake_errors_keep_their_sources() {
    let sock = temp_socket_path("sources");
    let err = CoreSession::connect(&sock, CoreSessionOptions::default())
        .await
        .err()
        .unwrap();
    assert!(err.source().unwrap().is::<std::io::Error>());

    let listener = UnixListener::bind(&sock).unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        read_ndjson_line(&mut stream, &mut Vec::new())
            .await
            .unwrap();
        stream.write_all(b"{oops}\n").await.unwrap();
    });
    let err = CoreSession::connect(&sock, CoreSessionOptions::default())
        .await
        .err()
        .unwrap();
    assert!(
        err.to_string()
            .starts_with("core session Handshake/HandshakeFailed: Invalid core JSON-RPC message: ")
    );
    let protocol = err.source().unwrap();
    assert!(protocol.is::<herdr_client::error::CoreProtocolError>());
    assert!(protocol.source().unwrap().is::<serde_json::Error>());
    server.await.unwrap();
    std::fs::remove_file(&sock).unwrap();
}

#[tokio::test]
async fn stalled_events_report_backpressure_without_blocking_control_rpcs() {
    let sock = temp_socket_path("event-overflow");
    let listener = UnixListener::bind(&sock).unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        stream
            .write_all(hello_reply(1, "core-events", true, &[]).as_bytes())
            .await
            .unwrap();
        let request = read_one_frame(&mut stream, &mut buf).await.unwrap();
        let sub: Value = serde_json::from_slice(&request.payload).unwrap();
        let reply =
            json!({"jsonrpc":"2.0","id":sub["id"],"result":{"seq":1,"terminals":[],"channel":5}});
        let mut wire =
            encode_frame(0, FrameKind::Data, &serde_json::to_vec(&reply).unwrap()).unwrap();
        let events = "{\"jsonrpc\":\"2.0\",\"method\":\"heartbeat\",\"params\":{}}\n".repeat(4096);
        wire.extend(encode_frame(5, FrameKind::Data, events.as_bytes()).unwrap());
        stream.write_all(&wire).await.unwrap();

        let mut closed = false;
        let mut request = None;
        while !closed || request.is_none() {
            let frame = read_one_frame(&mut stream, &mut buf).await.unwrap();
            match (frame.channel, frame.kind) {
                (5, FrameKind::Credit) => {}
                (5, FrameKind::Close) => closed = true,
                (0, FrameKind::Data) => request = Some(frame),
                other => panic!("unexpected frame: {other:?}"),
            }
        }
        let rpc: Value = serde_json::from_slice(&request.unwrap().payload).unwrap();
        let reply = json!({"jsonrpc":"2.0","id":rpc["id"],"result":true});
        stream
            .write_all(
                &encode_frame(0, FrameKind::Data, &serde_json::to_vec(&reply).unwrap()).unwrap(),
            )
            .await
            .unwrap();
    });
    let session = CoreSession::connect(&sock, CoreSessionOptions::default())
        .await
        .unwrap();
    let mut events = session
        .subscribe_events(EventsSubscribeParams::default(), None)
        .await
        .unwrap();
    assert_eq!(
        session
            .call_raw("test", &json!({}), CoreRpcCallOptions::default())
            .await
            .unwrap(),
        true
    );
    let mut delivered = 0;
    loop {
        match events.next_event().await {
            Some(Ok(CoreEventNotification::Heartbeat)) => delivered += 1,
            Some(Err(CoreError::Session(err)))
                if err.code == CoreSessionErrorCode::Backpressure =>
            {
                break;
            }
            other => panic!("unexpected notification: {other:?}"),
        }
    }
    assert!(events.next_event().await.is_none());
    assert!(delivered > 0 && delivered < 4096);
    session.close("done");
    server.await.unwrap();
    std::fs::remove_file(&sock).unwrap();
}

async fn mock_active_viewer() -> (CoreSession, TerminalViewer, UnixStream) {
    let sock = temp_socket_path("active");
    let listener = UnixListener::bind(&sock).unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        stream
            .write_all(hello_reply(1, "core-attach", true, &[]).as_bytes())
            .await
            .unwrap();
        let request = read_one_frame(&mut stream, &mut buf).await.unwrap();
        let attach: Value = serde_json::from_slice(&request.payload).unwrap();
        let reply = json!({
            "jsonrpc":"2.0", "id":attach["id"], "result":{
                "channel":3, "automatic_input":false, "resize_notifications":true,
                "terminal":{"address":"t1","labels":{},"argv":["sh"],"cwd":"/tmp",
                    "state":"live","created_ms":1,"screen":"exact","cols":80,"rows":24}
            }
        });
        stream
            .write_all(
                &encode_frame(0, FrameKind::Data, &serde_json::to_vec(&reply).unwrap()).unwrap(),
            )
            .await
            .unwrap();
        stream
    });
    let session = CoreSession::connect(&sock, CoreSessionOptions::default())
        .await
        .unwrap();
    let viewer = TerminalViewer::open_active(&session, "t1", ViewerOptions::default())
        .await
        .unwrap();
    std::fs::remove_file(&sock).unwrap();
    (session, viewer, server.await.unwrap())
}

#[tokio::test]
async fn typed_rpc_errors_preserve_codec_details() {
    let (session, _viewer, mut stream) = mock_active_viewer().await;
    let server = tokio::spawn(async move {
        let request = read_one_frame(&mut stream, &mut Vec::new()).await.unwrap();
        let rpc: Value = serde_json::from_slice(&request.payload).unwrap();
        let reply = json!({"jsonrpc":"2.0","id":rpc["id"],"result":true});
        stream
            .write_all(
                &encode_frame(0, FrameKind::Data, &serde_json::to_vec(&reply).unwrap()).unwrap(),
            )
            .await
            .unwrap();
    });
    let err = session
        .call_typed::<_, u64>("test", &json!({}), CoreRpcCallOptions::default())
        .await
        .unwrap_err();
    assert!(matches!(err, CoreError::Codec(_)));
    assert_eq!(
        err.to_string(),
        "serialization error: invalid type: boolean `true`, expected u64"
    );
    assert!(err.source().unwrap().is::<serde_json::Error>());
    assert_eq!(err.clone(), err);
    session.close("done");
    server.await.unwrap();
}

#[tokio::test]
async fn synchronous_input_overflow_terminates_the_session() {
    let (session, viewer, _stream) = mock_active_viewer().await;
    // No await in the burst, so the single-thread runtime cannot drain commands.
    let err = (0..4096)
        .find_map(|_| viewer.send_input(b"x").err())
        .unwrap();
    assert!(matches!(err, CoreError::Session(e) if e.code == CoreSessionErrorCode::Backpressure));
    let closed = tokio::time::timeout(Duration::from_secs(1), session.closed())
        .await
        .unwrap();
    assert!(
        matches!(closed, CoreError::Session(e) if e.code == CoreSessionErrorCode::Backpressure)
    );
    assert!(!session.is_open());
}

#[tokio::test]
async fn stalled_attach_delivers_ordered_bytes_then_backpressure() {
    let (session, mut viewer, mut stream) = mock_active_viewer().await;
    let mut wire = Vec::new();
    for i in 0..4096u32 {
        wire.extend(encode_frame(3, FrameKind::Data, &i.to_le_bytes()).unwrap());
    }
    stream.write_all(&wire).await.unwrap();
    let close = tokio::time::timeout(
        Duration::from_secs(1),
        read_one_frame(&mut stream, &mut Vec::new()),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!((close.channel, close.kind), (3, FrameKind::Close));
    let mut delivered = 0u32;
    loop {
        match viewer.next_event().await {
            Some(Ok(ViewerEvent::Data(bytes))) => {
                assert_eq!(bytes, delivered.to_le_bytes());
                delivered += 1;
            }
            Some(Err(CoreError::Session(err)))
                if err.code == CoreSessionErrorCode::Backpressure =>
            {
                break;
            }
            other => panic!("unexpected frame: {other:?}"),
        }
    }
    assert!(delivered > 0 && delivered < 4096);
    assert!(viewer.next_event().await.is_none());
    assert!(session.is_open());
    session.close("done");
}

#[tokio::test]
async fn plain_mode_rpc_and_events_work_end_to_end() {
    let sock = temp_socket_path("plain");
    let listener = UnixListener::bind(&sock).unwrap();

    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        let hello = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        assert_eq!(hello["method"], "hello");
        assert_eq!(hello["params"]["framed"], false);
        stream
            .write_all(hello_reply(1, "core-plain", false, &[]).as_bytes())
            .await
            .unwrap();

        let list = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        assert_eq!(list["method"], "terminal.list");
        let list_id = list["id"].as_u64().unwrap();
        let reply = json!({
            "jsonrpc": "2.0",
            "id": list_id,
            "result": { "terminals": [], "hidden_finished": 0, "machines": [] }
        });
        stream
            .write_all(format!("{reply}\n").as_bytes())
            .await
            .unwrap();

        let sub = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        assert_eq!(sub["method"], "events.subscribe");
        let sub_id = sub["id"].as_u64().unwrap();
        let sub_reply = json!({
            "jsonrpc": "2.0",
            "id": sub_id,
            "result": { "seq": 10, "terminals": [] }
        });
        let notif = json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": { "seq": 11, "type": "title", "terminal": "t1", "data": { "title": "hi" } }
        });
        stream
            .write_all(format!("{sub_reply}\n{notif}\n").as_bytes())
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
    });

    let opts = CoreSessionOptions {
        framed: false,
        idle_heartbeat: None,
        ..Default::default()
    };
    let session = CoreSession::connect(&sock, opts).await.unwrap();
    assert!(!session.is_framed());
    let identity: &sigo_types::id::CoreId = session.core_id();
    assert_eq!(identity.as_str(), "core-plain");

    let list = session
        .terminal_list(TerminalListParams::default())
        .await
        .unwrap();
    assert_eq!(list.terminals, Vec::<herdr_client::types::Terminal>::new());

    let mut sub = session
        .subscribe_events(EventsSubscribeParams::default(), None)
        .await
        .unwrap();
    assert_eq!(sub.channel(), None);
    assert_eq!(sub.initial().seq, 10);

    let ev = sub.next_event().await.unwrap().unwrap();
    match ev {
        CoreEventNotification::Event {
            seq,
            event_type,
            terminal,
            ..
        } => {
            assert_eq!(seq, 11);
            assert_eq!(event_type, CoreEventType::Title(Some("hi".into())));
            assert_eq!(terminal, "t1");
        }
        other => panic!("unexpected notification: {other:?}"),
    }

    session.close("done");
    let _ = server.await;
    let _ = std::fs::remove_file(&sock);
}

#[tokio::test]
async fn framed_events_reassemble_lines_across_frames_and_return_byte_credits() {
    let sock = temp_socket_path("ev-split");
    let listener = UnixListener::bind(&sock).unwrap();
    let credited = Arc::new(AtomicUsize::new(0));
    let credited_server = Arc::clone(&credited);

    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        let _ = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        stream
            .write_all(hello_reply(1, "core-ev", true, &[]).as_bytes())
            .await
            .unwrap();

        let req = read_one_frame(&mut stream, &mut buf).await.unwrap();
        assert_eq!(req.channel, CONTROL_CHANNEL);
        let parsed: Value = serde_json::from_slice(&req.payload).unwrap();
        let sub_id = parsed["id"].as_u64().unwrap();

        // Coalesce subscribe reply + split event frames in the same write!
        let reply = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": sub_id,
            "result": { "channel": 5, "seq": 1, "terminals": [] }
        }))
        .unwrap();
        let event_line_1 = br#"{"jsonrpc":"2.0","method":"event","params":{"seq":2,"type":"future_event_v2","terminal":"t1","data":{"extra":true}}}"#;
        let event_line_2 = br#"{"jsonrpc":"2.0","method":"heartbeat"}"#;

        let mut payload = Vec::new();
        payload.extend_from_slice(&encode_frame(0, FrameKind::Data, &reply).unwrap());
        // Split event_line_1 across 3 separate frames, then coalesce blank line + event_line_2!
        payload.extend_from_slice(&encode_frame(5, FrameKind::Data, &event_line_1[..25]).unwrap());
        payload
            .extend_from_slice(&encode_frame(5, FrameKind::Data, &event_line_1[25..70]).unwrap());
        let mut tail = event_line_1[70..].to_vec();
        tail.extend_from_slice(b"\n   \r\n");
        tail.extend_from_slice(event_line_2);
        tail.push(b'\n');
        payload.extend_from_slice(&encode_frame(5, FrameKind::Data, &tail).unwrap());
        stream.write_all(&payload).await.unwrap();

        // Collect returned CREDIT frames on channel 5.
        let expected_bytes = event_line_1.len() + 6 + event_line_2.len() + 1;
        while credited_server.load(Ordering::Acquire) < expected_bytes {
            let Some(frame) = read_one_frame(&mut stream, &mut buf).await else {
                break;
            };
            if frame.channel == 5 && frame.kind == FrameKind::Credit {
                let bytes = decode_credit_payload(&frame.payload).unwrap() as usize;
                credited_server.fetch_add(bytes, Ordering::AcqRel);
            }
        }
    });

    let session = CoreSession::connect(
        &sock,
        CoreSessionOptions {
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let mut sub = session
        .subscribe_events(EventsSubscribeParams::default(), None)
        .await
        .unwrap();
    assert_eq!(sub.channel(), Some(5));

    let ev1 = sub.next_event().await.unwrap().unwrap();
    match ev1 {
        CoreEventNotification::Event {
            seq,
            event_type,
            terminal,
            ..
        } => {
            assert_eq!(seq, 2);
            assert_eq!(
                event_type,
                CoreEventType::Unknown {
                    name: "future_event_v2".into(),
                    data: json!({"extra":true})
                }
            );
            assert_eq!(terminal, "t1");
        }
        other => panic!("unexpected ev1: {other:?}"),
    }

    let ev2 = sub.next_event().await.unwrap().unwrap();
    assert_eq!(ev2, CoreEventNotification::Heartbeat);

    tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .expect("server must receive all returned byte credits")
        .unwrap();
    assert!(credited.load(Ordering::Acquire) > 0);

    session.close("done");
    let _ = std::fs::remove_file(&sock);
}

#[tokio::test]
async fn newer_core_unknown_enum_values_and_unknown_fields_work_cleanly() {
    let sock = temp_socket_path("forward");
    let listener = UnixListener::bind(&sock).unwrap();

    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        let _ = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        stream
            .write_all(hello_reply(1, "core-future", true, &["quantum_sync"]).as_bytes())
            .await
            .unwrap();

        loop {
            let Some(frame) = read_one_frame(&mut stream, &mut buf).await else {
                break;
            };
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap();
            let resp = match method {
                "terminal.list" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "terminals": [{
                            "address": "t1",
                            "labels": {},
                            "argv": ["claude"],
                            "cwd": "/tmp",
                            "state": "hibernating",
                            "created_ms": 123,
                            "screen": "reconstructed_v2",
                            "cols": 100,
                            "rows": 30,
                            "status": {
                                "state": "planning_v3",
                                "kind": "biometric",
                                "msg": "waiting",
                                "x_status_extra": [1, 2]
                            },
                            "x_terminal_extra": "kept_ignored"
                        }],
                        "hidden_finished": 0,
                        "machines": [{
                            "name": "m1",
                            "target": "ssh://m1",
                            "id": "mid",
                            "host": "m1.local",
                            "version": "1.0.0",
                            "state": "migrating",
                            "x_machine_extra": true
                        }],
                        "x_list_extra": 99
                    }
                }),
                "terminal.interrupt" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "key": "esc",
                        "outcome": "deferred_to_agent",
                        "x_interrupt_extra": "ok"
                    }
                }),
                "terminal.read" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "text": "hello",
                        "complete": true,
                        "how": "virtual_snapshot",
                        "x_read_extra": 1
                    }
                }),
                "doc.set" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {
                        "code": -32099,
                        "message": "rate limited",
                        "data": { "kind": "rate_limited", "retry_ms": 250 }
                    }
                }),
                _ => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            };
            let encoded =
                encode_frame(0, FrameKind::Data, &serde_json::to_vec(&resp).unwrap()).unwrap();
            stream.write_all(&encoded).await.unwrap();
        }
    });

    let session = CoreSession::connect(
        &sock,
        CoreSessionOptions {
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let list = session
        .terminal_list(TerminalListParams::default())
        .await
        .unwrap();
    assert_eq!(list.terminals.len(), 1);
    let t = &list.terminals[0];
    assert_eq!(t.state, TerminalState::Unknown("hibernating".into()));
    assert_eq!(
        t.screen,
        ScreenExactness::Unknown("reconstructed_v2".into())
    );
    let status = t.status.as_ref().unwrap();
    assert_eq!(
        status.state,
        AgentStatusState::Unknown("planning_v3".into())
    );
    assert_eq!(status.kind, Some(BlockedKind::Unknown("biometric".into())));
    assert_eq!(
        list.machines[0].state,
        MachineState::Unknown("migrating".into())
    );

    let interrupt = session
        .terminal_interrupt(TerminalInterruptParams {
            terminal: "t1".into(),
            timeout: None,
        })
        .await
        .unwrap();
    assert_eq!(
        interrupt.outcome,
        InterruptOutcome::Unknown("deferred_to_agent".into())
    );

    let read = session
        .terminal_read(TerminalReadParams {
            caller: None,
            lines: None,
            terminal: "t1".into(),
        })
        .await
        .unwrap();
    assert_eq!(read.how, ReadHow::Unknown("virtual_snapshot".into()));

    let err = session
        .doc_set("herdr-app", 1, json!({}))
        .await
        .unwrap_err();
    match err {
        CoreError::Rpc(rpc) => {
            assert_eq!(rpc.kind, CoreErrorKind::Unknown("rate_limited".into()));
        }
        other => panic!("expected RPC error, got {other:?}"),
    }

    session.close("done");
    let _ = server.await;
    let _ = std::fs::remove_file(&sock);
}

async fn accept_probe(listener: &UnixListener) -> UnixStream {
    let (mut stream, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
        .await
        .unwrap()
        .unwrap();
    read_ndjson_line(&mut stream, &mut Vec::new())
        .await
        .unwrap();
    stream
}

async fn answer_probe(listener: &UnixListener) -> UnixStream {
    let mut stream = accept_probe(listener).await;
    stream
        .write_all(hello_reply(1, "core-A", false, &[]).as_bytes())
        .await
        .unwrap();
    stream
}

async fn idle_session(name: &str, max_in_flight: usize) -> (CoreSession, UnixListener, UnixStream) {
    let sock = temp_socket_path(name);
    let listener = UnixListener::bind(&sock).unwrap();
    let options = CoreSessionOptions {
        idle_heartbeat: None,
        max_in_flight,
        ..Default::default()
    };
    let (session, peer) = tokio::join!(
        Box::pin(CoreSession::connect(&sock, options)),
        answer_probe(&listener)
    );
    (session.unwrap(), listener, peer)
}

#[tokio::test]
async fn rpc_timeout_includes_waiting_for_a_free_slot() {
    let (session, _listener, mut peer) = idle_session("rpc-slot", 1).await;
    let params = json!({});
    let mut first =
        Box::pin(session.call_raw("terminal.list", &params, CoreRpcCallOptions::default()));
    let mut buf = Vec::new();
    tokio::select! {
        _ = &mut first => panic!("the server has not replied"),
        request = read_ndjson_line(&mut peer, &mut buf) => {
            assert_eq!(request.unwrap()["method"], "terminal.list");
        }
    }

    let write = session.call_raw(
        "terminal.close",
        &params,
        CoreRpcCallOptions {
            timeout: Some(Duration::from_millis(20)),
            write: true,
        },
    );
    let result = tokio::time::timeout(Duration::from_secs(1), write).await;
    drop(first);
    session.close("done");
    std::fs::remove_file(session.path()).unwrap();
    let err = result
        .expect("the queue must respect the RPC deadline")
        .unwrap_err();
    assert!(!err.is_write_outcome_unknown());
    assert!(matches!(
        err, CoreError::Session(error) if error.code == CoreSessionErrorCode::Timeout
    ));
}

#[tokio::test]
async fn a_cancelled_probe_leader_cannot_poison_the_next_round() {
    let (session, listener, _peer) = idle_session("cancel-hb", 1).await;
    let mut leader = Box::pin(session.probe_now(HeartbeatTrigger::Manual));
    let _stalled = tokio::select! {
        _ = &mut leader => panic!("the first probe must wait"),
        stream = accept_probe(&listener) => stream,
    };
    // Poll the follower before cancelling the leader.
    let (result, _fresh) = tokio::join!(biased;
        session.probe_now(HeartbeatTrigger::Wake),
        async {
            drop(leader);
            answer_probe(&listener).await
        }
    );
    assert_eq!(result.unwrap().id, *session.core_id());
    session.close("done");
    std::fs::remove_file(session.path()).unwrap();
}

#[tokio::test]
async fn a_wake_probe_does_not_reuse_the_pre_sleep_socket() {
    let (session, listener, _peer) = idle_session("wake-hb", 1).await;
    let mut before_sleep = Box::pin(session.probe_now(HeartbeatTrigger::Manual));
    let _stalled = tokio::select! {
        _ = &mut before_sleep => panic!("the first probe must wait"),
        stream = accept_probe(&listener) => stream,
    };
    session.pause_heartbeat();
    let (awake, prior, _fresh) = tokio::join!(
        session.resume_heartbeat(true),
        before_sleep,
        answer_probe(&listener)
    );
    assert!(awake);
    assert!(matches!(
        prior, Err(CoreError::Session(error)) if error.code == CoreSessionErrorCode::Aborted
    ));
    session.close("done");
    std::fs::remove_file(session.path()).unwrap();
}

#[tokio::test]
async fn idle_heartbeat_detects_identity_change_and_terminates_session() {
    let sock = temp_socket_path("hb");
    let listener = UnixListener::bind(&sock).unwrap();

    let server = tokio::spawn(async move {
        // Connection 1: initial session with core-A.
        let (mut stream1, _) = listener.accept().await.unwrap();
        let mut buf1 = Vec::new();
        let _ = read_ndjson_line(&mut stream1, &mut buf1).await.unwrap();
        stream1
            .write_all(hello_reply(1, "core-A", true, &[]).as_bytes())
            .await
            .unwrap();

        // Connection 2: first probe returns core-A (healthy).
        let (mut stream2, _) = listener.accept().await.unwrap();
        let mut buf2 = Vec::new();
        let _ = read_ndjson_line(&mut stream2, &mut buf2).await.unwrap();
        stream2
            .write_all(hello_reply(1, "core-A", false, &[]).as_bytes())
            .await
            .unwrap();
        drop(stream2);

        // Connection 3: second probe returns core-B (core restarted with new identity!).
        let (mut stream3, _) = listener.accept().await.unwrap();
        let mut buf3 = Vec::new();
        let _ = read_ndjson_line(&mut stream3, &mut buf3).await.unwrap();
        stream3
            .write_all(hello_reply(1, "core-B", false, &[]).as_bytes())
            .await
            .unwrap();
        drop(stream3);
        tokio::time::sleep(Duration::from_millis(100)).await;
        drop(stream1);
    });

    let session = CoreSession::connect(
        &sock,
        CoreSessionOptions {
            idle_heartbeat: Some(Duration::from_millis(60)),
            probe_timeout: Duration::from_secs(1),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let mut hb_rx = session.subscribe_heartbeats();

    let first_hb = tokio::time::timeout(Duration::from_secs(2), hb_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first_hb.trigger, HeartbeatTrigger::Idle);
    assert_eq!(first_hb.outcome, HeartbeatOutcome::Ok);

    let second_hb = tokio::time::timeout(Duration::from_secs(2), hb_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(second_hb.outcome, HeartbeatOutcome::IdentityChanged);

    let closed_err = tokio::time::timeout(Duration::from_secs(2), session.closed())
        .await
        .unwrap();
    assert!(matches!(closed_err, CoreError::IdentityChanged(_)));

    // Also test standalone probe_core_alive error classification when socket is gone.
    let _ = server.await;
    let _ = std::fs::remove_file(&sock);
    let probe_err = probe_core_alive(&sock, None, Duration::from_millis(200))
        .await
        .unwrap_err();
    assert!(matches!(
        probe_err,
        CoreError::Session(e)
            if e.stage == CoreSessionErrorStage::Connect
                && e.code == CoreSessionErrorCode::ConnectFailed
    ));
}

/// The Host daemon looks at a screen this way for Chat. The look must not move the PTY, also on a
/// core that would let this client control the size (ADR-0095).
#[tokio::test]
async fn an_observing_viewer_names_no_size_and_never_controls_it() {
    let sock = temp_socket_path("observe");
    let listener = UnixListener::bind(&sock).unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        let _ = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        stream
            .write_all(hello_reply(1, "core-size", true, &["size_control"]).as_bytes())
            .await
            .unwrap();
        loop {
            let frame = read_one_frame(&mut stream, &mut buf).await.unwrap();
            let request: Value = serde_json::from_slice(&frame.payload).unwrap();
            if request["method"] == "terminal.attach" {
                break request["params"].clone();
            }
        }
    });
    let session = CoreSession::connect(&sock, CoreSessionOptions::default())
        .await
        .unwrap();
    assert!(session.supports_size_control());
    // This core never answers; only the request matters.
    let options = ViewerOptions {
        attach_timeout: Some(Duration::from_millis(200)),
        ..ViewerOptions::default()
    };
    assert!(
        TerminalViewer::observe(&session, "t1", options)
            .await
            .is_err()
    );
    let params = server.await.unwrap();
    session.close("done");
    let _ = std::fs::remove_file(&sock);

    assert_eq!(params["observe"], true);
    assert_eq!((&params["cols"], &params["rows"]), (&json!(0), &json!(0)));
    assert!(params["size_control"].is_null(), "{params}");
    assert!(params["resumed"].is_null(), "{params}");
}

#[tokio::test]
async fn legacy_core_observe_uses_size_polling_fallback() {
    let sock = temp_socket_path("poll");
    let listener = UnixListener::bind(&sock).unwrap();
    let cols = Arc::new(AtomicU16::new(80));
    let cols_server = Arc::clone(&cols);

    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        let _ = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        stream
            .write_all(hello_reply(1, "core-legacy", true, &[]).as_bytes())
            .await
            .unwrap();

        let mut polls = 0usize;
        loop {
            let Some(frame) = read_one_frame(&mut stream, &mut buf).await else {
                break;
            };
            if frame.channel != CONTROL_CHANNEL {
                continue;
            }
            let req: Value = serde_json::from_slice(&frame.payload).unwrap();
            let id = req["id"].as_u64().unwrap();
            let method = req["method"].as_str().unwrap();
            match method {
                "terminal.attach" => {
                    // Older core: resize_notifications = false, no size_control!
                    let resp = json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "channel": 3,
                            "resize_notifications": false,
                            "automatic_input": false,
                            "terminal": {
                                "address": "t1",
                                "labels": {},
                                "argv": ["sh"],
                                "cwd": "/tmp",
                                "state": "live",
                                "created_ms": 1,
                                "screen": "exact",
                                "cols": 80,
                                "rows": 24
                            }
                        }
                    });
                    let mut wire =
                        encode_frame(0, FrameKind::Data, &serde_json::to_vec(&resp).unwrap())
                            .unwrap();
                    wire.extend_from_slice(&encode_frame(3, FrameKind::Data, b"prompt$ ").unwrap());
                    stream.write_all(&wire).await.unwrap();
                }
                "terminal.get" => {
                    polls += 1;
                    if polls >= 2 {
                        cols_server.store(120, Ordering::Release);
                    }
                    let c = cols_server.load(Ordering::Acquire);
                    let resp = json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "address": "t1",
                            "labels": {},
                            "argv": ["sh"],
                            "cwd": "/tmp",
                            "state": "live",
                            "created_ms": 1,
                            "screen": "exact",
                            "cols": c,
                            "rows": 24
                        }
                    });
                    let wire =
                        encode_frame(0, FrameKind::Data, &serde_json::to_vec(&resp).unwrap())
                            .unwrap();
                    stream.write_all(&wire).await.unwrap();
                }
                _ => {}
            }
        }
    });

    let session = CoreSession::connect(
        &sock,
        CoreSessionOptions {
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let mut viewer = TerminalViewer::observe(
        &session,
        "t1",
        ViewerOptions {
            poll_initial_interval: Duration::from_millis(25),
            poll_max_interval: Duration::from_millis(60),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(viewer.is_polling_size());

    let mut saw_initial_grid = false;
    let mut saw_data = false;
    let mut saw_polled_resize = false;

    for _ in 0..8 {
        let ev = tokio::time::timeout(Duration::from_secs(2), viewer.next_event())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        match ev {
            ViewerEvent::Resize(Grid { cols: 80, rows: 24 }) => saw_initial_grid = true,
            ViewerEvent::Data(bytes) if bytes == b"prompt$ " => saw_data = true,
            ViewerEvent::Resize(Grid {
                cols: 120,
                rows: 24,
            }) => {
                saw_polled_resize = true;
                break;
            }
            _ => {}
        }
    }

    assert!(saw_initial_grid);
    assert!(saw_data);
    assert!(saw_polled_resize);

    viewer.close();
    session.close("done");
    let _ = server.await;
    let _ = std::fs::remove_file(&sock);
}

#[tokio::test]
async fn write_rpc_disconnect_reports_outcome_unknown_and_handoff_preserves_state() {
    let sock = temp_socket_path("handoff");
    let listener = UnixListener::bind(&sock).unwrap();

    let server = tokio::spawn(async move {
        // Conn 1: disconnect immediately on write RPC to verify outcome_unknown.
        let (mut s1, _) = listener.accept().await.unwrap();
        let mut b1 = Vec::new();
        let _ = read_ndjson_line(&mut s1, &mut b1).await.unwrap();
        s1.write_all(hello_reply(1, "core-h", true, &[]).as_bytes())
            .await
            .unwrap();
        let _ = read_one_frame(&mut s1, &mut b1).await.unwrap();
        drop(s1);

        // Conn 2: framed session that attaches channel 9, then gets handed off to a new CoreSession.
        let (mut s2, _) = listener.accept().await.unwrap();
        let mut b2 = Vec::new();
        let _ = read_ndjson_line(&mut s2, &mut b2).await.unwrap();
        s2.write_all(hello_reply(1, "core-h", true, &[]).as_bytes())
            .await
            .unwrap();

        let attach_req = read_one_frame(&mut s2, &mut b2).await.unwrap();
        let req_json: Value = serde_json::from_slice(&attach_req.payload).unwrap();
        let attach_id = req_json["id"].as_u64().unwrap();
        let resp = json!({
            "jsonrpc": "2.0",
            "id": attach_id,
            "result": {
                "channel": 9,
                "resize_notifications": true,
                "automatic_input": true,
                "terminal": {
                    "address": "t9",
                    "labels": {},
                    "argv": ["sh"],
                    "cwd": "/tmp",
                    "state": "live",
                    "created_ms": 1,
                    "screen": "exact",
                    "cols": 80,
                    "rows": 24
                }
            }
        });
        let mut wire =
            encode_frame(0, FrameKind::Data, &serde_json::to_vec(&resp).unwrap()).unwrap();
        wire.extend_from_slice(
            &encode_frame(
                9,
                FrameKind::Resize,
                &encode_resize_payload(Grid { cols: 80, rows: 24 }),
            )
            .unwrap(),
        );
        wire.extend_from_slice(&encode_frame(9, FrameKind::Data, b"before-handoff").unwrap());
        s2.write_all(&wire).await.unwrap();

        // Wait a tiny beat, then send post-handoff frame on the SAME socket without a new hello!
        tokio::time::sleep(Duration::from_millis(60)).await;
        s2.write_all(&encode_frame(9, FrameKind::Data, b"after-handoff").unwrap())
            .await
            .unwrap();

        // Also handle an RPC after handoff on the same socket.
        if let Some(rpc_frame) = read_one_frame(&mut s2, &mut b2).await {
            let rpc: Value = serde_json::from_slice(&rpc_frame.payload).unwrap();
            let id = rpc["id"].as_u64().unwrap();
            let list_resp = json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "terminals": [], "hidden_finished": 0, "machines": [] }
            });
            s2.write_all(
                &encode_frame(0, FrameKind::Data, &serde_json::to_vec(&list_resp).unwrap())
                    .unwrap(),
            )
            .await
            .unwrap();
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    });

    // 1. Verify write outcome_unknown on disconnect.
    let s1 = CoreSession::connect(
        &sock,
        CoreSessionOptions {
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let err = s1
        .call_raw(
            "doc.set",
            &json!({ "name": "herdr-app", "version": 0, "value": {} }),
            CoreRpcCallOptions {
                write: true,
                timeout: Some(Duration::from_secs(2)),
            },
        )
        .await
        .unwrap_err();
    assert!(err.is_write_outcome_unknown());

    // 2. Connect, attach, receive initial data without returning credit, export handoff, adopt!
    let s2 = CoreSession::connect(
        &sock,
        CoreSessionOptions {
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let mut ch = s2
        .attach_terminal(
            TerminalAttachParams {
                caller: None,
                cols: 80,
                display: None,
                history: None,
                observe: Some(true),
                resize_notifications: Some(true),
                resumed: None,
                rows: 24,
                terminal: "t9".into(),
                size_control: None,
            },
            None,
        )
        .await
        .unwrap();
    let terminal_meta = ch.terminal().clone();
    assert_eq!(
        ch.next_frame().await.unwrap().unwrap(),
        herdr_client::session::AttachFrame::Resize(Grid { cols: 80, rows: 24 })
    );
    assert_eq!(
        ch.next_frame().await.unwrap().unwrap(),
        herdr_client::session::AttachFrame::Data(b"before-handoff".to_vec())
    );

    // Export handoff while channel 9 still has 14 bytes of outstanding unreturned credit!
    let handoff = s2.export_handoff().await.unwrap();
    assert_eq!(handoff.metadata.core_id.as_str(), "core-h");
    assert_eq!(handoff.metadata.outstanding_credit.get(&9), Some(&14));

    // Round-trip through OwnedFd + metadata (as SCM_RIGHTS would pass across processes).
    let (fd, meta) = handoff.into_fd_and_metadata();
    let reconstructed =
        herdr_client::handoff::CoreConnectionHandoff::from_fd_and_metadata(fd, meta);

    let adopted = CoreSession::adopt_handoff(
        reconstructed,
        &CoreSessionOptions {
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .unwrap();
    let mut adopted_ch = adopted
        .adopt_attach_channel(AdoptedAttachSpec {
            channel: 9,
            terminal: terminal_meta,
            features: AttachFeatures {
                resize_notifications: true,
                size_control: false,
                automatic_input: true,
            },
        })
        .await
        .unwrap();

    let next = tokio::time::timeout(Duration::from_secs(2), adopted_ch.next_frame())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        next,
        herdr_client::session::AttachFrame::Data(b"after-handoff".to_vec())
    );

    let list = adopted
        .terminal_list(TerminalListParams::default())
        .await
        .unwrap();
    assert_eq!(list.terminals, Vec::<herdr_client::types::Terminal>::new());

    adopted_ch.close();
    adopted.close("done");
    let _ = server.await;
    let _ = std::fs::remove_file(&sock);
}

#[tokio::test]
async fn dropping_a_queued_write_before_dispatch_keeps_it_off_the_wire() {
    let sock = temp_socket_path("cancel-before-dispatch");
    let listener = UnixListener::bind(&sock).unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        let _ = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        stream
            .write_all(hello_reply(1, "core-cancel", true, &[]).as_bytes())
            .await
            .unwrap();
        let frame = read_one_frame(&mut stream, &mut buf).await.unwrap();
        let request: Value = serde_json::from_slice(&frame.payload).unwrap();
        assert_eq!(request["method"], "terminal.list");
        let response = json!({
            "jsonrpc": "2.0",
            "id": request["id"],
            "result": { "terminals": [], "hidden_finished": 0, "machines": [] }
        });
        stream
            .write_all(
                &encode_frame(0, FrameKind::Data, &serde_json::to_vec(&response).unwrap()).unwrap(),
            )
            .await
            .unwrap();
    });
    let session = CoreSession::connect(&sock, CoreSessionOptions::default())
        .await
        .unwrap();
    // Poll once on the same thread, then drop before the driver can receive the command.
    let params = json!({});
    tokio::select! {
        biased;
        _ = session.call_raw("terminal.close", &params, CoreRpcCallOptions { write: true, timeout: None }) => panic!("write completed before the driver ran"),
        () = std::future::ready(()) => {}
    }
    let listed = session.terminal_list(TerminalListParams::default()).await;
    session.close("done");
    let _ = std::fs::remove_file(&sock);
    server.await.unwrap();
    listed.unwrap();
}

#[tokio::test]
async fn timed_out_channel_rpc_keeps_session_open_and_closes_orphan_channel_on_late_reply() {
    let sock = temp_socket_path("orphan");
    let listener = UnixListener::bind(&sock).unwrap();

    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        let _ = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        stream
            .write_all(hello_reply(1, "core-orphan", true, &[]).as_bytes())
            .await
            .unwrap();

        // Receive events.subscribe, intentionally delay reply past caller timeout.
        let sub_req = read_one_frame(&mut stream, &mut buf).await.unwrap();
        let req_json: Value = serde_json::from_slice(&sub_req.payload).unwrap();
        let sub_id = req_json["id"].as_u64().unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;

        let late_reply = json!({
            "jsonrpc": "2.0",
            "id": sub_id,
            "result": { "channel": 42, "seq": 0, "terminals": [] }
        });
        stream
            .write_all(
                &encode_frame(
                    0,
                    FrameKind::Data,
                    &serde_json::to_vec(&late_reply).unwrap(),
                )
                .unwrap(),
            )
            .await
            .unwrap();

        // Expect client to send CLOSE on orphan channel 42, plus answer a subsequent terminal.list!
        let mut saw_orphan_close = false;
        let mut saw_list = false;
        while !(saw_orphan_close && saw_list) {
            let Some(frame) = read_one_frame(&mut stream, &mut buf).await else {
                break;
            };
            if frame.channel == 42 && frame.kind == FrameKind::Close {
                saw_orphan_close = true;
                // Echo CLOSE back to retire closing_channels.
                stream
                    .write_all(&encode_frame(42, FrameKind::Close, &[]).unwrap())
                    .await
                    .unwrap();
            } else if frame.channel == CONTROL_CHANNEL && frame.kind == FrameKind::Data {
                let rpc: Value = serde_json::from_slice(&frame.payload).unwrap();
                if rpc["method"] == "terminal.list" {
                    saw_list = true;
                    let resp = json!({
                        "jsonrpc": "2.0",
                        "id": rpc["id"],
                        "result": { "terminals": [], "hidden_finished": 0, "machines": [] }
                    });
                    stream
                        .write_all(
                            &encode_frame(0, FrameKind::Data, &serde_json::to_vec(&resp).unwrap())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                }
            }
        }
        assert!(
            saw_orphan_close,
            "client must send CLOSE for late orphan channel"
        );
        assert!(
            saw_list,
            "session must remain usable after per-call timeout"
        );
    });

    let session = CoreSession::connect(
        &sock,
        CoreSessionOptions {
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let err = session
        .subscribe_events(
            EventsSubscribeParams::default(),
            Some(Duration::from_millis(25)),
        )
        .await
        .err()
        .expect("subscribe should time out");
    assert!(matches!(
        err,
        CoreError::Session(e) if e.code == CoreSessionErrorCode::Timeout
    ));
    assert!(session.is_open());

    // Wait past the server's late reply and make a normal RPC on the still-open session.
    tokio::time::sleep(Duration::from_millis(120)).await;
    let list = session
        .terminal_list(TerminalListParams::default())
        .await
        .unwrap();
    assert_eq!(list.terminals, Vec::<herdr_client::types::Terminal>::new());

    tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .unwrap()
        .unwrap();
    session.close("done");
    let _ = std::fs::remove_file(&sock);
}

#[tokio::test]
async fn event_stream_heartbeat_suppresses_duplicate_active_probe_until_heartbeats_stop() {
    let sock = temp_socket_path("evhb");
    let listener = UnixListener::bind(&sock).unwrap();
    let probes = Arc::new(AtomicUsize::new(0));
    let probes_server = Arc::clone(&probes);

    let server = tokio::spawn(async move {
        // Initial session connection.
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = Vec::new();
        let hello = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        assert_eq!(hello["method"], "hello");
        stream
            .write_all(hello_reply(1, "core-hb", false, &[]).as_bytes())
            .await
            .unwrap();
        let sub = read_ndjson_line(&mut stream, &mut buf).await.unwrap();
        assert_eq!(sub["method"], "events.subscribe");
        let sub_id = sub["id"].as_u64().unwrap();
        stream
            .write_all(
                format!(
                    "{}\n",
                    json!({"jsonrpc":"2.0","id":sub_id,"result":{"seq":1,"terminals":[]}})
                )
                .as_bytes(),
            )
            .await
            .unwrap();

        // Emit core event-stream heartbeats every 20 ms for 800 ms. With a 60 ms idle
        // heartbeat interval, the active hello probe must stay suppressed by inbound liveness.
        for _ in 0..40 {
            let notif = json!({"jsonrpc":"2.0","method":"heartbeat"});
            stream
                .write_all(format!("{notif}\n").as_bytes())
                .await
                .unwrap();
            if let Ok(Ok((mut probe_stream, _))) =
                tokio::time::timeout(Duration::from_millis(20), listener.accept()).await
            {
                probes_server.fetch_add(1, Ordering::SeqCst);
                let mut probe_buf = Vec::new();
                let _ = read_ndjson_line(&mut probe_stream, &mut probe_buf).await;
                let _ = probe_stream
                    .write_all(hello_reply(1, "core-hb", false, &[]).as_bytes())
                    .await;
            }
        }

        // Once heartbeats stop, the active probe must resume and detect liveness on the next
        // short-lived connection.
        let (mut probe_stream, _) = listener.accept().await.unwrap();
        probes_server.fetch_add(1, Ordering::SeqCst);
        let mut probe_buf = Vec::new();
        let _ = read_ndjson_line(&mut probe_stream, &mut probe_buf).await;
        let _ = probe_stream
            .write_all(hello_reply(1, "core-hb", false, &[]).as_bytes())
            .await;
        drop(probe_stream);
        tokio::time::sleep(Duration::from_millis(50)).await;
        drop(stream);
    });

    let session = CoreSession::connect(
        &sock,
        CoreSessionOptions {
            framed: false,
            idle_heartbeat: Some(Duration::from_millis(60)),
            probe_timeout: Duration::from_secs(1),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let mut sub = session
        .subscribe_events(EventsSubscribeParams::default(), None)
        .await
        .unwrap();
    // Wait long enough for several idle intervals while event heartbeats flow.
    let heartbeat = tokio::time::timeout(Duration::from_secs(1), async {
        loop {
            if matches!(
                sub.next_event().await,
                Some(Ok(CoreEventNotification::Heartbeat))
            ) {
                break;
            }
        }
    })
    .await;
    assert!(heartbeat.is_ok());
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert_eq!(
        probes.load(Ordering::SeqCst),
        0,
        "event heartbeat must suppress duplicate active hello probes"
    );

    // After event heartbeats stop, the idle active probe detects the still-healthy core.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while probes.load(Ordering::SeqCst) == 0 && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(probes.load(Ordering::SeqCst), 1);
    assert!(session.is_open());
    let _ = server.await;
    session.close("done");
    let _ = std::fs::remove_file(&sock);
}

#[test]
fn feed_decodes_foreground_clears_separately_from_backfill() {
    use herdr_client::events::{ForegroundChange, parse_event_notification};

    for (data, expected) in [
        (json!(null), ForegroundChange::Clear),
        (json!({"foreground": null}), ForegroundChange::Clear),
        (json!({"foreground": "invalid"}), ForegroundChange::Backfill),
        (json!(false), ForegroundChange::Backfill),
    ] {
        let notification = parse_event_notification(
            "event",
            json!({
                "seq": 3, "terminal": "t1", "type": "foreground", "data": data
            }),
        )
        .unwrap();
        assert!(matches!(notification, CoreEventNotification::Event {
            event_type: CoreEventType::Foreground(change), ..
        } if change == expected));
    }
}

#[test]
fn feed_requires_an_explicit_null_signal_for_shell_completion() {
    use herdr_client::events::parse_event_notification;

    for (data, expected) in [
        (
            json!({"reason": "exited", "exit_code": 0, "finished_ms": 7}),
            None,
        ),
        (
            json!({"reason": "exited", "exit_code": 0, "finished_ms": 7, "signal": null}),
            Some(7),
        ),
        (
            json!({"reason": "exited", "exit_code": 0, "finished_ms": 7, "signal": 9}),
            None,
        ),
    ] {
        let notification = parse_event_notification(
            "event",
            json!({
                "seq": 4, "terminal": "t1", "type": "finished", "data": data
            }),
        )
        .unwrap();
        assert!(matches!(notification, CoreEventNotification::Event {
            event_type: CoreEventType::Finished { successful_finish_ms }, ..
        } if successful_finish_ms == expected));
    }
}

#[test]
fn feed_keeps_document_routing_when_optional_fields_are_malformed() {
    use herdr_client::events::parse_event_notification;

    let notification = parse_event_notification("event", json!({
        "seq": 7, "type": "doc", "data": {"name": 3, "version": 5, "on": "box", "machine": "other"}
    })).unwrap();
    assert!(matches!(notification, CoreEventNotification::Event {
        event_type: CoreEventType::Doc { name, machine, version: Some(5) }, terminal, ..
    } if terminal.is_empty() && name == "herdr-app" && machine.as_deref() == Some("box")));
}
