//! In-memory session pair and router test double shared by the `sigo-rpc` tests.
#![allow(
    dead_code,
    reason = "shared by several test targets; each target uses a different subset"
)]

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_rpc::{
    OpenHeader, ResponseFrame, RpcAuthorizer, RpcCall, RpcCapability, RpcContext, RpcHandlerFuture,
    RpcRequestReader, RpcResponseWriter, RpcRouter, ServiceDispatcher, Trailer,
    decode_response_frame, encode_open_header, generated,
};
use sigo_types::BoxFuture;

pub(crate) const SERVICE: &str = "/sigo.test.v1.Test";
pub(crate) const METHOD: &str = "/sigo.test.v1.Test/Call";

pub(crate) struct TestCap;

impl RpcCapability for TestCap {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

pub(crate) struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = &'static str;
    type PublicCtx = TestCap;
    type LocalOwnerCtx = TestCap;
    type RelayDeviceCtx = TestCap;
    type TrustedRelayCtx = TestCap;
    type WorkbenchCtx = TestCap;
    type RuntimeInternalCtx = TestCap;

    fn caller_kind(&self, caller: &&'static str) -> &'static str {
        caller
    }

    fn authorize_public(&self, _: &&'static str, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_local_owner(&self, _: &&'static str, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_relay_device(&self, _: &&'static str, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_trusted_relay(&self, _: &&'static str, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_workbench(&self, _: &&'static str, _: RpcContext) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_runtime_internal(
        &self,
        _: &&'static str,
        _: RpcContext,
    ) -> Result<TestCap, Trailer> {
        Ok(TestCap)
    }

    fn authorize_remote_write(&self, _: &&'static str) -> Result<(), Trailer> {
        Ok(())
    }
}

type Handler =
    Arc<dyn Fn(RpcRequestReader, RpcResponseWriter, RpcContext) -> RpcHandlerFuture + Send + Sync>;
type UnaryBytesHandler =
    Arc<dyn Fn(Vec<u8>, RpcContext) -> BoxFuture<'static, Result<Vec<u8>, Trailer>> + Send + Sync>;

/// In-memory `ServiceDispatcher` used to exercise `RpcRouter` in `sigo-rpc` crate tests.
pub(crate) struct TestService {
    service_name: &'static str,
    methods: HashMap<&'static str, Handler>,
}

impl TestService {
    pub(crate) fn new(service_name: &'static str) -> Self {
        Self {
            service_name,
            methods: HashMap::new(),
        }
    }

    pub(crate) fn handle<F, Fut>(mut self, method: &'static str, handler: F) -> Self
    where
        F: Fn(RpcRequestReader, RpcResponseWriter, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(), Trailer>> + Send + 'static,
    {
        self.methods.insert(
            method,
            Arc::new(move |req, resp, ctx| Box::pin(handler(req, resp, ctx))),
        );
        self
    }

    pub(crate) fn handle_unary_bytes<F, Fut>(mut self, method: &'static str, handler: F) -> Self
    where
        F: Fn(Vec<u8>, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Vec<u8>, Trailer>> + Send + 'static,
    {
        let handler: UnaryBytesHandler = Arc::new(move |body, ctx| Box::pin(handler(body, ctx)));
        self.methods.insert(
            method,
            Arc::new(move |req, resp, ctx| {
                let handler = Arc::clone(&handler);
                Box::pin(async move {
                    let body = generated::read_request(&req).await?;
                    let reply = handler(body, ctx).await?;
                    generated::send_response(&resp, &reply).await
                })
            }),
        );
        self
    }
}

impl ServiceDispatcher<TestAuthorizer> for TestService {
    fn service_name(&self) -> &'static str {
        self.service_name
    }

    fn dispatch(
        &self,
        method: &str,
        _authorizer: &TestAuthorizer,
        _caller: &&'static str,
        call: RpcCall,
    ) -> Result<Option<RpcHandlerFuture>, Trailer> {
        let Some(handler) = self.methods.get(method) else {
            return Ok(None);
        };
        Ok(Some(handler(call.requests, call.responses, call.context)))
    }
}

pub(crate) fn test_router(service: TestService) -> Arc<RpcRouter<TestAuthorizer>> {
    Arc::new(RpcRouter::new(TestAuthorizer).with_service(service))
}

/// Returns the client session and the server session.
pub(crate) fn session_pair() -> (MuxSession, MuxSession) {
    let (client, server) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    (
        MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default()),
        MuxSession::open_local(server, SessionRole::Responder, SessionOptions::default()),
    )
}

/// Sends one empty request on a raw stream. `RpcClient` enforces the deadline by itself, so it
/// cannot show what the server sent.
pub(crate) async fn open_raw_call(
    client: &MuxSession,
    deadline_ms: u64,
    trace_id: &str,
) -> MuxStream {
    let metadata = encode_open_header(&OpenHeader {
        method: METHOD.into(),
        deadline_ms,
        trace_id: trace_id.into(),
    });
    let stream = client
        .open_stream(&StreamOptions::new(StreamPriority::Control).with_metadata(metadata))
        .unwrap();
    stream.send(Vec::new()).await.unwrap();
    stream.close();
    stream
}

/// Reads every response frame up to the server's half-close.
pub(crate) async fn read_frames(stream: &MuxStream) -> Vec<ResponseFrame> {
    let mut frames = Vec::new();
    while let Some(raw) = stream.recv().await.unwrap() {
        frames.push(decode_response_frame(&raw).unwrap());
    }
    frames
}
