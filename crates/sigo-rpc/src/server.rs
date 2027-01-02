//! Server half of the RPC engine: frame handles, server-initiated push streams, and the only
//! dispatch core, which owns deadlines, cancellation, tracing, and the final trailer.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use prost::Message;

use sigo_channel::error::MuxError;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_types::BoxFuture;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::error::RpcError;
use crate::framing::{
    decode_open_header, encode_message_frame, encode_open_header, encode_trailer_frame,
};
use crate::trace::{TraceId, in_rpc_span, new_trace_id, outgoing_trace_id};
use crate::wire::{OpenHeader, StatusCode, Trailer};

/// Grace period after device revocation before a non-cooperative handler is dropped.
const REVOCATION_GRACE: Duration = Duration::from_millis(200);

/// Context provided to an RPC server handler or raw stream handler.
///
/// The token fires when the client sends mux `RESET`, the caller's device is revoked, the session
/// closes, or the call ends for any other reason, so it also stops tasks that the handler spawned.
/// After `RESET` the handler keeps running and must return by itself. When the deadline expires (or
/// when a handler does not exit after revocation within the grace window) it is dropped at its
/// current `.await`: release resources in `Drop`, and wrap work that must finish in
/// [`run_to_completion`](crate::run_to_completion).
#[derive(Clone)]
pub struct RpcContext {
    pub stream_id: u32,
    pub method: String,
    pub deadline_ms: u64,
    pub trace_id: TraceId,
    reply: sigo_channel::session::CloseReceipt,
    cancel: CancellationToken,
    revoked: Arc<AtomicBool>,
}

impl RpcContext {
    /// A receipt for the response trailer and its outbound half-close.
    pub fn reply_receipt(&self) -> sigo_channel::session::CloseReceipt {
        self.reply.clone()
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel.is_cancelled()
    }

    /// Returns `true` when this call was cancelled because the caller's device trust was revoked.
    pub fn is_revoked(&self) -> bool {
        self.revoked.load(Ordering::Acquire)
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
        // Explicitly flush the trailer + CLOSE frame before any surrounding session shutdown can
        // reset the stream (ADR-0082 Phase 2).
        self.stream.close_and_flush().await;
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
#[derive(Clone)]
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
        self.send_bytes(&crate::generated::encode_message(message))
            .await
    }

    /// Sends the only response of the call, unless the client has cancelled it.
    pub(crate) async fn send_single_bytes(&self, payload: &[u8]) -> Result<(), Trailer> {
        if self.frames.stream.is_cancelled() {
            return Ok(());
        }
        self.send_bytes(payload)
            .await
            .map_err(|err| internal_trailer(&err))
    }

    /// Aborts the underlying mux stream with `RESET` (e.g. for oversized control-plane frames).
    pub fn reset(&self) {
        self.frames.stream.reset();
    }
}

/// Server-side handle for reading raw request messages from a client-initiated RPC stream.
pub struct RpcRequestReader {
    stream: Arc<MuxStream>,
    cancel: CancellationToken,
    revoked: Arc<AtomicBool>,
    initially_revoked: bool,
}

impl RpcRequestReader {
    pub async fn recv_bytes(&self) -> Result<Option<Vec<u8>>, RpcError> {
        if self.cancel.is_cancelled() {
            return Err(self.cancelled_error());
        }
        tokio::select! {
            biased;
            () = self.cancel.cancelled() => Err(self.cancelled_error()),
            res = self.stream.recv() => res.map_err(RpcError::Mux),
        }
    }

    fn cancelled_error(&self) -> RpcError {
        if self.revoked.load(Ordering::Acquire) {
            revocation_trailer(self.initially_revoked).into_rpc_error()
        } else {
            RpcError::Mux(MuxError::StreamReset)
        }
    }

    pub async fn recv<M: Message + Default>(&self) -> Result<Option<M>, RpcError> {
        match self.recv_bytes().await? {
            Some(bytes) => decode_request(&bytes)
                .map(Some)
                .map_err(Trailer::into_rpc_error),
            None => Ok(None),
        }
    }

    /// Reads the only request of the call, up to the client's half-close.
    pub(crate) async fn recv_single_bytes(&self) -> Result<Vec<u8>, Trailer> {
        let Some(body) = self.recv_bytes().await.map_err(rpc_error_to_trailer)? else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                "",
                "Missing request message.",
            ));
        };
        if self
            .recv_bytes()
            .await
            .map_err(rpc_error_to_trailer)?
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
}

pub fn decode_request<M: Message + Default>(bytes: &[u8]) -> Result<M, Trailer> {
    crate::framing::decode_message(bytes).map_err(|err| invalid_request_trailer(&err))
}

