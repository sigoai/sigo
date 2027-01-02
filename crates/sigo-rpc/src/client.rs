//! Client half of the RPC engine: calls and incoming server push streams.

use std::sync::Arc;
use std::time::Duration;

use prost::Message;
use sigo_channel::limits::MAX_STREAMS;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_types::BoxFuture;
use tokio::sync::mpsc;
use tokio_util::task::TaskTracker;

use crate::error::RpcError;
use crate::framing::{
    ResponseFrame, decode_open_header, decode_response_frame, encode_open_header,
};
use crate::stream::{BidiStream, ClientRequestSink, ServerResponseStream};
use crate::trace::{TraceId, outgoing_trace_id};
use crate::wire::{OpenHeader, StatusCode, Trailer};

/// Options for an outgoing RPC call.
#[derive(Debug, Clone)]
pub struct RpcCallOptions {
    /// Relative deadline, enforced by both peers. `0` means none.
    pub deadline_ms: u64,
    /// When empty, the call inherits the trace ID of the RPC handler making it, or gets a new one.
    pub trace_id: TraceId,
    pub priority: StreamPriority,
    pub compressible: bool,
}

impl Default for RpcCallOptions {
    fn default() -> Self {
        Self {
            deadline_ms: 0,
            trace_id: TraceId::default(),
            priority: StreamPriority::Control,
            compressible: false,
        }
    }
}

pub(crate) fn decode_response<M: Message + Default>(bytes: &[u8]) -> Result<M, RpcError> {
    crate::framing::decode_message(bytes).map_err(RpcError::Decode)
}

/// Client-side handle for an active RPC call or server-initiated push stream. Dropping it before the
/// trailer arrives cancels the call with mux `RESET`.
pub struct RpcCallStream {
    stream: Arc<MuxStream>,
    header: OpenHeader,
    saw_trailer: bool,
    deadline: Option<tokio::time::Instant>,
}

impl RpcCallStream {
    pub fn stream_id(&self) -> u32 {
        self.stream.id()
    }

    pub fn header(&self) -> &OpenHeader {
        &self.header
    }

    /// Sends a request payload (for client-streaming and bidirectional calls).
    pub async fn send_request_bytes(&self, payload: Vec<u8>) -> Result<(), RpcError> {
        self.stream.send(payload).await.map_err(RpcError::Mux)
    }

    /// Sends a protobuf request message.
    pub async fn send_request<M: Message>(&self, message: &M) -> Result<(), RpcError> {
        self.send_request_bytes(crate::generated::encode_message(message))
            .await
    }

    /// Half-closes the client request direction (`CLOSE`).
    pub fn close_requests(&self) {
        self.stream.close();
    }

    /// Cancels the call by sending mux `RESET`, aborting the server handler.
    pub fn cancel(&self) {
        self.stream.reset();
    }

    /// Receives the next response message payload, or `Ok(None)` after an `OK` `Trailer` and `CLOSE`.
    /// Returns `Err(RpcError::Status { .. })` for non-OK trailers.
    pub async fn recv_response_bytes(&mut self) -> Result<Option<Vec<u8>>, RpcError> {
        loop {
            let next = if let Some(deadline) = self.deadline {
                if let Ok(res) = tokio::time::timeout_at(deadline, self.stream.recv()).await {
                    res
                } else {
                    self.stream.reset();
                    return Err(RpcError::DeadlineExceeded);
                }
            } else {
                self.stream.recv().await
            };

            match next {
                Ok(Some(_)) if self.saw_trailer => {
                    self.stream.reset();
                    return Err(Trailer::error(
                        StatusCode::Internal,
                        "",
                        "Received a frame after the RPC trailer.",
                    )
                    .into_rpc_error());
                }
                Ok(Some(raw)) => match decode_response_frame(&raw)? {
                    ResponseFrame::Message(payload) => return Ok(Some(payload)),
                    ResponseFrame::Trailer(trailer) => {
                        self.saw_trailer = true;
                        if trailer.status_code() != StatusCode::Ok {
                            return Err(trailer.into_rpc_error());
                        }
                    }
                },
                Ok(None) => {
                    if !self.saw_trailer {
                        return Err(Trailer::error(
                            StatusCode::Internal,
                            "",
                            "RPC stream closed without a trailer.",
                        )
                        .into_rpc_error());
                    }
                    return Ok(None);
                }
                Err(err) => return Err(RpcError::Mux(err)),
            }
        }
    }

