//! Property tests for RPC framing and the call lifecycle (ADR-0085 section 2, P1 item 5).

mod support;

use std::sync::Arc;
use std::time::Duration;

use proptest::collection::{hash_map, vec};
use proptest::prelude::*;
use sigo_rpc::{
    OpenHeader, ResponseFrame, RpcCallOptions, RpcClient, RpcError, RpcServer, StatusCode, Trailer,
    decode_open_header, decode_response_frame, encode_message_frame, encode_open_header,
    encode_trailer_frame,
};
use sigo_types::test_support::PropTier;
use support::{METHOD, open_raw_call, read_frames, session_pair};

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
}
