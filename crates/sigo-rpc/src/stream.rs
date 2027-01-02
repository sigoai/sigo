//! Typed handles for the streaming call shapes. They only add a message type to the frame handles.

use std::marker::PhantomData;
use std::sync::Arc;

use prost::Message;
use sigo_channel::session::MuxStream;

use crate::client::{RpcCallStream, decode_response};
use crate::error::RpcError;
use crate::server::{
    RpcRequestReader, RpcResponseWriter, ServerPushStream, decode_request, internal_trailer,
    rpc_error_to_trailer,
};
use crate::wire::Trailer;

/// Server side: the requests of a client-streaming or bidirectional call.
pub struct RequestStream<Req> {
    requests: RpcRequestReader,
    message: PhantomData<fn() -> Req>,
}

impl<Req: Message + Default> RequestStream<Req> {
    pub fn new(requests: RpcRequestReader) -> Self {
        Self {
            requests,
            message: PhantomData,
        }
    }

    /// Receives the next request, or `None` after the client's half-close.
    pub async fn recv(&mut self) -> Result<Option<Req>, Trailer> {
        match self
            .requests
            .recv_bytes()
            .await
            .map_err(rpc_error_to_trailer)?
        {
            Some(bytes) => decode_request(&bytes).map(Some),
            None => Ok(None),
        }
    }
}

/// Server side: the responses of a server-streaming or bidirectional call. Clones write to the same
/// call.
pub struct ResponseSink<Res> {
    responses: RpcResponseWriter,
    message: PhantomData<fn(Res)>,
}

impl<Res> Clone for ResponseSink<Res> {
    fn clone(&self) -> Self {
        Self {
            responses: self.responses.clone(),
            message: PhantomData,
        }
    }
}

impl<Res: Message> ResponseSink<Res> {
    pub fn new(responses: RpcResponseWriter) -> Self {
        Self {
            responses,
            message: PhantomData,
        }
    }

    /// Adapts a server-initiated push stream into a typed response sink so early push handlers
    /// share their streaming loop with generated server-streaming RPC handlers (ADR-0081).
    pub fn from_push(push: ServerPushStream) -> Self {
        Self::new(push.into_response_writer())
    }

    pub async fn send(&self, response: &Res) -> Result<(), Trailer> {
        self.responses
            .send_bytes(&crate::generated::encode_message(response))
            .await
            .map_err(|err| internal_trailer(&err))
    }

    /// Aborts the call with mux `RESET` instead of a trailer.
    pub fn reset(&self) {
        self.responses.reset();
    }
}

/// Client side of a server-streaming call. Dropping it before the end cancels the call.
pub struct ServerResponseStream<Res> {
    call: RpcCallStream,
    message: PhantomData<fn() -> Res>,
}

impl<Res: Message + Default> ServerResponseStream<Res> {
    pub(crate) fn new(call: RpcCallStream) -> Self {
        Self {
            call,
            message: PhantomData,
        }
    }

    /// Receives the next response, or `None` once the call has ended with `OK`.
    pub async fn recv(&mut self) -> Result<Option<Res>, RpcError> {
        self.call.recv_response().await
    }

    pub fn cancel(&self) {
        self.call.cancel();
    }
}

/// Client side of a client-streaming call. Dropping it before [`finish`](Self::finish) cancels the
/// call.
pub struct ClientRequestSink<Req, Res> {
    call: RpcCallStream,
    message: PhantomData<fn(Req) -> Res>,
}

impl<Req: Message, Res: Message + Default> ClientRequestSink<Req, Res> {
    pub(crate) fn new(call: RpcCallStream) -> Self {
        Self {
            call,
            message: PhantomData,
        }
    }

    pub async fn send(&self, request: &Req) -> Result<(), RpcError> {
        self.call.send_request(request).await
    }

    /// Half-closes the request side and waits for the only response.
    pub async fn finish(mut self) -> Result<Res, RpcError> {
        self.call.close_requests();
        let reply = self.call.recv_single_response_bytes().await?;
        decode_response(&reply)
    }

    pub fn cancel(&self) {
        self.call.cancel();
    }
}

/// Client side of a bidirectional call. Dropping it before the end cancels the call.
pub struct BidiStream<Req, Res> {
    call: RpcCallStream,
    message: PhantomData<fn(Req) -> Res>,
}

impl<Req: Message, Res: Message + Default> BidiStream<Req, Res> {
    pub(crate) fn new(call: RpcCallStream) -> Self {
        Self {
            call,
            message: PhantomData,
        }
    }

    pub async fn send(&self, request: &Req) -> Result<(), RpcError> {
        self.call.send_request(request).await
    }

    pub fn close_requests(&self) {
        self.call.close_requests();
    }

    /// Receives the next response, or `None` once the call has ended with `OK`.
    pub async fn recv(&mut self) -> Result<Option<Res>, RpcError> {
        self.call.recv_response().await
    }

    pub fn cancel(&self) {
        self.call.cancel();
    }

    /// Splits the call so that one task can send while another receives. The receiver owns the call:
    /// dropping it before the end cancels the call for the sender too.
    pub fn split(self) -> (BidiSender<Req>, BidiReceiver<Res>) {
        (
            BidiSender {
                stream: self.call.mux_stream(),
                message: PhantomData,
            },
            BidiReceiver {
                call: self.call,
                message: PhantomData,
            },
        )
    }
}

/// Request half of a split [`BidiStream`].
pub struct BidiSender<Req> {
    stream: Arc<MuxStream>,
    message: PhantomData<fn(Req)>,
}

impl<Req: Message> BidiSender<Req> {
    pub async fn send(&self, request: &Req) -> Result<(), RpcError> {
        self.stream
            .send(crate::generated::encode_message(request))
            .await
            .map_err(RpcError::Mux)
    }

    /// Half-closes the request side.
    pub fn close(&self) {
        self.stream.close();
    }
}

/// Response half of a split [`BidiStream`].
pub struct BidiReceiver<Res> {
    call: RpcCallStream,
    message: PhantomData<fn() -> Res>,
}

impl<Res: Message + Default> BidiReceiver<Res> {
    /// Receives the next response, or `None` once the call has ended with `OK`.
    pub async fn recv(&mut self) -> Result<Option<Res>, RpcError> {
        self.call.recv_response().await
    }
}