    /// Receives the only response of the call, after the request side was closed.
    pub(crate) async fn recv_single_response_bytes(&mut self) -> Result<Vec<u8>, RpcError> {
        let Some(reply) = self.recv_response_bytes().await? else {
            return Err(Trailer::error(
                StatusCode::Internal,
                "",
                format!(
                    "RPC {} completed without a response message.",
                    self.header.method
                ),
            )
            .into_rpc_error());
        };
        if self.recv_response_bytes().await?.is_some() {
            self.cancel();
            return Err(Trailer::error(
                StatusCode::Internal,
                "",
                format!(
                    "Expected a single response message for {}.",
                    self.header.method
                ),
            )
            .into_rpc_error());
        }
        Ok(reply)
    }

    pub(crate) fn mux_stream(&self) -> Arc<MuxStream> {
        Arc::clone(&self.stream)
    }

    /// Receives the next decoded protobuf response message.
    pub async fn recv_response<M: Message + Default>(&mut self) -> Result<Option<M>, RpcError> {
        match self.recv_response_bytes().await? {
            Some(bytes) => decode_response(&bytes).map(Some),
            None => Ok(None),
        }
    }
}

impl Drop for RpcCallStream {
    fn drop(&mut self) {
        if self.saw_trailer {
            self.stream.close();
        } else {
            self.stream.reset();
        }
    }
}

/// Generic ADR-0072 RPC client running over a `MuxSession`. Clones share the session.
#[derive(Clone)]
pub struct RpcClient {
    session: MuxSession,
    server_streams_rx: Option<Arc<tokio::sync::Mutex<mpsc::Receiver<RpcCallStream>>>>,
    _tasks: TaskTracker,
}

impl RpcClient {
    /// Creates an `RpcClient` attached to `session`. Automatically routes incoming server-initiated
    /// even-ID streams (`2, 4, ...`) to `accept_server_stream()`.
    pub fn new(session: MuxSession) -> Self {
        let (tx, rx) = mpsc::channel(MAX_STREAMS);
        let accept_session = session.clone();
        let tasks = TaskTracker::new();
        tasks.spawn(async move {
            while let Some(stream) = accept_session.accept_stream().await {
                if stream.id() % 2 != 0 {
                    stream.reset();
                    continue;
                }
                let Ok(header) = decode_open_header(&stream.options().metadata) else {
                    stream.reset();
                    continue;
                };
                let call = RpcCallStream {
                    stream: Arc::new(stream),
                    header,
                    saw_trailer: false,
                    deadline: None,
                };
                // A peer can reset streams faster than the consumer accepts them. Keep
                // dispatching on overflow. Dropping the rejected call sends RESET.
                match tx.try_send(call) {
                    Ok(()) | Err(mpsc::error::TrySendError::Full(_)) => {}
                    Err(mpsc::error::TrySendError::Closed(_)) => break,
                }
            }
        });
        Self {
            session,
            server_streams_rx: Some(Arc::new(tokio::sync::Mutex::new(rx))),
            _tasks: tasks,
        }
    }

    /// Make calls on a bidirectional session whose incoming streams belong to an RPC router.
    /// The router is the sole acceptor, including for calls initiated by the other peer.
    pub fn for_routed_session(session: MuxSession) -> Self {
        Self {
            session,
            server_streams_rx: None,
            _tasks: TaskTracker::new(),
        }
    }

