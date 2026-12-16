use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use tokio::sync::{mpsc, watch};

use crate::carrier::BoxFuture;
use crate::error::RpcError;
use crate::mux_frames::{StreamOptions, StreamPriority};
use crate::session::{MuxSession, MuxStream};

/// Response frame prefix byte for a protobuf response message payload.
pub const FRAME_MESSAGE: u8 = 0x00;

/// Response frame prefix byte for the final protobuf `Trailer` payload.
pub const FRAME_TRAILER: u8 = 0x01;

/// Protobuf `sigo.rpc.v1.OpenHeader` carried in mux `OPEN.metadata` (ADR-0072).
#[derive(Clone, PartialEq, Eq, Message)]
pub struct OpenHeader {
    /// Fully qualified RPC method path, e.g. "/sigo.environment.v1.EnvironmentService/Hello".
    #[prost(string, tag = "1")]
    pub method: String,
    /// Optional relative call deadline in milliseconds (0 means no deadline).
    #[prost(uint64, tag = "2")]
    pub deadline_ms: u64,
    /// Optional correlation trace identifier.
    #[prost(string, tag = "3")]
    pub trace_id: String,
}

/// Protobuf `sigo.rpc.v1.StatusCode` (matches `proto/sigo/rpc/v1/rpc.proto` verbatim).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, prost::Enumeration)]
#[repr(i32)]
pub enum StatusCode {
    Unspecified = 0,
    Ok = 1,
    Cancelled = 2,
    InvalidArgument = 3,
    DeadlineExceeded = 4,
    NotFound = 5,
    AlreadyExists = 6,
    PermissionDenied = 7,
    Unauthenticated = 8,
    FailedPrecondition = 9,
    Conflict = 10,
    Unimplemented = 11,
    Internal = 12,
    Unavailable = 13,
}

/// Protobuf `sigo.rpc.v1.Trailer` sent as the final `0x01`-prefixed response frame before `CLOSE`.
#[derive(Clone, PartialEq, Eq, Message)]
pub struct Trailer {
    #[prost(enumeration = "StatusCode", tag = "1")]
    pub status: i32,
    #[prost(string, tag = "2")]
    pub domain_code: String,
    #[prost(string, tag = "3")]
    pub message: String,
    #[prost(map = "string, string", tag = "4")]
    pub details: HashMap<String, String>,
}

impl Trailer {
    pub fn ok() -> Self {
        Self {
            status: StatusCode::Ok as i32,
            domain_code: String::new(),
            message: String::new(),
            details: HashMap::new(),
        }
    }

    pub fn error(
        status: StatusCode,
        domain_code: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            status: status as i32,
            domain_code: domain_code.into(),
            message: message.into(),
            details: HashMap::new(),
        }
    }

    pub fn with_details(mut self, details: HashMap<String, String>) -> Self {
        self.details = details;
        self
    }

    pub fn status_code(&self) -> StatusCode {
        StatusCode::try_from(self.status).unwrap_or(StatusCode::Unspecified)
    }

    pub fn into_rpc_error(self) -> RpcError {
        RpcError::Status {
            status: self.status,
            domain_code: self.domain_code,
            message: self.message,
            details: self.details,
        }
    }
}

/// Decoded RPC response frame (either a `0x00` payload or `0x01` trailer).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResponseFrame {
    Message(Vec<u8>),
    Trailer(Trailer),
}

pub fn encode_open_header(header: &OpenHeader) -> Vec<u8> {
    header.encode_to_vec()
}

pub fn decode_open_header(bytes: &[u8]) -> Result<OpenHeader, RpcError> {
    if bytes.is_empty() {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            "",
            "Missing RPC OpenHeader metadata.",
        )
        .into_rpc_error());
    }
    let header = OpenHeader::decode(bytes).map_err(|err| {
        Trailer::error(
            StatusCode::InvalidArgument,
            "",
            format!("Invalid RPC OpenHeader metadata: {err}"),
        )
        .into_rpc_error()
    })?;
    if header.method.is_empty() {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            "",
            "Empty RPC method in OpenHeader.",
        )
        .into_rpc_error());
    }
    Ok(header)
}

