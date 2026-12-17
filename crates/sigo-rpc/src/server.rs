//! Server half of the RPC engine: handler table, stream handles, and the dispatch core that owns
//! deadlines, cancellation, tracing, and the final trailer.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use sigo_channel::carrier::BoxFuture;
use sigo_channel::error::MuxError;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_types::sync::MutexExt;
use tokio_util::sync::CancellationToken;

use crate::error::RpcError;
use crate::framing::{
    decode_open_header, encode_message_frame, encode_open_header, encode_trailer_frame,
};
use crate::trace::{in_rpc_span, new_trace_id, outgoing_trace_id, run_to_completion};
use crate::wire::{OpenHeader, StatusCode, Trailer};

/// Caller kind recorded for a server that did not name one.
const UNSPECIFIED_CALLER: &str = "unspecified";

/// Context provided to an RPC server handler.
///
/// The token fires when the client sends mux `RESET`, the session closes, or the call ends for any
/// other reason, so it also stops tasks that the handler spawned. After `RESET` the handler keeps
/// running and must return by itself. When the deadline expires it is dropped at its current
/// `.await`: release resources in `Drop`, and wrap work that must finish in
/// [`run_to_completion`](crate::run_to_completion).
#[derive(Clone)]
pub struct RpcContext {
    pub stream_id: u32,
    pub method: String,
    pub deadline_ms: u64,
    pub trace_id: String,
    cancel: CancellationToken,
}

impl RpcContext {
    pub fn is_cancelled(&self) -> bool {
        self.cancel.is_cancelled()
    }

    pub async fn cancelled(&self) {
        self.cancel.cancelled().await;
    }

    pub fn cancellation_token(&self) -> &CancellationToken {
        &self.cancel
    }
}

/// Sends whole response frames one at a time.
///
/// The router can drop a handler while a frame waits for credit. The mux still owns that frame and
/// rejects another one, so the unfinished send stays here and the next send completes it first.
/// Without this, the deadline trailer would be lost.
struct ResponseFrames {
    stream: Arc<MuxStream>,
    unfinished: tokio::sync::Mutex<Option<BoxFuture<'static, Result<(), MuxError>>>>,
}

impl ResponseFrames {
    async fn send(&self, frame: Vec<u8>) -> Result<(), MuxError> {
        let mut slot = self.unfinished.lock().await;
        self.send_locked(&mut slot, frame).await
    }

    /// Sends the trailer and half-closes the stream. No frame can follow the trailer, even from a
    /// task that outlives the handler.
    async fn finish(&self, trailer: &Trailer) {
        if self.stream.is_cancelled() {
            return;
        }
        let mut slot = self.unfinished.lock().await;
        let _ = self
            .send_locked(&mut slot, encode_trailer_frame(trailer))
            .await;
        self.stream.close();
    }

    async fn send_locked(
        &self,
        slot: &mut Option<BoxFuture<'static, Result<(), MuxError>>>,
        frame: Vec<u8>,
    ) -> Result<(), MuxError> {
        if let Some(unfinished) = slot.as_mut() {
            let outcome = unfinished.await;
            *slot = None;
            outcome?;
        }
        let stream = Arc::clone(&self.stream);
        let outcome = slot
            .insert(Box::pin(async move { stream.send(frame).await }))
            .await;
        *slot = None;
        outcome
    }
}

/// Server-side handle for sending tagged response messages on a client-initiated RPC stream.
pub struct RpcResponseWriter {
    frames: Arc<ResponseFrames>,
}

impl RpcResponseWriter {
    pub async fn send_bytes(&self, payload: &[u8]) -> Result<(), RpcError> {
        self.frames
            .send(encode_message_frame(payload))
            .await
            .map_err(RpcError::Mux)
    }

    pub async fn send<M: Message>(&self, message: &M) -> Result<(), RpcError> {
        self.send_bytes(&message.encode_to_vec()).await
    }

    /// Aborts the underlying mux stream with `RESET` (e.g. for oversized control-plane frames).
    pub fn reset(&self) {
        self.frames.stream.reset();
    }
}

