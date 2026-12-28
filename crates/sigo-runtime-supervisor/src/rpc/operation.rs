//! Typed requests and replies for the on-demand Runtime supervisor.

use super::{
    PreviewError, PreviewResult, RuntimeClient, RuntimeUnavailable, RuntimeWakeSource, WakeResult,
    WebhookResult, forward_streams, send_trailer_and_close,
};
use sigo_channel::mux_frames::StreamOptions;
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_rpc::{OpenHeader, RpcError, encode_open_header};
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::{AttemptId, BotId};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

pub enum Command {
    Call(Call),
    FlushSnapshots { reply: oneshot::Sender<()> },
    ReconcileStartup,
    Shutdown { reply: oneshot::Sender<()> },
}

pub enum Call {
    StartWorkspaceTask {
        request: Box<sigo_protocol::runtime::v1::StartWorkspaceTaskRequest>,
        reply: oneshot::Sender<
            Result<sigo_protocol::runtime::v1::StartWorkspaceTaskResponse, sigo_rpc::Trailer>,
        >,
    },
    Wake {
        source: RuntimeWakeSource,
        detail: Option<String>,
        reply: oneshot::Sender<Result<WakeResult, RuntimeUnavailable>>,
    },
    DeliverWebhook {
        delivery_json: String,
        reply: oneshot::Sender<Result<WebhookResult, RuntimeUnavailable>>,
    },
    SyncRelayWebhooks {
        reply: oneshot::Sender<Result<Option<i64>, RuntimeUnavailable>>,
    },
    PrepareLivePreview {
        bot_id: BotId,
        attempt_id: AttemptId,
        wake: bool,
        reply: oneshot::Sender<Result<PreviewResult, PreviewError>>,
    },
    Forward {
        incoming: MuxStream,
        header: OpenHeader,
        /// The request, when it was already read from `incoming`.
        first_request: Option<Vec<u8>>,
        call_token: CancellationToken,
        reply: oneshot::Sender<()>,
    },
}

/// Only successful wakes and webhook operations update the scheduler and notify the Host.
pub type OperationCompletion = Option<Option<i64>>;

fn complete<T>(
    reply: oneshot::Sender<Result<T, RuntimeUnavailable>>,
    result: Result<T, RpcError>,
    operation: &str,
    next_wake: impl FnOnce(&T) -> Option<i64>,
) -> OperationCompletion {
    let result = result.map_err(|error| RuntimeUnavailable::Unavailable {
        message: format!("Runtime {operation} failed: {error}"),
        retry_after_ms: None,
    });
    let wake = result.as_ref().ok().map(next_wake);
    let _ = reply.send(result);
    wake
}

impl Call {
    pub fn wake_source(&self) -> RuntimeWakeSource {
        match self {
            Self::Wake { source, .. } => *source,
            Self::DeliverWebhook { .. } | Self::SyncRelayWebhooks { .. } => {
                RuntimeWakeSource::Webhook
            }
            Self::StartWorkspaceTask { .. }
            | Self::PrepareLivePreview { .. }
            | Self::Forward { .. } => RuntimeWakeSource::Request,
        }
    }

    pub async fn refuse(self, error: RuntimeUnavailable) {
        match self {
            Self::StartWorkspaceTask { reply, .. } => {
                let _ = reply.send(Err(error.into_trailer()));
            }
            Self::Wake { reply, .. } => {
                let _ = reply.send(Err(error));
            }
            Self::DeliverWebhook { reply, .. } => {
                let _ = reply.send(Err(error));
            }
            Self::SyncRelayWebhooks { reply } => {
                let _ = reply.send(Err(error));
            }
            Self::PrepareLivePreview { reply, .. } => {
                let _ = reply.send(Err(error.into()));
            }
            Self::Forward {
                incoming, reply, ..
            } => {
                send_trailer_and_close(&incoming, &error.into_trailer()).await;
                let _ = reply.send(());
            }
        }
    }

    pub async fn execute(self, client: RuntimeClient, session: MuxSession) -> OperationCompletion {
        match self {
            Self::StartWorkspaceTask { request, reply } => {
                let _ = reply.send(client.start_workspace_task(*request).await);
                None
            }
            Self::Wake {
                source,
                detail,
                reply,
            } => complete(
                reply,
                client.wake(source, detail, 5_000).await,
                "wake",
                |response| response.next_wake_at_ms,
            ),
            Self::DeliverWebhook {
                delivery_json,
                reply,
            } => complete(
                reply,
                client.webhook_deliver(delivery_json).await,
                "webhook delivery",
                |response| response.next_wake_at_ms,
            ),
            Self::SyncRelayWebhooks { reply } => complete(
                reply,
                client.relay_sync().await,
                "relay webhook sync",
                |response| *response,
            ),
            Self::PrepareLivePreview {
                bot_id,
                attempt_id,
                wake,
                reply,
            } => {
                let _ = reply.send(client.prepare_live_preview(bot_id, attempt_id, wake).await);
                None
            }
            Self::Forward {
                incoming,
                header,
                first_request,
                call_token,
                reply,
            } => {
                let options = incoming.options();
                let upstream = session.open_stream(
                    &StreamOptions::new(options.priority)
                        .with_compressible(options.compressible)
                        .with_metadata(encode_open_header(&header)),
                );
                match upstream {
                    Ok(stream) => {
                        // A stream that failed here ends in the forwarding.
                        if let Some(request) = first_request {
                            let _ = stream.send(request).await;
                        }
                        forward_streams(incoming, stream, call_token).await;
                    }
                    Err(error) => {
                        let failure = DomainError::new(
                            ErrorKind::Unavailable,
                            codes::RUNTIME_UNAVAILABLE,
                            format!(
                                "Could not open upstream Runtime stream for {}: {error}",
                                header.method
                            ),
                        );
                        send_trailer_and_close(&incoming, &failure.into()).await;
                    }
                }
                let _ = reply.send(());
                None
            }
        }
    }
}