pub fn encode_message_frame(payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(1 + payload.len());
    frame.push(FRAME_MESSAGE);
    frame.extend_from_slice(payload);
    frame
}

pub fn encode_trailer_frame(trailer: &Trailer) -> Vec<u8> {
    let payload = trailer.encode_to_vec();
    let mut frame = Vec::with_capacity(1 + payload.len());
    frame.push(FRAME_TRAILER);
    frame.extend_from_slice(&payload);
    frame
}

pub fn decode_response_frame(frame: &[u8]) -> Result<ResponseFrame, RpcError> {
    let Some((&tag, payload)) = frame.split_first() else {
        return Err(Trailer::error(
            StatusCode::Internal,
            "",
            "Received empty RPC response frame.",
        )
        .into_rpc_error());
    };
    match tag {
        FRAME_MESSAGE => Ok(ResponseFrame::Message(payload.to_vec())),
        FRAME_TRAILER => {
            let trailer = Trailer::decode(payload).map_err(|err| {
                Trailer::error(
                    StatusCode::Internal,
                    "",
                    format!("Failed to decode RPC Trailer: {err}"),
                )
                .into_rpc_error()
            })?;
            Ok(ResponseFrame::Trailer(trailer))
        }
        other => Err(Trailer::error(
            StatusCode::Internal,
            "",
            format!("Unknown RPC response frame tag: 0x{other:x}."),
        )
        .into_rpc_error()),
    }
}

/// Options for an outgoing RPC call.
#[derive(Debug, Clone)]
pub struct RpcCallOptions {
    pub deadline_ms: u64,
    pub trace_id: String,
    pub priority: StreamPriority,
    pub compressible: bool,
}

impl Default for RpcCallOptions {
    fn default() -> Self {
        Self {
            deadline_ms: 0,
            trace_id: String::new(),
            priority: StreamPriority::Control,
            compressible: false,
        }
    }
}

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

