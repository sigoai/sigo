//! The tracing span around each served call.
//!
//! This is the only test in its target: `tracing` caches whether a callsite is enabled for the whole
//! process, so a parallel test without a subscriber could disable the span.

mod support;

use std::io::{self, Write};
use std::sync::{Arc, Mutex};

use sigo_rpc::{RpcServer, run_to_completion};
use support::{METHOD, open_raw_call, read_frames, session_pair};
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
    let log = LogBuffer::default();
    let writer = log.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();

    let (client, server_session) = session_pair();
    let server = RpcServer::new(server_session.clone()).with_caller_kind("local");
    server.handle_unary_bytes(METHOD, |_request, _ctx| async move {
        tracing::info!("direct");
        run_to_completion(async {
            tracing::info!("detached");
            Ok(())
        })
        .await?;
        Ok(Vec::new())
    });
    let long_trace_id = format!("line\nbreak{}", "x".repeat(500));
    let serving = async {
        let stream = server_session.accept_stream().await.unwrap();
        server.dispatch_stream(stream).await;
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
}
