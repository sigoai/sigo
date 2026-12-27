use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use sigo_channel::carrier::{CarrierParts, CarrierSender, memory_carrier_pair};
use sigo_channel::compression::decompress_message;
use sigo_channel::crypto::{AwsLcCryptoProvider, AwsLcDeviceSigner, CryptoProvider};
use sigo_channel::error::MuxError;
use sigo_channel::handshake::{
    DeviceAdmission, EnvironmentKey, InitiatorConfig, ResponderConfig, ResponderKeySelector,
    StaticEnvironmentKey,
};
use sigo_channel::limits::{
    HEARTBEAT_DEAD_TIMEOUT, HEARTBEAT_INTERVAL, MAX_SECURE_CHANNEL_FRAME, MAX_STREAMS,
};
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{KeepaliveConfig, MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_channel::transport::RekeyConfig;
use sigo_types::BoxFuture;

#[derive(Deserialize)]
struct MuxVectors {
    scenarios: Vec<MuxScenario>,
    errors: Vec<MuxErrorVector>,
}

#[derive(Deserialize)]
struct MuxScenario {
    name: String,
    steps: Vec<MuxStep>,
    wire: WireTrace,
}

#[derive(Deserialize)]
struct WireTrace {
    initiator: Vec<WireFrame>,
    responder: Vec<WireFrame>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum WireFrame {
    Inline {
        frame: String,
    },
    Hashed {
        length: usize,
        head: String,
        sha256: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum MuxStep {
    Open {
        actor: String,
        stream: u32,
        priority: String,
        compressible: bool,
        metadata: String,
    },
    Send {
        actor: String,
        stream: u32,
        message: MessageSpec,
    },
    Read {
        actor: String,
        stream: u32,
        message: MessageSpec,
    },
    ReadEnd {
        actor: String,
        stream: u32,
    },
    Close {
        actor: String,
        stream: u32,
    },
    Reset {
        actor: String,
        stream: u32,
    },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum MessageSpec {
    Hex { hex: String },
    Pattern { length: usize, pattern: String },
}

impl MessageSpec {
    fn to_bytes(&self) -> Vec<u8> {
        match self {
            Self::Hex { hex: h } => hex::decode(h).expect("decode message hex"),
            Self::Pattern { length, pattern } => {
                assert_eq!(pattern, "index-mod-251");
                (0..*length)
                    .map(|i| u8::try_from(i % 251).unwrap())
                    .collect()
            }
        }
    }
}

#[derive(Deserialize)]
struct MuxErrorVector {
    name: String,
    frames: Vec<String>,
    error: String,
}

fn load_vectors() -> MuxVectors {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/golden-vectors/vectors/secure-channel/mux.json"
    );
    let raw = std::fs::read_to_string(path).expect("read mux.json");
    serde_json::from_str(&raw).expect("parse mux.json")
}

fn parse_priority(name: &str) -> StreamPriority {
    match name {
        "control" => StreamPriority::Control,
        "interactive-terminal" => StreamPriority::InteractiveTerminal,
        "metadata" => StreamPriority::Metadata,
        "background-terminal" => StreamPriority::BackgroundTerminal,
        "bulk" => StreamPriority::Bulk,
        other => panic!("unknown priority `{other}`"),
    }
}

struct TapSender {
    inner: Box<dyn CarrierSender>,
    recorded: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl CarrierSender for TapSender {
    fn max_frame_size(&self) -> usize {
        self.inner.max_frame_size()
    }

    fn send(&mut self, frame: Vec<u8>) -> BoxFuture<'_, Result<(), MuxError>> {
        self.recorded.lock().unwrap().push(frame.clone());
        self.inner.send(frame)
    }
}

fn tap_carrier(mut parts: CarrierParts) -> (CarrierParts, Arc<Mutex<Vec<Vec<u8>>>>) {
    let recorded = Arc::new(Mutex::new(Vec::new()));
    parts.sender = Box::new(TapSender {
        inner: parts.sender,
        recorded: Arc::clone(&recorded),
    });
    (parts, recorded)
}

async fn settle() {
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
}

async fn accept_until_stream(
    session: &MuxSession,
    streams: &mut HashMap<u32, Arc<MuxStream>>,
    target_id: u32,
) {
    while !streams.contains_key(&target_id) {
        let s = tokio::time::timeout(Duration::from_secs(2), session.accept_stream())
            .await
            .expect("timed out waiting for peer stream")
            .expect("session closed before peer stream arrived");
        streams.insert(s.id(), Arc::new(s));
    }
}

#[tokio::test]
async fn replays_all_mux_golden_scenarios() {
    let vectors = load_vectors();
    let crypto = AwsLcCryptoProvider;
    assert_eq!(vectors.scenarios.len(), 5);

    for scenario in &vectors.scenarios {
        let (raw_init, raw_resp) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let (init_carrier, init_wire) = tap_carrier(raw_init);
        let (resp_carrier, resp_wire) = tap_carrier(raw_resp);

        let init_session = MuxSession::open_local(
            init_carrier,
            SessionRole::Initiator,
            SessionOptions::default(),
        );
        let resp_session = MuxSession::open_local(
            resp_carrier,
            SessionRole::Responder,
            SessionOptions::default(),
        );

        let mut init_streams: HashMap<u32, Arc<MuxStream>> = HashMap::new();
        let mut resp_streams: HashMap<u32, Arc<MuxStream>> = HashMap::new();

        for step in &scenario.steps {
            match step {
                MuxStep::Open {
                    actor,
                    stream,
                    priority,
                    compressible,
                    metadata,
                } => {
                    let (sess, map) = if actor == "initiator" {
                        (&init_session, &mut init_streams)
                    } else {
                        (&resp_session, &mut resp_streams)
                    };
                    let opts = StreamOptions::new(parse_priority(priority))
                        .with_compressible(*compressible)
                        .with_metadata(hex::decode(metadata).unwrap());
                    let opened = sess.open_stream(&opts).unwrap();
                    assert_eq!(opened.id(), *stream);
                    map.insert(opened.id(), Arc::new(opened));
                }
                MuxStep::Send {
                    actor,
                    stream,
                    message,
                } => {
                    let (sess, map) = if actor == "initiator" {
                        (&init_session, &mut init_streams)
                    } else {
                        (&resp_session, &mut resp_streams)
                    };
                    accept_until_stream(sess, map, *stream).await;
                    let s = Arc::clone(map.get(stream).unwrap());
                    let bytes = message.to_bytes();
                    tokio::spawn(async move {
                        let _ = s.send(bytes).await;
                    });
                }
                MuxStep::Read {
                    actor,
                    stream,
                    message,
                } => {
                    let (sess, map) = if actor == "initiator" {
                        (&init_session, &mut init_streams)
                    } else {
                        (&resp_session, &mut resp_streams)
                    };
                    accept_until_stream(sess, map, *stream).await;
                    let s = Arc::clone(map.get(stream).unwrap());
                    let got = tokio::time::timeout(Duration::from_secs(2), s.recv())
                        .await
                        .expect("read timeout")
                        .expect("read error")
                        .expect("unexpected EOF");
                    assert_eq!(
                        got,
                        message.to_bytes(),
                        "read mismatch in {}",
                        scenario.name
                    );
                }
                MuxStep::ReadEnd { actor, stream } => {
                    let (sess, map) = if actor == "initiator" {
                        (&init_session, &mut init_streams)
                    } else {
                        (&resp_session, &mut resp_streams)
                    };
                    accept_until_stream(sess, map, *stream).await;
                    let s = Arc::clone(map.get(stream).unwrap());
                    let got = tokio::time::timeout(Duration::from_secs(2), s.recv())
                        .await
                        .expect("read-end timeout")
                        .expect("read-end error");
                    assert!(got.is_none(), "expected EOF in {}", scenario.name);
                }
                MuxStep::Close { actor, stream } => {
                    let (sess, map) = if actor == "initiator" {
                        (&init_session, &mut init_streams)
                    } else {
                        (&resp_session, &mut resp_streams)
                    };
                    accept_until_stream(sess, map, *stream).await;
                    map.get(stream).unwrap().close();
                }
                MuxStep::Reset { actor, stream } => {
                    let (sess, map) = if actor == "initiator" {
                        (&init_session, &mut init_streams)
                    } else {
                        (&resp_session, &mut resp_streams)
                    };
                    accept_until_stream(sess, map, *stream).await;
                    map.get(stream).unwrap().reset();
                }
            }
            settle().await;
        }

        init_session.close("done");
        settle().await;

        let actual_init = init_wire.lock().unwrap().clone();
        let actual_resp = resp_wire.lock().unwrap().clone();

        if scenario.name == "compressed-message" {
            // Compressed DATA bytes are implementation-dependent (flate2 vs fflate);
            // verify frame structure, lengths, inflated payload, and exact credit accounting.
            assert_eq!(actual_init.len(), scenario.wire.initiator.len());
            assert_eq!(actual_resp.len(), scenario.wire.responder.len());
            // Frame 0: OPEN exact match.
            let WireFrame::Inline {
                frame: open_hex, ..
            } = &scenario.wire.initiator[0]
            else {
                panic!("expected inline OPEN");
            };
            assert_eq!(hex::encode(&actual_init[0]), *open_hex);
            // Frame 1: compressed DATA frame.
            let comp_frame = &actual_init[1];
            assert_eq!(comp_frame[0], 0x11);
            assert_eq!(u32::from_be_bytes(comp_frame[1..5].try_into().unwrap()), 1);
            assert_eq!(comp_frame[5], 0x07); // START | END | COMPRESSED
            let orig_len = u32::from_be_bytes(comp_frame[6..10].try_into().unwrap()) as usize;
            let wire_len = u32::from_be_bytes(comp_frame[10..14].try_into().unwrap()) as usize;
            assert_eq!(orig_len, 4128);
            assert!(wire_len < orig_len);
            assert_eq!(comp_frame.len(), 14 + wire_len);
            let inflated = decompress_message(&comp_frame[14..], orig_len).unwrap();
            let expected_msg = match &scenario.steps[1] {
                MuxStep::Send { message, .. } => message.to_bytes(),
                _ => unreachable!(),
            };
            assert_eq!(inflated, expected_msg);
            // Frame 2: short plain message exact match.
            let WireFrame::Inline {
                frame: plain_hex, ..
            } = &scenario.wire.initiator[2]
            else {
                panic!("expected inline plain DATA");
            };
            assert_eq!(hex::encode(&actual_init[2]), *plain_hex);
            // Responder credit 0 equals 9 + wire_len, credit 1 exact match.
            assert_eq!(actual_resp[0][0], 0x12);
            assert_eq!(actual_resp[0][5], 1);
            assert_eq!(
                u32::from_be_bytes(actual_resp[0][6..10].try_into().unwrap()) as usize,
                9 + wire_len
            );
            let WireFrame::Inline {
                frame: credit1_hex, ..
            } = &scenario.wire.responder[1]
            else {
                panic!("expected inline credit 1");
            };
            assert_eq!(hex::encode(&actual_resp[1]), *credit1_hex);

            // ALSO feed the exact TS-captured fflate compressed frame from mux.json into a Rust
            // responder session (respecting one unread message per stream) and verify exact
            // decompression + exact responder CREDIT frames!
            let (mut raw_c, raw_s) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
            let (raw_s, s_wire) = tap_carrier(raw_s);
            let s_sess =
                MuxSession::open_local(raw_s, SessionRole::Responder, SessionOptions::default());
            let inline_hex = |wf: &WireFrame| match wf {
                WireFrame::Inline { frame } => hex::decode(frame).unwrap(),
                WireFrame::Hashed { .. } => panic!("expected inline"),
            };
            raw_c
                .sender
                .send(inline_hex(&scenario.wire.initiator[0]))
                .await
                .unwrap();
            raw_c
                .sender
                .send(inline_hex(&scenario.wire.initiator[1]))
                .await
                .unwrap();
            let stream = s_sess.accept_stream().await.unwrap();
            let m1 = stream.recv().await.unwrap().unwrap();
            assert_eq!(m1, expected_msg);
            raw_c
                .sender
                .send(inline_hex(&scenario.wire.initiator[2]))
                .await
                .unwrap();
            let m2 = stream.recv().await.unwrap().unwrap();
            assert_eq!(m2, b"short messages stay plain");
            settle().await;
            let s_frames = s_wire.lock().unwrap().clone();
            assert_eq!(s_frames.len(), scenario.wire.responder.len());
            for (idx, exp) in scenario.wire.responder.iter().enumerate() {
                let WireFrame::Inline { frame: h } = exp else {
                    panic!("expected inline");
                };
                assert_eq!(hex::encode(&s_frames[idx]), *h);
            }
            continue;
        }

        for (side_name, actual, expected) in [
            ("initiator", &actual_init, &scenario.wire.initiator),
            ("responder", &actual_resp, &scenario.wire.responder),
        ] {
            assert_eq!(
                actual.len(),
                expected.len(),
                "{} frame count mismatch in {}",
                side_name,
                scenario.name
            );
            for (idx, (got, exp)) in actual.iter().zip(expected.iter()).enumerate() {
                match exp {
                    WireFrame::Inline { frame, .. } => {
                        assert_eq!(
                            hex::encode(got),
                            *frame,
                            "{} frame[{idx}] mismatch in {}",
                            side_name,
                            scenario.name
                        );
                    }
                    WireFrame::Hashed {
                        length,
                        head,
                        sha256,
                    } => {
                        assert_eq!(
                            got.len(),
                            *length,
                            "{} frame[{idx}] length mismatch in {}",
                            side_name,
                            scenario.name
                        );
                        assert_eq!(
                            hex::encode(&got[..32]),
                            *head,
                            "{} frame[{idx}] head mismatch in {}",
                            side_name,
                            scenario.name
                        );
                        let digest = crypto.sha256(&[got]);
                        assert_eq!(
                            hex::encode(digest),
                            *sha256,
                            "{} frame[{idx}] sha256 mismatch in {}",
                            side_name,
                            scenario.name
                        );
                    }
                }
            }
        }
    }
}

#[tokio::test]
async fn replays_all_mux_error_golden_vectors() {
    let vectors = load_vectors();
    assert_eq!(vectors.errors.len(), 24);

    for case in &vectors.errors {
        let (mut client, host) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let responder =
            MuxSession::open_local(host, SessionRole::Responder, SessionOptions::default());
        for frame_hex in &case.frames {
            let _ = client.sender.send(hex::decode(frame_hex).unwrap()).await;
        }
        let err = tokio::time::timeout(Duration::from_secs(2), responder.closed())
            .await
            .unwrap_or_else(|_| panic!("responder did not close for error vector `{}`", case.name));
        assert_eq!(
            err.code(),
            case.error,
            "error code mismatch for `{}` (got {err:?})",
            case.name
        );
    }
}

#[tokio::test]
async fn terminal_stream_classes_prohibit_compression() {
    let (client, host) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let init = MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default());
    let _resp = MuxSession::open_local(host, SessionRole::Responder, SessionOptions::default());

    for priority in [
        StreamPriority::InteractiveTerminal,
        StreamPriority::BackgroundTerminal,
    ] {
        let err = init
            .open_stream(&StreamOptions::new(priority).with_compressible(true))
            .err()
            .expect("compressible terminal stream must be rejected");
        assert_eq!(err, MuxError::InvalidOpen);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn local_unix_socket_runs_plaintext_mux_without_noise() {
    let temp_dir =
        std::env::temp_dir().join(format!("sigo-channel-unix-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&temp_dir);
    let sock_path = temp_dir.join("local.sock");
    let _ = std::fs::remove_file(&sock_path);

    let listener = tokio::net::UnixListener::bind(&sock_path).expect("bind unix socket");
    let accept_task = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.expect("accept unix");
        let session =
            MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())
                .expect("open local unix responder");
        let incoming = session.accept_stream().await.expect("accept mux stream");
        assert_eq!(incoming.id(), 1);
        assert_eq!(incoming.options().metadata, b"unix-rpc");
        let req = incoming.recv().await.unwrap().unwrap();
        assert_eq!(req, b"ping-over-unix");
        incoming.send(b"pong-over-unix".to_vec()).await.unwrap();
        incoming.close();
        incoming.finished().await;
    });

    let client_unix = tokio::net::UnixStream::connect(&sock_path)
        .await
        .expect("connect unix");
    let client_session = MuxSession::open_local_unix(
        client_unix,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .expect("open local unix initiator");

    // Plaintext local session is immediately authenticated without Noise handshake or AUTH_ACK.
    client_session.authenticated().await.unwrap();

    let s = client_session
        .open_stream(
            &StreamOptions::new(StreamPriority::Control).with_metadata(b"unix-rpc".to_vec()),
        )
        .unwrap();
    s.send(b"ping-over-unix".to_vec()).await.unwrap();
    s.close();
    let reply = s.recv().await.unwrap().unwrap();
    assert_eq!(reply, b"pong-over-unix");
    assert!(s.recv().await.unwrap().is_none());
    s.finished().await;
    accept_task.await.unwrap();

    let _ = std::fs::remove_file(&sock_path);
    let _ = std::fs::remove_dir(&temp_dir);
}

#[tokio::test]
async fn heartbeat_15s_interval_and_30s_dead_timeout() {
    tokio::time::pause();

    let (client, host) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let probe_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let probe_counter = Arc::clone(&probe_count);

    let init_opts = SessionOptions {
        keepalive: Some(KeepaliveConfig::active(Arc::new(move |sess| {
            let counter = Arc::clone(&probe_counter);
            Box::pin(async move {
                counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let s = sess.open_stream(
                    &StreamOptions::new(StreamPriority::Control)
                        .with_metadata(br#"{"path":"/api/channel/ping"}"#.to_vec()),
                )?;
                s.send(b"{}".to_vec()).await?;
                s.close();
                let _ = s.recv().await?;
                Ok(())
            })
        }))),
        ..Default::default()
    };

    let init = MuxSession::open_local(client, SessionRole::Initiator, init_opts);
    let resp = MuxSession::open_local(host, SessionRole::Responder, SessionOptions::default());

    // First 15s: responder replies to ping, keeping the session alive past 30s.
    let resp_handle = resp.clone();
    let reply_once = tokio::spawn(async move {
        if let Some(s) = resp_handle.accept_stream().await {
            let _ = s.recv().await;
            let _ = s.send(br#"{"status":204}"#.to_vec()).await;
            s.close();
        }
    });

    tokio::time::advance(HEARTBEAT_INTERVAL + Duration::from_millis(50)).await;
    settle().await;
    reply_once.await.unwrap();
    assert_eq!(probe_count.load(std::sync::atomic::Ordering::SeqCst), 1);

    // Now responder goes silent: after 30s of no inbound frames, session MUST close with HeartbeatTimeout.
    tokio::time::advance(HEARTBEAT_DEAD_TIMEOUT + HEARTBEAT_INTERVAL).await;
    settle().await;
    let err = init.closed().await;
    assert_eq!(err, MuxError::HeartbeatTimeout);
}

#[tokio::test]
async fn noise_session_rekeys_after_one_hour_and_continues_working() {
    tokio::time::pause();

    let provider = AwsLcCryptoProvider;
    let mut rs_scalar = [0u8; 32];
    rs_scalar[31] = 7;
    let rs_pub = provider.public_point_from_scalar(&rs_scalar).unwrap();
    let device = AwsLcDeviceSigner::generate().unwrap();

    let (client, host) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let init_cfg = InitiatorConfig::new(
        EnvironmentKey {
            environment_id: "rekey-time-env".parse().unwrap(),
            public_key: rs_pub,
        },
        device,
    );
    let mut resp_cfg = ResponderConfig::new(
        ResponderKeySelector::Static(StaticEnvironmentKey {
            environment_id: "rekey-time-env".parse().unwrap(),
            public_key: rs_pub,
            private_scalar: rs_scalar.into(),
        }),
        Box::new(|_| DeviceAdmission::Trusted),
    );
    resp_cfg.rekey = RekeyConfig::default();

    let (init_res, resp_res) = tokio::join!(
        MuxSession::open_initiator(client, init_cfg, SessionOptions::default()),
        MuxSession::accept_responder(host, resp_cfg, SessionOptions::default()),
    );
    let init = init_res.unwrap();
    let resp = resp_res.unwrap();
    resp.authenticated().await.unwrap();

    let s = init
        .open_stream(&StreamOptions::new(StreamPriority::Control))
        .unwrap();
    s.send(b"before-1h".to_vec()).await.unwrap();
    let r = resp.accept_stream().await.unwrap();
    assert_eq!(r.recv().await.unwrap().unwrap(), b"before-1h");

    // Advance virtual clock past 1 hour so the next send triggers time-based Noise Rekey().
    tokio::time::advance(Duration::from_secs(3601)).await;

    s.send(b"after-1h-rekey".to_vec()).await.unwrap();
    assert_eq!(r.recv().await.unwrap().unwrap(), b"after-1h-rekey");
}

#[tokio::test]
async fn unaccepted_reset_streams_cannot_grow_the_accept_queue() {
    let (client, host) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let init = MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default());
    let resp = MuxSession::open_local(host, SessionRole::Responder, SessionOptions::default());
    let options = StreamOptions::new(StreamPriority::Control);
    let first = init.open_stream(&options).unwrap();
    first.send(vec![1]).await.unwrap();
    for _ in 1..MAX_STREAMS {
        let stream = init.open_stream(&options).unwrap();
        stream.send(vec![1]).await.unwrap();
        stream.reset();
    }
    let rejected = init.open_stream(&options).unwrap();
    let _ = rejected.send(vec![1]).await;
    tokio::time::timeout(Duration::from_secs(2), rejected.cancelled())
        .await
        .unwrap();
    assert!(!first.is_cancelled());
    let accepted = resp.accept_stream().await.unwrap();
    assert_eq!(accepted.id(), first.id());
    assert_eq!(accepted.recv().await.unwrap(), Some(vec![1]));
    let next = init.open_stream(&options).unwrap();
    next.send(vec![2]).await.unwrap();
    for _ in 1..MAX_STREAMS {
        assert!(resp.accept_stream().await.unwrap().is_cancelled());
    }
    assert_eq!(resp.accept_stream().await.unwrap().id(), next.id());
    init.close("test complete");
}

#[tokio::test]
async fn dropped_recv_clears_reader_and_drains_cleanly_without_leaking_buffers() {
    let (client, host) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let init = MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default());
    let resp = MuxSession::open_local(host, SessionRole::Responder, SessionOptions::default());

    let client_stream = init
        .open_stream(&StreamOptions::new(StreamPriority::Control))
        .unwrap();
    let server_stream = resp.accept_stream().await.unwrap();

    // Start a pending recv() and cancel it before any data arrives.
    let cancelled = tokio::time::timeout(Duration::from_millis(10), server_stream.recv()).await;
    assert!(cancelled.is_err());

    // Subsequent recv() must succeed (not InvalidData) and deliver the peer's message cleanly.
    client_stream.send(b"after-cancel".to_vec()).await.unwrap();
    client_stream.close();
    assert_eq!(
        server_stream.recv().await.unwrap().as_deref(),
        Some(b"after-cancel".as_slice())
    );
    assert_eq!(server_stream.recv().await.unwrap(), None);
    server_stream.close();
    assert_eq!(client_stream.recv().await.unwrap(), None);

    // Wait briefly for both sessions to retire the stream and release all buffered bytes.
    for _ in 0..50 {
        if init.active_stream_count() == 0 && resp.active_stream_count() == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(init.active_stream_count(), 0);
    assert_eq!(resp.active_stream_count(), 0);
    assert_eq!(init.buffered_bytes(), 0);
    assert_eq!(resp.buffered_bytes(), 0);
}

/// A Host daemon that restarts answers the call and closes the socket at once.
#[tokio::test]
async fn reply_finished_before_the_channel_ends_stays_readable() {
    let (client, host) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let init = MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default());
    let resp = MuxSession::open_local(host, SessionRole::Responder, SessionOptions::default());

    let call = init
        .open_stream(&StreamOptions::new(StreamPriority::Control))
        .unwrap();
    let unfinished = init
        .open_stream(&StreamOptions::new(StreamPriority::Control))
        .unwrap();
    let served = resp.accept_stream().await.unwrap();
    let served_unfinished = resp.accept_stream().await.unwrap();
    served.send(b"reply".to_vec()).await.unwrap();
    served.close_and_flush().await;
    served_unfinished.send(b"part".to_vec()).await.unwrap();
    resp.close("Host daemon restarts.");
    init.closed().await;

    assert_eq!(
        call.recv().await.unwrap().as_deref(),
        Some(b"reply".as_slice())
    );
    assert_eq!(call.recv().await.unwrap(), None);
    assert!(unfinished.recv().await.is_err());
    assert!(call.send(b"late".to_vec()).await.is_err());
}
