//! Host calls over the Runtime's private session.
use crate::rpc::first_bot::{Answer, Question};

use super::{Call, Command, RuntimeSupervisor};
use sigo_channel::session::MuxStream;
use sigo_rpc::{OpenHeader, StatusCode, in_rpc_span, new_trace_id};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

impl RuntimeSupervisor {
    pub async fn start_workspace_task(
        &self,
        request: sigo_protocol::runtime::v1::StartWorkspaceTaskRequest,
    ) -> Result<sigo_protocol::runtime::v1::StartWorkspaceTaskResponse, sigo_rpc::Trailer> {
        self.send_command(|reply| {
            Command::Call(Call::StartWorkspaceTask {
                request: Box::new(request),
                reply,
            })
        })
        .await
        .unwrap_or_else(|| Err(Self::stopped_error().into_trailer()))
    }

    /// Whether the Host daemon can speak for a computer without a Bot (ADR-0118). A Bot store that
    /// cannot be used is for the Runtime to report.
    fn has_no_bot_and_no_runtime(&self) -> bool {
        !*self.inner.running_rx.borrow()
            && !self.inner.supervision.is_degraded("bots_store")
            && crate::rpc::has_no_bot(self.state_dir())
    }

    /// Forwards a streaming RPC, bound to a per-call [`CancellationToken`].
    pub async fn forward_rpc_stream_with_token(
        &self,
        incoming: MuxStream,
        mut header: OpenHeader,
        caller_kind: &'static str,
        call_token: CancellationToken,
    ) {
        if header.trace_id.is_empty() {
            header.trace_id = new_trace_id().to_string();
        }
        let trace_id = sigo_rpc::TraceId::from(header.trace_id.as_str());
        let method = header.method.clone();
        let stream_id = incoming.id();
        let call = async {
            let (incoming, first_request) = match Question::of(&method) {
                Some(question) if self.has_no_bot_and_no_runtime() => {
                    let running = self.inner.running_rx.clone();
                    let first_bot = &self.inner.first_bot;
                    match first_bot
                        .answer(question, incoming, running, &call_token)
                        .await
                    {
                        Answer::Given => {
                            tracing::debug!(status = ?StatusCode::Ok, "RPC finished");
                            return;
                        }
                        Answer::LeftToRuntime { incoming, request } => (incoming, Some(request)),
                    }
                }
                _ => (incoming, None),
            };
            let (reply_tx, reply_rx) = oneshot::channel();
            self.ensure_actor_started();
            if self
                .inner
                .commands_tx
                .send(Command::Call(Call::Forward {
                    incoming,
                    header,
                    first_request,
                    call_token,
                    reply: reply_tx,
                }))
                .await
                .is_err()
            {
                tracing::debug!(status = ?StatusCode::Unavailable, "RPC finished");
                return;
            }
            let _ = reply_rx.await;
            tracing::debug!(status = ?StatusCode::Ok, "RPC finished");
        };
        in_rpc_span(&method, stream_id, &trace_id, caller_kind, call).await;
    }
}
