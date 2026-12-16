//! Server half of the RPC engine: handler table, stream handles, and per-call cancellation.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use sigo_channel::carrier::BoxFuture;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream};
use tokio::sync::watch;

use crate::error::RpcError;
use crate::framing::{
    decode_open_header, encode_message_frame, encode_open_header, encode_trailer_frame,
};
use crate::wire::{OpenHeader, StatusCode, Trailer};

/// Context provided to an RPC server handler. `cancelled()` fires immediately if the client
/// sends mux `RESET`, the session closes, or the call deadline expires.
#[derive(Clone)]
pub struct RpcContext {
    pub stream_id: u32,
    pub method: String,
    pub deadline_ms: u64,
    pub trace_id: String,
    cancel_rx: watch::Receiver<bool>,
}

impl RpcContext {
    pub fn is_cancelled(&self) -> bool {
        *self.cancel_rx.borrow()
    }

    pub async fn cancelled(&self) {
        let mut rx = self.cancel_rx.clone();
        let _ = rx.wait_for(|&v| v).await;
    }
}

/// Server-side handle for sending tagged response messages on a client-initiated RPC stream.
pub struct RpcResponseWriter {
    stream: Arc<MuxStream>,
}

impl RpcResponseWriter {
    pub async fn send_bytes(&self, payload: &[u8]) -> Result<(), RpcError> {
        self.stream
            .send(encode_message_frame(payload))
            .await
            .map_err(RpcError::Mux)
    }

    pub async fn send<M: Message>(&self, message: &M) -> Result<(), RpcError> {
        self.send_bytes(&message.encode_to_vec()).await
    }

    /// Aborts the underlying mux stream with `RESET` (e.g. for oversized control-plane frames).
    pub fn reset(&self) {
        self.stream.reset();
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
            .lock()
            .expect("handlers lock poisoned")
            .insert(method.into(), handler);
    }

    /// Registers a unary handler operating on raw protobuf bytes.
    pub fn handle_unary_bytes<F, Fut>(&self, method: impl Into<String>, handler: F)
    where
        F: Fn(Vec<u8>, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Result<Vec<u8>, Trailer>> + Send + 'static,
    {
        let handler: ErasedUnaryBytesHandler =
            Arc::new(move |body, ctx| Box::pin(handler(body, ctx)));
        self.handle_unary_bytes_erased(method.into(), handler);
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

    /// Serves a single incoming client-opened RPC stream to completion.
    pub async fn dispatch_stream(&self, stream: MuxStream) {
        dispatch_rpc_stream(Arc::new(stream), &self.handlers).await;
    }
}

/// Generic ADR-0072 RPC server running over a `MuxSession`.
pub struct RpcServer {
    session: MuxSession,
    router: RpcRouter,
}

impl RpcServer {
    pub fn new(session: MuxSession) -> Self {
        Self {
            session,
            router: RpcRouter::new(),
        }
    }

    /// Registers a general RPC handler; see [`RpcRouter::handle`].
    pub fn handle(&self, method: impl Into<String>, handler: RpcHandlerFn) {
        self.router.handle(method, handler);
    }

    /// Registers a unary handler operating on raw protobuf bytes.
    pub fn handle_unary_bytes<F, Fut>(&self, method: impl Into<String>, handler: F)
    where
        F: Fn(Vec<u8>, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Result<Vec<u8>, Trailer>> + Send + 'static,
    {
        self.router.handle_unary_bytes(method, handler);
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
            trace_id: trace_id.into(),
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
        self.router.dispatch_stream(stream).await;
    }

    /// Starts dispatching incoming client-opened RPC streams on this session until the session closes.
    pub fn spawn_dispatch(&self) -> tokio::task::JoinHandle<()> {
        let session = self.session.clone();
        let router = self.router.clone();
        tokio::spawn(async move {
            while let Some(stream) = session.accept_stream().await {
                let router = router.clone();
                tokio::spawn(async move {
                    router.dispatch_stream(stream).await;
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

async fn send_trailer_and_close(stream: &MuxStream, trailer: &Trailer) {
    if stream.is_cancelled() {
        return;
    }
    let _ = stream.send(encode_trailer_frame(trailer)).await;
    stream.close();
}

async fn dispatch_rpc_stream(
    stream: Arc<MuxStream>,
    handlers: &Mutex<HashMap<String, RpcHandlerFn>>,
) {
    let header = match decode_open_header(&stream.options().metadata) {
        Ok(h) => h,
        Err(RpcError::Status {
            status,
            domain_code,
            message,
            details,
        }) => {
            let trailer = Trailer {
                status,
                domain_code,
                message,
                details,
            };
            send_trailer_and_close(&stream, &trailer).await;
            return;
        }
        Err(other) => {
            send_trailer_and_close(
                &stream,
                &Trailer::error(StatusCode::InvalidArgument, "", other.to_string()),
            )
            .await;
            return;
        }
    };

    let handler = {
        handlers
            .lock()
            .expect("handlers lock poisoned")
            .get(&header.method)
            .cloned()
    };

    let Some(handler) = handler else {
        send_trailer_and_close(
            &stream,
            &Trailer::error(
                StatusCode::Unimplemented,
                "",
                format!("Unimplemented RPC method: {}", header.method),
            ),
        )
        .await;
        return;
    };

    // Wire cancellation to BOTH mux RESET/session failure AND optional call deadline.
    let (cancel_tx, cancel_rx) = watch::channel(stream.is_cancelled());
    let cancel_stream = Arc::clone(&stream);
    let cancel_tx_clone = cancel_tx.clone();
    let deadline_ms = header.deadline_ms;
    let cancel_watcher = tokio::spawn(async move {
        if deadline_ms > 0 {
            tokio::select! {
                _ = cancel_stream.cancelled() => {
                    let _ = cancel_tx_clone.send(true);
                }
                _ = tokio::time::sleep(Duration::from_millis(deadline_ms)) => {
                    let _ = cancel_tx_clone.send(true);
                }
            }
        } else {
            cancel_stream.cancelled().await;
            let _ = cancel_tx_clone.send(true);
        }
    });

    let ctx = RpcContext {
        stream_id: stream.id(),
        method: header.method,
        deadline_ms: header.deadline_ms,
        trace_id: header.trace_id,
        cancel_rx,
    };

    let req = RpcRequestReader {
        stream: Arc::clone(&stream),
    };
    let resp = RpcResponseWriter {
        stream: Arc::clone(&stream),
    };

    let outcome = handler(req, resp, ctx).await;
    cancel_watcher.abort();
    match outcome {
        Ok(()) => send_trailer_and_close(&stream, &Trailer::ok()).await,
        Err(trailer) => send_trailer_and_close(&stream, &trailer).await,
    }
}