/// Client-side handle for an active RPC call or server-initiated push stream.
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
        self.send_request_bytes(message.encode_to_vec()).await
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
                match tokio::time::timeout_at(deadline, self.stream.recv()).await {
                    Ok(res) => res,
                    Err(_) => {
                        self.stream.reset();
                        return Err(RpcError::DeadlineExceeded);
                    }
                }
            } else {
                self.stream.recv().await
            };

            match next {
                Ok(Some(raw)) => match decode_response_frame(&raw)? {
                    ResponseFrame::Message(payload) => {
                        if self.saw_trailer {
                            self.stream.reset();
                            return Err(Trailer::error(
                                StatusCode::Internal,
                                "",
                                "Received message frame after RPC trailer.",
                            )
                            .into_rpc_error());
                        }
                        return Ok(Some(payload));
                    }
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

    /// Receives the next decoded protobuf response message.
    pub async fn recv_response<M: Message + Default>(&mut self) -> Result<Option<M>, RpcError> {
        match self.recv_response_bytes().await? {
            Some(bytes) => {
                let msg = M::decode(bytes.as_slice()).map_err(|err| {
                    RpcError::Protocol(format!("failed to decode response protobuf: {err}"))
                })?;
                Ok(Some(msg))
            }
            None => Ok(None),
        }
    }
}

/// Generic ADR-0072 RPC client running over a `MuxSession`.
pub struct RpcClient {
    session: MuxSession,
    server_streams_rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<RpcCallStream>>,
}

impl RpcClient {
    /// Creates an `RpcClient` attached to `session`. Automatically routes incoming server-initiated
    /// even-ID streams (`2, 4, ...`) to `accept_server_stream()`.
    pub fn new(session: MuxSession) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let accept_session = session.clone();
        tokio::spawn(async move {
            while let Some(stream) = accept_session.accept_stream().await {
                if stream.id() % 2 != 0 {
                    stream.reset();
                    continue;
                }
                let header = match decode_open_header(&stream.options().metadata) {
                    Ok(h) => h,
                    Err(_) => {
                        stream.reset();
                        continue;
                    }
                };
                let call = RpcCallStream {
                    stream: Arc::new(stream),
                    header,
                    saw_trailer: false,
                    deadline: None,
                };
                if tx.send(call).is_err() {
                    break;
                }
            }
        });
        Self {
            session,
            server_streams_rx: tokio::sync::Mutex::new(rx),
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
            trace_id: options.trace_id,
        };
        let metadata = encode_open_header(&header);
        let stream = self.session.open_stream(
            StreamOptions::new(options.priority)
                .with_compressible(options.compressible)
                .with_metadata(metadata),
        )?;
        let deadline = if options.deadline_ms > 0 {
            Some(tokio::time::Instant::now() + Duration::from_millis(options.deadline_ms))
        } else {
            None
        };
        Ok(RpcCallStream {
            stream: Arc::new(stream),
            header,
            saw_trailer: false,
            deadline,
        })
    }

    /// Performs a unary RPC call with raw protobuf payloads.
    pub async fn unary_bytes(
        &self,
        method: impl Into<String>,
        request: Vec<u8>,
        options: RpcCallOptions,
    ) -> Result<Vec<u8>, RpcError> {
        let mut call = self.open_call(method, options)?;
        call.send_request_bytes(request).await?;
        call.close_requests();
        let first = call.recv_response_bytes().await?;
        let Some(reply) = first else {
            return Err(Trailer::error(
                StatusCode::Internal,
                "",
                format!(
                    "RPC {} completed without a response message.",
                    call.header.method
                ),
            )
            .into_rpc_error());
        };
        if call.recv_response_bytes().await?.is_some() {
            call.cancel();
            return Err(Trailer::error(
                StatusCode::Internal,
                "",
                format!(
                    "Expected a single response message for {}.",
                    call.header.method
                ),
            )
            .into_rpc_error());
        }
        Ok(reply)
    }

    /// Performs a typed protobuf unary RPC call.
    pub async fn unary<I: Message, O: Message + Default>(
        &self,
        method: impl Into<String>,
        request: &I,
        options: RpcCallOptions,
    ) -> Result<O, RpcError> {
        let raw = self
            .unary_bytes(method, request.encode_to_vec(), options)
            .await?;
        O::decode(raw.as_slice())
            .map_err(|err| RpcError::Protocol(format!("failed to decode response protobuf: {err}")))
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

    /// Accepts the next server-initiated push stream (even stream ID).
    pub async fn accept_server_stream(&self) -> Option<RpcCallStream> {
        self.server_streams_rx.lock().await.recv().await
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

/// Generic ADR-0072 RPC server running over a `MuxSession`.
pub struct RpcServer {
    session: MuxSession,
    handlers: Arc<Mutex<HashMap<String, RpcHandlerFn>>>,
}

impl RpcServer {
    pub fn new(session: MuxSession) -> Self {
        Self {
            session,
            handlers: Arc::new(Mutex::new(HashMap::new())),
        }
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
        let handlers = Arc::clone(&self.handlers);
        dispatch_rpc_stream(Arc::new(stream), handlers).await;
    }

    /// Starts dispatching incoming client-opened RPC streams on this session until the session closes.
    pub fn spawn_dispatch(&self) -> tokio::task::JoinHandle<()> {
        let session = self.session.clone();
        let handlers = Arc::clone(&self.handlers);
        tokio::spawn(async move {
            while let Some(stream) = session.accept_stream().await {
                let handlers = Arc::clone(&handlers);
                tokio::spawn(async move {
                    dispatch_rpc_stream(Arc::new(stream), handlers).await;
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
    handlers: Arc<Mutex<HashMap<String, RpcHandlerFn>>>,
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
