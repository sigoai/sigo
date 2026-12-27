//! Runtime forwarding preserves the caller's stream lifecycle and structured refusal.

use sigo_channel::session::MuxStream;
use sigo_protocol::runtime::v1::WakeSource;
use sigo_rpc::{FRAME_TRAILER, StatusCode, Trailer, encode_trailer_frame};
use sigo_types::error::{DomainError, codes};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

/// Trigger source for waking the on-demand Runtime process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeWakeSource {
    Request,
    Schedule,
    Webhook,
}

impl RuntimeWakeSource {
    pub fn into_proto(self) -> WakeSource {
        match self {
            Self::Request => WakeSource::Request,
            Self::Schedule => WakeSource::Schedule,
            Self::Webhook => WakeSource::Webhook,
        }
    }
}

/// Classified Runtime child exit categories (ADR-0068).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeExitClass {
    /// Expected idle exit or planned daemon shutdown (exit code 0).
    CleanIdle,
    /// Invalid configuration or CLI usage (exit code 2): degrade without tight retry loops.
    FatalConfig,
    /// Unexpected crash, signal (`SIGKILL`), or non-zero failure: degrade and apply backoff.
    Crash,
}

/// Classifies a Runtime process exit under ADR-0068 rules.
pub fn classify_runtime_exit(expected_exit: bool, exit_code: Option<i32>) -> RuntimeExitClass {
    if expected_exit && exit_code == Some(0) {
        RuntimeExitClass::CleanIdle
    } else if exit_code == Some(2) {
        RuntimeExitClass::FatalConfig
    } else {
        RuntimeExitClass::Crash
    }
}

/// Snapshot of durable Runtime demand read from `<state_dir>/runtime-state.pb`.
/// Why the Runtime process does not answer.
#[derive(Debug, Clone, thiserror::Error)]
pub enum RuntimeUnavailable {
    /// It could not be started or reached. Another try can help.
    #[error("{message}")]
    Unavailable {
        message: String,
        retry_after_ms: Option<u64>,
    },
    /// Starting it would be unsafe.
    #[error(transparent)]
    Refused(DomainError),
}

impl RuntimeUnavailable {
    pub fn into_trailer(self) -> Trailer {
        let (message, retry_after_ms) = match self {
            Self::Refused(refusal) => return refusal.into(),
            Self::Unavailable {
                message,
                retry_after_ms,
            } => (message, retry_after_ms),
        };
        let mut trailer =
            Trailer::error(StatusCode::Unavailable, codes::RUNTIME_UNAVAILABLE, message);
        if let Some(retry_ms) = retry_after_ms {
            let mut details = HashMap::new();
            details.insert("retry_after_ms".to_owned(), retry_ms.to_string());
            trailer = trailer.with_details(details);
        }
        trailer
    }
}

pub async fn forward_streams(
    incoming: MuxStream,
    upstream: MuxStream,
    call_token: CancellationToken,
) {
    let incoming = Arc::new(incoming);
    let upstream = Arc::new(upstream);
    let mut forwarders = JoinSet::new();

    let c2r_in = Arc::clone(&incoming);
    let c2r_up = Arc::clone(&upstream);
    let c2r_cancel = call_token.clone();
    forwarders.spawn(async move {
        loop {
            tokio::select! {
                biased;
                () = c2r_cancel.cancelled() => {
                    c2r_up.reset();
                    break;
                }
                received = c2r_in.recv() => match received {
                    Ok(Some(frame)) => {
                        if c2r_up.send(frame).await.is_err() {
                            break;
                        }
                    }
                    Ok(None) => {
                        c2r_up.close();
                        break;
                    }
                    Err(_) => {
                        c2r_up.reset();
                        break;
                    }
                }
            }
        }
        false
    });

    let r2c_in = Arc::clone(&incoming);
    let r2c_up = Arc::clone(&upstream);
    let r2c_cancel = call_token.clone();
    forwarders.spawn(async move {
        let mut saw_trailer = false;
        loop {
            let received = tokio::select! {
                biased;
                () = r2c_cancel.cancelled() => {
                    r2c_up.reset();
                    r2c_in.reset();
                    return true;
                }
                () = r2c_in.cancelled() => {
                    r2c_up.reset();
                    return true;
                }
                received = r2c_up.recv() => received,
            };
            match received {
                Ok(Some(frame)) => {
                    if frame.first() == Some(&FRAME_TRAILER) {
                        saw_trailer = true;
                    }
                    if r2c_in.send(frame).await.is_err() {
                        r2c_up.reset();
                        return true;
                    }
                }
                Ok(None) => {
                    if saw_trailer {
                        r2c_in.close();
                    } else {
                        send_trailer_and_close(
                            &r2c_in,
                            &Trailer::error(
                                StatusCode::Unavailable,
                                codes::RUNTIME_UNAVAILABLE,
                                "Runtime process exited before completing the request.",
                            ),
                        )
                        .await;
                    }
                    return true;
                }
                Err(_) => {
                    if saw_trailer {
                        r2c_in.close();
                    } else {
                        send_trailer_and_close(
                            &r2c_in,
                            &Trailer::error(
                                StatusCode::Unavailable,
                                codes::RUNTIME_UNAVAILABLE,
                                "Runtime process disconnected mid-request.",
                            ),
                        )
                        .await;
                    }
                    return true;
                }
            }
        }
    });

    while let Some(res) = forwarders.join_next().await {
        if matches!(res, Ok(true)) {
            call_token.cancel();
            forwarders.abort_all();
            while forwarders.join_next().await.is_some() {}
            break;
        }
    }
}

pub async fn send_trailer_and_close(stream: &MuxStream, trailer: &Trailer) {
    if stream.is_cancelled() {
        return;
    }
    let _ = stream.send(encode_trailer_frame(trailer)).await;
    stream.close_and_flush().await;
}