fn invalid_request_trailer(err: &prost::DecodeError) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        "",
        format!("Invalid request protobuf payload: {err}"),
    )
}

pub(crate) fn revocation_trailer(initially_revoked: bool) -> Trailer {
    if initially_revoked {
        Trailer::error(
            StatusCode::Unauthenticated,
            sigo_types::error::codes::SESSION_REQUIRED,
            "Trusted device session required.",
        )
    } else {
        Trailer::error(
            StatusCode::Unauthenticated,
            sigo_types::error::codes::DEVICE_REVOKED,
            "Device access was revoked.",
        )
    }
}

pub(crate) fn rpc_error_to_trailer(err: RpcError) -> Trailer {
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
        other => internal_trailer(&other),
    }
}

pub(crate) fn internal_trailer(err: &RpcError) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

/// One incoming call as the dispatch core hands it over. Nothing has been read from `requests` yet.
pub struct RpcCall {
    pub requests: RpcRequestReader,
    pub responses: RpcResponseWriter,
    pub context: RpcContext,
}

/// The running handler of one framed RPC call.
pub type RpcHandlerFuture = BoxFuture<'static, Result<(), Trailer>>;

/// The running handler of one raw binary stream (e.g. terminal records).
pub type RawStreamFuture = BoxFuture<'static, ()>;

/// Dispatched stream outcome after authorization.
pub(crate) enum ResolvedStream {
    Rpc(RpcHandlerFuture),
    Raw(RawStreamFuture),
}

/// Handle for a server-initiated push stream (even stream ID, e.g., ADR-0066 early data).
#[derive(Clone)]
pub struct ServerPushStream {
    frames: Arc<ResponseFrames>,
}

impl ServerPushStream {
    /// Opens a server-initiated push stream using an even stream ID (e.g. ADR-0066 early data).
    pub fn open(
        session: &MuxSession,
        method: impl Into<String>,
        trace_id: impl Into<TraceId>,
        priority: StreamPriority,
        compressible: bool,
    ) -> Result<Self, RpcError> {
        let header = OpenHeader {
            method: method.into(),
            deadline_ms: 0,
            trace_id: outgoing_trace_id(trace_id.into()).to_string(),
        };
        let stream = session.open_stream(
            &StreamOptions::new(priority)
                .with_compressible(compressible)
                .with_metadata(encode_open_header(&header)),
        )?;
        Ok(Self {
            frames: Arc::new(ResponseFrames {
                stream: Arc::new(stream),
                unfinished: tokio::sync::Mutex::new(None),
            }),
        })
    }

    pub fn stream_id(&self) -> u32 {
        self.frames.stream.id()
    }

    pub fn is_cancelled(&self) -> bool {
        self.frames.stream.is_cancelled()
    }

    pub async fn cancelled(&self) {
        self.frames.stream.cancelled().await;
    }

    pub async fn send_bytes(&self, payload: &[u8]) -> Result<(), RpcError> {
        self.frames
            .send(encode_message_frame(payload))
            .await
            .map_err(RpcError::Mux)
    }

    pub async fn send<M: Message>(&self, message: &M) -> Result<(), RpcError> {
        self.send_bytes(&crate::generated::encode_message(message))
            .await
    }

    pub async fn finish_ok(&self) -> Result<(), RpcError> {
        self.frames.finish(&Trailer::ok()).await;
        Ok(())
    }

    pub async fn finish_error(&self, trailer: Trailer) -> Result<(), RpcError> {
        self.frames.finish(&trailer).await;
        Ok(())
    }

    pub fn reset(&self) {
        self.frames.stream.reset();
    }

    pub(crate) fn into_response_writer(self) -> RpcResponseWriter {
        RpcResponseWriter {
            frames: self.frames,
        }
    }
}

/// Finds and authorizes the handler of one call or raw stream without waiting for anything, so a
/// rejected call never reads its request. `Ok(None)` means that nothing serves the method.
pub(crate) type ResolveCall<'a> =
    dyn Fn(RpcCall, &Arc<MuxStream>) -> Result<Option<ResolvedStream>, Trailer> + Send + Sync + 'a;