/// Server-side handle for reading raw request messages from a client-initiated RPC stream.
pub struct RpcRequestReader {
    stream: Arc<MuxStream>,
}

impl RpcRequestReader {
    pub async fn recv_bytes(&self) -> Result<Option<Vec<u8>>, RpcError> {
        self.stream.recv().await.map_err(RpcError::Mux)
    }

    pub async fn recv<M: Message + Default>(&self) -> Result<Option<M>, RpcError> {
        match self.recv_bytes().await? {
            Some(bytes) => {
                let msg = M::decode(bytes.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        format!("Invalid request protobuf payload: {err}"),
                    )
                    .into_rpc_error()
                })?;
                Ok(Some(msg))
            }
            None => Ok(None),
        }
    }
}

/// Handle for a server-initiated push stream (even stream ID, e.g., ADR-0066 early data).
pub struct ServerPushStream {
    stream: Arc<MuxStream>,
}

impl ServerPushStream {
    pub fn stream_id(&self) -> u32 {
        self.stream.id()
    }

    pub fn is_cancelled(&self) -> bool {
        self.stream.is_cancelled()
    }

    pub async fn cancelled(&self) {
        self.stream.cancelled().await;
    }

    pub async fn send_bytes(&self, payload: &[u8]) -> Result<(), RpcError> {
        self.stream
            .send(encode_message_frame(payload))
            .await
            .map_err(RpcError::Mux)
    }

    pub async fn send<M: Message>(&self, message: &M) -> Result<(), RpcError> {
        self.send_bytes(&message.encode_to_vec()).await
    }

    pub async fn finish_ok(&self) -> Result<(), RpcError> {
        if !self.stream.is_cancelled() {
            let _ = self.stream.send(encode_trailer_frame(&Trailer::ok())).await;
            self.stream.close();
        }
        Ok(())
    }

    pub async fn finish_error(&self, trailer: Trailer) -> Result<(), RpcError> {
        if !self.stream.is_cancelled() {
            let _ = self.stream.send(encode_trailer_frame(&trailer)).await;
            self.stream.close();
        }
        Ok(())
    }

    pub fn reset(&self) {
        self.stream.reset();
    }
}

pub type RpcHandlerFn = Arc<
    dyn Fn(
            RpcRequestReader,
            RpcResponseWriter,
            RpcContext,
        ) -> BoxFuture<'static, Result<(), Trailer>>
        + Send
        + Sync,
>;

type ErasedUnaryBytesHandler =
    Arc<dyn Fn(Vec<u8>, RpcContext) -> BoxFuture<'static, Result<Vec<u8>, Trailer>> + Send + Sync>;

/// Method table and dispatch core, independent of any session. Clones share the same table.
#[derive(Clone, Default)]
pub struct RpcRouter {
    handlers: Arc<Mutex<HashMap<String, RpcHandlerFn>>>,
}

