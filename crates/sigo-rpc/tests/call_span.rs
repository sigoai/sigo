//! The tracing span around each served call.
//!
//! This is the only test in its target: `tracing` caches whether a callsite is enabled for the whole
//! process, so a parallel test without a subscriber could disable the span.

mod support;

use std::io::{self, Write};
use std::sync::{Arc, Mutex};

use sigo_rpc::run_to_completion;
use support::{SERVICE, TestService, open_raw_call, read_frames, session_pair, test_router};
use tracing::instrument::WithSubscriber;

#[derive(Clone, Default)]
struct LogBuffer(Arc<Mutex<Vec<u8>>>);

impl Write for LogBuffer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn handlers_log_inside_a_span_that_identifies_the_call() {
    use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
    use sigo_rpc::{
        AuthPolicy, OpenHeader, ResponseFrame, RpcAuthorizer, RpcCapability, RpcContext, RpcRouter,
        StatusCode, Trailer, decode_response_frame, encode_open_header,
    };

    #[derive(Clone, Copy)]
    enum Caller {
        Owner,
        Guest,
    }
    struct Cap;
    impl RpcCapability for Cap {
        fn revalidate(&self) -> Result<(), Trailer> {
            Ok(())
        }
    }
    struct Auth;
    impl RpcAuthorizer for Auth {
        type Caller = Caller;
        type PublicCtx = Cap;
        type LocalOwnerCtx = Cap;
        type RelayDeviceCtx = Cap;
        type TrustedRelayCtx = Cap;
        type WorkbenchCtx = Cap;
        type RuntimeInternalCtx = Cap;

        fn caller_kind(&self, caller: &Caller) -> &'static str {
            match caller {
                Caller::Owner => "local",
                Caller::Guest => "relay",
            }
        }
        fn authorize_public(&self, _: &Caller, _: RpcContext) -> Result<Cap, Trailer> {
            Ok(Cap)
        }
        fn authorize_local_owner(&self, caller: &Caller, _: RpcContext) -> Result<Cap, Trailer> {
            match caller {
                Caller::Owner => Ok(Cap),
                Caller::Guest => Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    "owner_only",
                    "Local owner required.",
                )),
            }
        }
        fn authorize_relay_device(&self, _: &Caller, _: RpcContext) -> Result<Cap, Trailer> {
            Ok(Cap)
        }
        fn authorize_trusted_relay(&self, _: &Caller, _: RpcContext) -> Result<Cap, Trailer> {
            Ok(Cap)
        }
        fn authorize_workbench(&self, _: &Caller, _: RpcContext) -> Result<Cap, Trailer> {
            Ok(Cap)
        }
        fn authorize_runtime_internal(&self, _: &Caller, _: RpcContext) -> Result<Cap, Trailer> {
            Err(Trailer::error(
                StatusCode::PermissionDenied,
                "permission_denied",
                "Internal only.",
            ))
        }
        fn authorize_remote_write(&self, _: &Caller) -> Result<(), Trailer> {
            Ok(())
        }
    }

    let log = LogBuffer::default();
    let writer = log.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();

    let (client, server_session) = session_pair();
    let router = test_router(TestService::new(SERVICE).handle_unary_bytes(
        "Call",
        |_request, _ctx| async move {
            tracing::info!("direct");
            run_to_completion(async {
                tracing::info!("detached");
                Ok(())
            })
            .await?;
            Ok(Vec::new())
        },
    ));
    let long_trace_id = format!("line\nbreak{}", "x".repeat(500));
    let serving = async {
        let stream = server_session.accept_stream().await.unwrap();
        router.dispatch_stream(stream, &"local").await;
    }
    .with_subscriber(subscriber);
    let calling = async {
        let stream = open_raw_call(&client, 0, &long_trace_id).await;
        assert_eq!(read_frames(&stream).await.len(), 2);
    };
    tokio::join!(serving, calling);

    let text = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
    let direct = text.lines().find(|line| line.ends_with("direct")).unwrap();
    for field in [
        "rpc{",
        "method=\"/sigo.test.v1.Test/Call\"",
        "stream_id=1",
        "trace_id=\"line\\nbreakxxx",
        "caller_kind=\"local\"",
    ] {
        assert!(direct.contains(field), "missing {field} in {direct}");
    }
    assert!(!direct.contains(&"x".repeat(60)), "unbounded: {direct}");

    // Raw binary streams share the exact same `rpc{...}` span and auth rejection pipeline.
    let raw_log = LogBuffer::default();
    let raw_writer = raw_log.clone();
    let raw_subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(move || raw_writer.clone())
        .finish();

    let mut router = RpcRouter::new(Auth);
    router.register_raw_stream(
        "/sigo.test.v1.Raw/Stream",
        AuthPolicy::LocalOwner,
        |stream, _caller, _ctx| async move {
            tracing::info!("raw-handler");
            let _ = stream.send(b"raw-ok".to_vec()).await;
            stream.close();
        },
    );

    let (raw_client, raw_server) = session_pair();
    let serving_raw = async {
        let stream = raw_server.accept_stream().await.unwrap();
        router.dispatch_stream(stream, &Caller::Owner).await;
    }
    .with_subscriber(raw_subscriber);
    let calling_raw = async {
        let meta = encode_open_header(&OpenHeader {
            method: "/sigo.test.v1.Raw/Stream".into(),
            deadline_ms: 0,
            trace_id: "raw-trace-1".into(),
        });
        let stream = raw_client
            .open_stream(
                &StreamOptions::new(StreamPriority::InteractiveTerminal).with_metadata(meta),
            )
            .unwrap();
        assert_eq!(
            stream.recv().await.unwrap().as_deref(),
            Some(b"raw-ok".as_slice())
        );
        assert_eq!(stream.recv().await.unwrap(), None);
        stream.close();
    };
    tokio::join!(serving_raw, calling_raw);

    let raw_text = String::from_utf8(raw_log.0.lock().unwrap().clone()).unwrap();
    let raw_line = raw_text
        .lines()
        .find(|line| line.ends_with("raw-handler"))
        .unwrap();
    for field in [
        "rpc{",
        "method=\"/sigo.test.v1.Raw/Stream\"",
        "stream_id=1",
        "trace_id=\"raw-trace-1\"",
        "caller_kind=\"local\"",
    ] {
        assert!(raw_line.contains(field), "missing {field} in {raw_line}");
    }

    let (guest_client, guest_server) = session_pair();
    let serving_guest = async {
        let stream = guest_server.accept_stream().await.unwrap();
        router.dispatch_stream(stream, &Caller::Guest).await;
    };
    let calling_guest = async {
        let meta = encode_open_header(&OpenHeader {
            method: "/sigo.test.v1.Raw/Stream".into(),
            deadline_ms: 0,
            trace_id: "raw-trace-2".into(),
        });
        let stream = guest_client
            .open_stream(
                &StreamOptions::new(StreamPriority::InteractiveTerminal).with_metadata(meta),
            )
            .unwrap();
        let raw = stream.recv().await.unwrap().unwrap();
        match decode_response_frame(&raw).unwrap() {
            ResponseFrame::Trailer(trailer) => {
                assert_eq!(trailer.status_code(), StatusCode::PermissionDenied);
                assert_eq!(trailer.domain_code, "owner_only");
            }
            other @ ResponseFrame::Message(_) => {
                panic!("expected rejection trailer, got {other:?}")
            }
        }
        assert_eq!(stream.recv().await.unwrap(), None);
        stream.close();
    };
    tokio::join!(serving_guest, calling_guest);
}