/// Serves one incoming stream to the end. Every served call or raw stream runs through here.
pub(crate) async fn dispatch_rpc_stream(
    stream: MuxStream,
    caller_kind: &'static str,
    revocation: Option<watch::Receiver<bool>>,
    session_token: Option<&CancellationToken>,
    resolve: &ResolveCall<'_>,
) {
    let stream = Arc::new(stream);
    let frames = Arc::new(ResponseFrames {
        stream: Arc::clone(&stream),
        unfinished: tokio::sync::Mutex::new(None),
    });
    match decode_open_header(&stream.options().metadata) {
        Ok(mut header) => {
            let trace_id = if header.trace_id.is_empty() {
                new_trace_id()
            } else {
                std::mem::take(&mut header.trace_id).into()
            };
            let method = header.method.clone();
            let call = serve_call(
                frames,
                resolve,
                header,
                trace_id.clone(),
                revocation,
                session_token,
            );
            in_rpc_span(&method, stream.id(), &trace_id, caller_kind, call).await;
        }
        Err(err) => frames.finish(&invalid_header_trailer(err)).await,
    }
    if let Some(token) = session_token {
        tokio::select! {
            biased;
            () = token.cancelled() => {
                stream.reset();
            }
            () = discard_unread_requests(&stream) => {}
        }
    } else {
        discard_unread_requests(&stream).await;
    }
}