impl RpcRouter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a general RPC handler for `method` (works for unary, server-streaming,
    /// client-streaming, and bidi-streaming calls).
    pub fn handle(&self, method: impl Into<String>, handler: RpcHandlerFn) {
        self.handlers
            .lock_unpoisoned()
            .insert(method.into(), handler);
    }

    /// Registers a unary handler operating on raw protobuf bytes.
    pub fn handle_unary_bytes<F, Fut>(&self, method: impl Into<String>, handler: F)
    where
        F: Fn(Vec<u8>, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Vec<u8>, Trailer>> + Send + 'static,
    {
        let handler: ErasedUnaryBytesHandler =
            Arc::new(move |body, ctx| Box::pin(handler(body, ctx)));
        self.handle_unary_bytes_erased(method.into(), handler);
    }

    /// Registers a unary handler that changes several things in turn and must not stop halfway. It
    /// finishes even if the deadline ends the call first; see [`run_to_completion`].
    pub fn handle_unary_bytes_to_completion<F, Fut>(&self, method: impl Into<String>, handler: F)
    where
        F: Fn(Vec<u8>, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Vec<u8>, Trailer>> + Send + 'static,
    {
        self.handle_unary_bytes(method, move |body, ctx| {
            run_to_completion(handler(body, ctx))
        });
    }

    fn handle_unary_bytes_erased(&self, method: String, handler: ErasedUnaryBytesHandler) {
        self.handle(
            method,
            Arc::new(move |req, resp, ctx| {
                let handler = Arc::clone(&handler);
                Box::pin(async move {
                    let body = read_single_unary_request(&req).await?;
                    let reply = handler(body, ctx.clone()).await?;
                    if !ctx.is_cancelled() {
                        resp.send_bytes(&reply)
                            .await
                            .map_err(|e| Trailer::error(StatusCode::Internal, "", e.to_string()))?;
                    }
                    Ok(())
                })
            }),
        );
    }

    /// Serves a single incoming client-opened RPC stream to completion. `caller_kind` names the kind
    /// of peer in the tracing span, such as `local` or `relay`.
    pub async fn dispatch_stream(&self, stream: MuxStream, caller_kind: &'static str) {
        dispatch_rpc_stream(Arc::new(stream), &self.handlers, caller_kind).await;
    }
}

/// Generic ADR-0072 RPC server running over a `MuxSession`.
pub struct RpcServer {
    session: MuxSession,
    router: RpcRouter,
    caller_kind: &'static str,
}

impl RpcServer {
    pub fn new(session: MuxSession) -> Self {
        Self {
            session,
            router: RpcRouter::new(),
            caller_kind: UNSPECIFIED_CALLER,
        }
    }

    /// Names the kind of peer on this session for the tracing span, such as `local` or `relay`.
    pub fn with_caller_kind(mut self, caller_kind: &'static str) -> Self {
        self.caller_kind = caller_kind;
        self
    }

    /// Registers a general RPC handler; see [`RpcRouter::handle`].
    pub fn handle(&self, method: impl Into<String>, handler: RpcHandlerFn) {
        self.router.handle(method, handler);
    }

    /// Registers a unary handler operating on raw protobuf bytes.
    pub fn handle_unary_bytes<F, Fut>(&self, method: impl Into<String>, handler: F)
    where
        F: Fn(Vec<u8>, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Vec<u8>, Trailer>> + Send + 'static,
    {
        self.router.handle_unary_bytes(method, handler);
    }

    /// Registers a unary handler that outlives the deadline; see
    /// [`RpcRouter::handle_unary_bytes_to_completion`].
    pub fn handle_unary_bytes_to_completion<F, Fut>(&self, method: impl Into<String>, handler: F)
    where
        F: Fn(Vec<u8>, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Vec<u8>, Trailer>> + Send + 'static,
    {
        self.router
            .handle_unary_bytes_to_completion(method, handler);
    }

    /// Opens a server-initiated push stream using an even stream ID (e.g. ADR-0066 early data).
    pub fn open_server_stream(
        &self,
        method: impl Into<String>,
        trace_id: impl Into<String>,
        priority: StreamPriority,
        compressible: bool,
    ) -> Result<ServerPushStream, RpcError> {
        let header = OpenHeader {
            method: method.into(),
            deadline_ms: 0,
            trace_id: outgoing_trace_id(trace_id.into()),
        };
        let stream = self.session.open_stream(
            StreamOptions::new(priority)
                .with_compressible(compressible)
                .with_metadata(encode_open_header(&header)),
        )?;
        Ok(ServerPushStream {
            stream: Arc::new(stream),
        })
    }

    /// Dispatches a single incoming client-opened RPC stream.
    pub async fn dispatch_stream(&self, stream: MuxStream) {
        self.router.dispatch_stream(stream, self.caller_kind).await;
    }

    /// Starts dispatching incoming client-opened RPC streams on this session until the session closes.
    pub fn spawn_dispatch(&self) -> tokio::task::JoinHandle<()> {
        let session = self.session.clone();
        let router = self.router.clone();
        let caller_kind = self.caller_kind;
        tokio::spawn(async move {
            while let Some(stream) = session.accept_stream().await {
                let router = router.clone();
                tokio::spawn(async move {
                    router.dispatch_stream(stream, caller_kind).await;
                });
            }
        })
    }
}

async fn read_single_unary_request(req: &RpcRequestReader) -> Result<Vec<u8>, Trailer> {
    let first = req
        .recv_bytes()
        .await
        .map_err(|e| Trailer::error(StatusCode::Internal, "", e.to_string()))?;
    let Some(body) = first else {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            "",
            "Missing request message.",
        ));
    };
    if req
        .recv_bytes()
        .await
        .map_err(|e| Trailer::error(StatusCode::Internal, "", e.to_string()))?
        .is_some()
    {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            "",
            "Expected a single request message.",
        ));
    }
    Ok(body)
}

