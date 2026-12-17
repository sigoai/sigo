//! Router for generated services. One instance serves every connection of a process.

use std::collections::HashMap;
use std::sync::Arc;

use sigo_channel::session::MuxStream;

use crate::authorize::RpcAuthorizer;
use crate::server::{MethodTable, RpcCall, RpcHandlerFuture, dispatch_rpc_stream};
use crate::wire::Trailer;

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

/// Generated services by name, with the authorizer that guards them.
///
/// Build it once at startup and share it between connections. A connection adds only its caller.
pub struct RpcRouter<A: RpcAuthorizer> {
    authorizer: A,
    services: HashMap<&'static str, Arc<dyn ServiceDispatcher<A>>>,
}

impl<A: RpcAuthorizer> RpcRouter<A> {
    pub fn new(authorizer: A) -> Self {
        Self {
            authorizer,
            services: HashMap::new(),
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

    /// Serves a single incoming client-opened RPC stream to completion.
    ///
    /// `unmigrated` serves the services that have no generated implementation yet. A method of a
    /// registered service never reaches it.
    pub async fn dispatch_stream(
        &self,
        stream: MuxStream,
        caller: &A::Caller,
        unmigrated: Option<&MethodTable>,
    ) {
        let caller_kind = self.authorizer.caller_kind(caller);
        dispatch_rpc_stream(stream, caller_kind, &|call| {
            self.resolve(call, caller, unmigrated)
        })
        .await;
    }

    fn resolve(
        &self,
        call: RpcCall,
        caller: &A::Caller,
        unmigrated: Option<&MethodTable>,
    ) -> Result<Option<RpcHandlerFuture>, Trailer> {
        // The call owns the path, and the dispatcher takes the call.
        let path = call.context.method.clone();
        if let Some((service, method)) = path.rsplit_once('/')
            && let Some(dispatcher) = self.services.get(service)
        {
            return dispatcher.dispatch(method, &self.authorizer, caller, call);
        }
        Ok(unmigrated.and_then(|methods| methods.resolve(call)))
    }
}