/// Reads past requests that the call did not consume. Until they are consumed, the stream keeps its
/// slot in the session and a client that has more to send waits for credit.
async fn discard_unread_requests(stream: &MuxStream) {
    while let Ok(Some(_)) = stream.recv().await {}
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

/// Resolves one call or raw stream, runs its handler against the deadline, parent session token,
/// and revocation signal, and sends the only trailer for framed RPC calls (or auth rejections on
/// raw streams).
async fn serve_call(
    frames: Arc<ResponseFrames>,
    resolve: &ResolveCall<'_>,
    header: OpenHeader,
    trace_id: TraceId,
    revocation: Option<watch::Receiver<bool>>,
    session_token: Option<&CancellationToken>,
) {
    let cancel = session_token.map_or_else(CancellationToken::new, CancellationToken::child_token);
    let _cancel_on_exit = cancel.clone().drop_guard();
    let revoked = Arc::new(AtomicBool::new(false));
    let initially_revoked = revocation.as_ref().is_some_and(|rx| *rx.borrow());
    let deadline_ms = header.deadline_ms;
    let call = RpcCall {
        requests: RpcRequestReader {
            stream: Arc::clone(&frames.stream),
            cancel: cancel.clone(),
            revoked: Arc::clone(&revoked),
            initially_revoked,
        },
        responses: RpcResponseWriter {
            frames: Arc::clone(&frames),
        },
        context: RpcContext {
            stream_id: frames.stream.id(),
            method: header.method.clone(),
            deadline_ms,
            trace_id,
            reply: frames.stream.close_receipt(),
            cancel: cancel.clone(),
            revoked: Arc::clone(&revoked),
        },
    };
    match resolve(call, &frames.stream) {
        Ok(Some(ResolvedStream::Rpc(work))) => {
            let trailer = run_handler(
                &frames.stream,
                work,
                &cancel,
                session_token,
                &revoked,
                initially_revoked,
                revocation,
                deadline_ms,
            )
            .await;
            tracing::debug!(status = ?trailer.status_code(), "RPC finished");
            frames.finish(&trailer).await;
        }
        Ok(Some(ResolvedStream::Raw(work))) => {
            run_raw_stream(
                &frames.stream,
                work,
                &cancel,
                session_token,
                &revoked,
                revocation,
            )
            .await;
            tracing::debug!("Raw stream finished");
            if !frames.stream.is_cancelled() {
                frames.stream.close();
            }
        }
        Ok(None) => {
            let trailer = Trailer::error(
                StatusCode::Unimplemented,
                "",
                format!("Unimplemented RPC method: {}", header.method),
            );
            tracing::debug!(status = ?trailer.status_code(), "RPC finished");
            frames.finish(&trailer).await;
        }
        Err(rejection) => {
            tracing::debug!(status = ?rejection.status_code(), "RPC finished");
            frames.finish(&rejection).await;
        }
    }
}

async fn wait_revocation(rx: &mut Option<watch::Receiver<bool>>) -> bool {
    if let Some(rx) = rx {
        rx.wait_for(|&revoked| revoked).await.is_ok()
    } else {
        std::future::pending::<bool>().await
    }
}

/// Runs the handler until it returns, the deadline expires, or session/revocation grace elapses.
/// Either way it is dropped on return, so it cannot send anything before the trailer.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn run_handler(
    stream: &MuxStream,
    mut work: RpcHandlerFuture,
    cancel: &CancellationToken,
    session_token: Option<&CancellationToken>,
    revoked: &Arc<AtomicBool>,
    initially_revoked: bool,
    mut revocation: Option<watch::Receiver<bool>>,
    deadline_ms: u64,
) -> Trailer {
    let expiry = deadline(deadline_ms);
    tokio::pin!(expiry);
    let mut cancel_grace: Option<std::pin::Pin<Box<tokio::time::Sleep>>> = None;
    let mut session_cancelled_observed = false;
    loop {
        tokio::select! {
            // Expiry wins over a handler that becomes ready in the same poll.
            biased;
            () = &mut expiry => {
                cancel.cancel();
                tracing::warn!(deadline_ms, "RPC deadline exceeded; handler dropped");
                return Trailer::error(
                    StatusCode::DeadlineExceeded,
                    "",
                    format!("RPC exceeded its {deadline_ms} ms deadline."),
                );
            }
            () = async {
                if let Some(sleep) = cancel_grace.as_mut() {
                    sleep.as_mut().await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if cancel_grace.is_some() => {
                if revoked.load(Ordering::Acquire) {
                    tracing::warn!("RPC revocation grace exceeded; handler dropped");
                    return revocation_trailer(initially_revoked);
                }
                tracing::warn!("RPC session cancellation grace exceeded; handler dropped");
                return Trailer::error(StatusCode::Cancelled, "", "Session closed.");
            }
            outcome = &mut work => {
                return outcome.err().unwrap_or_else(Trailer::ok);
            }
            fired = wait_revocation(&mut revocation), if revocation.is_some() => {
                revocation = None;
                if fired {
                    revoked.store(true, Ordering::Release);
                    cancel.cancel();
                    if cancel_grace.is_none() {
                        cancel_grace = Some(Box::pin(tokio::time::sleep(REVOCATION_GRACE)));
                    }
                }
            }
            () = async {
                if let Some(token) = session_token {
                    token.cancelled().await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if session_token.is_some() && !session_cancelled_observed => {
                session_cancelled_observed = true;
                if revocation.as_ref().is_some_and(|rx| *rx.borrow()) {
                    revoked.store(true, Ordering::Release);
                    revocation = None;
                }
                if cancel_grace.is_none() {
                    cancel_grace = Some(Box::pin(tokio::time::sleep(REVOCATION_GRACE)));
                }
            }
            () = stream.cancelled(), if !cancel.is_cancelled() => cancel.cancel(),
        }
    }
}

/// Runs a raw binary stream handler until it returns or session/revocation grace elapses.
async fn run_raw_stream(
    stream: &MuxStream,
    mut work: RawStreamFuture,
    cancel: &CancellationToken,
    session_token: Option<&CancellationToken>,
    revoked: &Arc<AtomicBool>,
    mut revocation: Option<watch::Receiver<bool>>,
) {
    let mut cancel_grace: Option<std::pin::Pin<Box<tokio::time::Sleep>>> = None;
    let mut session_cancelled_observed = false;
    loop {
        tokio::select! {
            biased;
            () = async {
                if let Some(sleep) = cancel_grace.as_mut() {
                    sleep.as_mut().await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if cancel_grace.is_some() => {
                if revoked.load(Ordering::Acquire) {
                    tracing::warn!("Raw stream revocation grace exceeded; handler dropped");
                } else {
                    tracing::warn!("Raw stream session cancellation grace exceeded; handler dropped");
                }
                stream.reset();
                return;
            }
            () = &mut work => return,
            fired = wait_revocation(&mut revocation), if revocation.is_some() => {
                revocation = None;
                if fired {
                    revoked.store(true, Ordering::Release);
                    cancel.cancel();
                    if cancel_grace.is_none() {
                        cancel_grace = Some(Box::pin(tokio::time::sleep(REVOCATION_GRACE)));
                    }
                }
            }
            () = async {
                if let Some(token) = session_token {
                    token.cancelled().await;
                } else {
                    std::future::pending::<()>().await;
                }
            }, if session_token.is_some() && !session_cancelled_observed => {
                session_cancelled_observed = true;
                if revocation.as_ref().is_some_and(|rx| *rx.borrow()) {
                    revoked.store(true, Ordering::Release);
                    revocation = None;
                }
                if cancel_grace.is_none() {
                    cancel_grace = Some(Box::pin(tokio::time::sleep(REVOCATION_GRACE)));
                }
            }
            () = stream.cancelled(), if !cancel.is_cancelled() => cancel.cancel(),
        }
    }
}

/// Resolves after `deadline_ms`, or never for `0`.
async fn deadline(deadline_ms: u64) {
    if deadline_ms == 0 {
        std::future::pending::<()>().await;
    }
    tokio::time::sleep(Duration::from_millis(deadline_ms)).await;
}