async fn dispatch_rpc_stream(
    stream: Arc<MuxStream>,
    handlers: &Mutex<HashMap<String, RpcHandlerFn>>,
    caller_kind: &'static str,
) {
    let frames = Arc::new(ResponseFrames {
        stream,
        unfinished: tokio::sync::Mutex::new(None),
    });
    let mut header = match decode_open_header(&frames.stream.options().metadata) {
        Ok(header) => header,
        Err(err) => return frames.finish(&invalid_header_trailer(err)).await,
    };
    let handler = { handlers.lock_unpoisoned().get(&header.method).cloned() };
    let Some(handler) = handler else {
        let trailer = Trailer::error(
            StatusCode::Unimplemented,
            "",
            format!("Unimplemented RPC method: {}", header.method),
        );
        return frames.finish(&trailer).await;
    };
    if header.trace_id.is_empty() {
        header.trace_id = new_trace_id();
    }

    let method = header.method.clone();
    let trace_id = header.trace_id.clone();
    let stream_id = frames.stream.id();
    let call = serve_call(frames, &handler, header);
    in_rpc_span(&method, stream_id, &trace_id, caller_kind, call).await;
}

fn invalid_header_trailer(err: RpcError) -> Trailer {
    match err {
        RpcError::Status {
            status,
            domain_code,
            message,
            details,
        } => Trailer {
            status,
            domain_code,
            message,
            details,
        },
        other => Trailer::error(StatusCode::InvalidArgument, "", other.to_string()),
    }
}

/// Runs one handler against its deadline and sends the only trailer of the call.
async fn serve_call(frames: Arc<ResponseFrames>, handler: &RpcHandlerFn, header: OpenHeader) {
    let cancel = CancellationToken::new();
    let _cancel_on_exit = cancel.clone().drop_guard();
    let deadline_ms = header.deadline_ms;
    let expiry = deadline(deadline_ms);
    tokio::pin!(expiry);

    let mut work = handler(
        RpcRequestReader {
            stream: Arc::clone(&frames.stream),
        },
        RpcResponseWriter {
            frames: Arc::clone(&frames),
        },
        RpcContext {
            stream_id: frames.stream.id(),
            method: header.method,
            deadline_ms,
            trace_id: header.trace_id,
            cancel: cancel.clone(),
        },
    );
    let outcome = loop {
        tokio::select! {
            // Expiry wins over a handler that becomes ready in the same poll.
            biased;
            () = &mut expiry => break None,
            outcome = &mut work => break Some(outcome),
            () = frames.stream.cancelled(), if !cancel.is_cancelled() => cancel.cancel(),
        }
    };

    let trailer = match outcome {
        Some(Ok(())) => Trailer::ok(),
        Some(Err(trailer)) => trailer,
        None => {
            cancel.cancel();
            tracing::warn!(deadline_ms, "RPC deadline exceeded; handler dropped");
            Trailer::error(
                StatusCode::DeadlineExceeded,
                "",
                format!("RPC exceeded its {deadline_ms} ms deadline."),
            )
        }
    };
    drop(work);
    tracing::debug!(status = ?trailer.status_code(), "RPC finished");
    frames.finish(&trailer).await;
}

/// Resolves after `deadline_ms`, or never for `0`.
async fn deadline(deadline_ms: u64) {
    if deadline_ms == 0 {
        std::future::pending::<()>().await;
    }
    tokio::time::sleep(Duration::from_millis(deadline_ms)).await;
}
