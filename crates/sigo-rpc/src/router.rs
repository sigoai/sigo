//! Router for generated services and declarative raw binary streams. One instance serves every
//! connection of a process.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

use sigo_channel::session::{MuxSession, MuxStream};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::authorize::{RpcAuthorizer, authorize_policy};
use crate::server::{
    RawStreamFuture, ResolvedStream, RpcCall, RpcContext, RpcHandlerFuture, dispatch_rpc_stream,
};
use crate::wire::{AuthPolicy, Trailer};

/// One generated service behind the only point where its type is erased.
pub trait ServiceDispatcher<A: RpcAuthorizer>: Send + Sync + 'static {
    /// Path of the service with its leading slash, such as `/sigo.environment.v1.EnvironmentService`.
    fn service_name(&self) -> &'static str;

    /// Authorizes one call and starts its handler. `method` is the name after the last slash.
    ///
    /// `Ok(None)` means that the service has no such method. A rejection returns at once: nothing was
    /// read from the call and no future was boxed.
    fn dispatch(
        &self,
        method: &str,
        authorizer: &A,
        caller: &A::Caller,
        call: RpcCall,
    ) -> Result<Option<RpcHandlerFuture>, Trailer>;
}

type ErasedRawStreamHandler<A> = Arc<
    dyn Fn(Arc<MuxStream>, &<A as RpcAuthorizer>::Caller, RpcContext) -> RawStreamFuture
        + Send
        + Sync,
>;

struct RawStreamEntry<A: RpcAuthorizer> {
    policy: AuthPolicy,
    handler: ErasedRawStreamHandler<A>,
}

/// Generated services and declarative raw streams by name, with the authorizer that guards them.
///
/// Build it once at startup and share it between connections. A connection adds only its caller.
pub struct RpcRouter<A: RpcAuthorizer> {
    authorizer: A,
    services: HashMap<&'static str, Arc<dyn ServiceDispatcher<A>>>,
    raw_streams: HashMap<&'static str, RawStreamEntry<A>>,
}

impl<A: RpcAuthorizer> RpcRouter<A> {
    pub fn new(authorizer: A) -> Self {
        Self {
            authorizer,
            services: HashMap::new(),
            raw_streams: HashMap::new(),
        }
    }

    /// Adds a generated service, such as `EnvironmentServiceServer`.
    #[must_use]
    pub fn with_service(mut self, service: impl ServiceDispatcher<A>) -> Self {
        self.services
            .insert(service.service_name(), Arc::new(service));
        self
    }

    /// Returns the authorizer configured on this router.
    pub fn authorizer(&self) -> &A {
        &self.authorizer
    }

    /// Registers a raw binary stream (such as rev-7 terminal records) under its full method `path`
    /// with a declarative [`AuthPolicy`]. The stream shares the router's authorization, revocation
    /// cancellation, and tracing span pipeline, while owning raw mux framing after authorization.
    pub fn register_raw_stream<F, Fut>(
        &mut self,
        path: &'static str,
        policy: AuthPolicy,
        handler: F,
    ) -> &mut Self
    where
        F: Fn(Arc<MuxStream>, &A::Caller, RpcContext) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        self.raw_streams.insert(
            path,
            RawStreamEntry {
                policy,
                handler: Arc::new(move |stream, caller, ctx| {
                    Box::pin(handler(stream, caller, ctx))
                }),
            },
        );
        self
    }

    /// Serves a single incoming client-opened RPC or raw stream to completion.
    pub async fn dispatch_stream(&self, stream: MuxStream, caller: &A::Caller) {
        let caller_kind = self.authorizer.caller_kind(caller);
        let revocation = self.authorizer.revocation_signal(caller);
        dispatch_rpc_stream(
            stream,
            caller_kind,
            revocation,
            None,
            &|call, raw_stream| self.resolve(call, raw_stream, caller),
        )
        .await;
    }

    /// Serves a single incoming client-opened RPC or raw stream with its per-call cancellation
    /// token derived as a child of `session_token` (`session_token -> rpc_call_token`).
    pub async fn dispatch_stream_with_token(
        &self,
        stream: MuxStream,
        caller: &A::Caller,
        session_token: &CancellationToken,
    ) {
        let caller_kind = self.authorizer.caller_kind(caller);
        let revocation = self.authorizer.revocation_signal(caller);
        dispatch_rpc_stream(
            stream,
            caller_kind,
            revocation,
            Some(session_token),
            &|call, raw_stream| self.resolve(call, raw_stream, caller),
        )
        .await;
    }

    /// Serves incoming client-opened streams on `session` inside an owned [`TaskTracker`] until
    /// `session` closes or `session_token` is cancelled, then cancels `session_token` and awaits
    /// completion of every in-flight RPC stream task before returning.
    pub async fn serve_session(
        self: &Arc<Self>,
        session: MuxSession,
        caller: Arc<A::Caller>,
        session_token: CancellationToken,
    ) {
        let streams = TaskTracker::new();
        let mut cancelled_by_token = false;
        loop {
            tokio::select! {
                biased;
                () = session_token.cancelled() => {
                    cancelled_by_token = true;
                    break;
                }
                accepted = session.accept_stream() => {
                    let Some(stream) = accepted else {
                        break;
                    };
                    let router = Arc::clone(self);
                    let caller = Arc::clone(&caller);
                    let token = session_token.clone();
                    streams.spawn(async move {
                        router.dispatch_stream_with_token(stream, &caller, &token).await;
                    });
                }
            }
        }
        session_token.cancel();
        streams.close();
        if cancelled_by_token {
            if tokio::time::timeout(std::time::Duration::from_millis(250), streams.wait())
                .await
                .is_err()
            {
                session.close("session cancelled");
                streams.wait().await;
            }
        } else {
            streams.wait().await;
        }
    }

    /// Starts dispatching incoming client-opened streams on `session` until the session closes.
    pub fn spawn_dispatch(
        self: &Arc<Self>,
        session: MuxSession,
        caller: Arc<A::Caller>,
    ) -> tokio::task::JoinHandle<()> {
        let router = Arc::clone(self);
        let tracker = TaskTracker::new();
        let handle = tracker.spawn(async move {
            router
                .serve_session(session, caller, CancellationToken::new())
                .await;
        });
        tracker.close();
        handle
    }

    fn resolve(
        &self,
        call: RpcCall,
        raw_stream: &Arc<MuxStream>,
        caller: &A::Caller,
    ) -> Result<Option<ResolvedStream>, Trailer> {
        // The call owns the path, and the dispatcher takes the call.
        let path = call.context.method.clone();
        // Raw streams take precedence over generated services that share a service prefix
        // (e.g. `TerminalService/Records` alongside `TerminalService` RPCs).
        if let Some(raw) = self.raw_streams.get(path.as_str()) {
            authorize_policy(&self.authorizer, raw.policy, caller, call.context.clone())?;
            return Ok(Some(ResolvedStream::Raw((raw.handler)(
                Arc::clone(raw_stream),
                caller,
                call.context,
            ))));
        }
        if let Some((service, method)) = path.rsplit_once('/')
            && let Some(dispatcher) = self.services.get(service)
        {
            return dispatcher
                .dispatch(method, &self.authorizer, caller, call)
                .map(|opt| opt.map(ResolvedStream::Rpc));
        }
        Ok(None)
    }
}