    /// Opens a raw streaming RPC call (used for unary, server-streaming, client-streaming, and bidi).
    pub fn open_call(
        &self,
        method: impl Into<String>,
        options: RpcCallOptions,
    ) -> Result<RpcCallStream, RpcError> {
        let header = OpenHeader {
            method: method.into(),
            deadline_ms: options.deadline_ms,
            trace_id: outgoing_trace_id(options.trace_id).to_string(),
        };
        let metadata = encode_open_header(&header);
        let stream = self.session.open_stream(
            &StreamOptions::new(options.priority)
                .with_compressible(options.compressible)
                .with_metadata(metadata),
        )?;
        // A deadline past the end of the clock is the same as no deadline.
        let deadline = (options.deadline_ms > 0)
            .then(|| Duration::from_millis(options.deadline_ms))
            .and_then(|after| tokio::time::Instant::now().checked_add(after));
        Ok(RpcCallStream {
            stream: Arc::new(stream),
            header,
            saw_trailer: false,
            deadline,
        })
    }

    /// Performs a unary RPC call with raw protobuf payloads.
    ///
    /// The future is boxed, so the executable holds it once instead of once per crate that awaits it.
    pub fn unary_bytes(
        &self,
        method: impl Into<String>,
        request: Vec<u8>,
        options: RpcCallOptions,
    ) -> BoxFuture<'_, Result<Vec<u8>, RpcError>> {
        self.unary_call(method.into(), request, options)
    }

    fn unary_call(
        &self,
        method: String,
        request: Vec<u8>,
        options: RpcCallOptions,
    ) -> BoxFuture<'_, Result<Vec<u8>, RpcError>> {
        Box::pin(async move {
            let mut call = self.open_call(method, options)?;
            call.send_request_bytes(request).await?;
            call.close_requests();
            call.recv_single_response_bytes().await
        })
    }

    /// Performs a typed protobuf unary RPC call.
    pub async fn unary<I: Message, O: Message + Default>(
        &self,
        method: impl Into<String>,
        request: &I,
        options: RpcCallOptions,
    ) -> Result<O, RpcError> {
        let raw = self
            .unary_bytes(method, crate::generated::encode_message(request), options)
            .await?;
        decode_response(&raw)
    }

    /// Opens a server-streaming RPC call by sending a single request and half-closing the client side.
    pub async fn server_stream_bytes(
        &self,
        method: impl Into<String>,
        request: Vec<u8>,
        options: RpcCallOptions,
    ) -> Result<RpcCallStream, RpcError> {
        let call = self.open_call(method, options)?;
        call.send_request_bytes(request).await?;
        call.close_requests();
        Ok(call)
    }

    /// Performs a typed server-streaming RPC call.
    pub async fn server_stream<I: Message, O: Message + Default>(
        &self,
        method: impl Into<String>,
        request: &I,
        options: RpcCallOptions,
    ) -> Result<ServerResponseStream<O>, RpcError> {
        self.server_stream_bytes(method, crate::generated::encode_message(request), options)
            .await
            .map(ServerResponseStream::new)
    }

    /// Opens a typed client-streaming RPC call.
    pub fn client_stream<I: Message, O: Message + Default>(
        &self,
        method: impl Into<String>,
        options: RpcCallOptions,
    ) -> Result<ClientRequestSink<I, O>, RpcError> {
        self.open_call(method, options).map(ClientRequestSink::new)
    }

    /// Opens a typed bidirectional RPC call.
    pub fn bidi_stream<I: Message, O: Message + Default>(
        &self,
        method: impl Into<String>,
        options: RpcCallOptions,
    ) -> Result<BidiStream<I, O>, RpcError> {
        self.open_call(method, options).map(BidiStream::new)
    }

    /// Accepts the next server-initiated push stream (even stream ID). Returns None on routed sessions.
    pub async fn accept_server_stream(&self) -> Option<RpcCallStream> {
        self.server_streams_rx.as_ref()?.lock().await.recv().await
    }
}
