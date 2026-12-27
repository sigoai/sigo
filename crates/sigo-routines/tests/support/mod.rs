//! A client of the Routines RPC service over an in-memory session, on an unlinked Environment.

use std::sync::Arc;

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::routines::v1::{RoutinesServiceClient, RoutinesServiceServer};
use sigo_routines::{RoutinesRpc, RoutinesServiceState};
use sigo_rpc::{
    RpcAuthorizer, RpcCapability, RpcClient, RpcContext, RpcRouter, StatusCode, Trailer,
};
use sigo_service_client::{RelayIdentity, RelayOperation, RuntimeRelay, ServiceResult};
use sigo_types::{BoxFuture, secret::SecretString};
use tokio::sync::watch;

pub(crate) struct Unlinked;

impl RuntimeRelay for Unlinked {
    fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
        Box::pin(async { Ok(None) })
    }

    fn authorize(
        &self,
        _: RelayIdentity,
        _: RelayOperation,
        _: [u8; 32],
    ) -> BoxFuture<'_, ServiceResult<SecretString>> {
        unreachable!("an unlinked Environment cannot authorize requests")
    }
}

#[derive(Clone)]
struct TestCaller {
    revocation: watch::Receiver<bool>,
}

struct Capability {
    context: RpcContext,
    revocation: watch::Receiver<bool>,
}

impl RpcCapability for Capability {
    fn revalidate(&self) -> Result<(), Trailer> {
        if *self.revocation.borrow() {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                "session_required",
                "Access was revoked.",
            ));
        }
        Ok(())
    }
}

impl sigo_rpc::WorkbenchCall for Capability {
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }
    fn record_activity(&self) {}
    fn session_id(&self) -> sigo_types::id::WorkbenchSession {
        sigo_types::id::WorkbenchSession::Local
    }
}

struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = TestCaller;
    type PublicCtx = Capability;
    type LocalOwnerCtx = Capability;
    type RelayDeviceCtx = Capability;
    type TrustedRelayCtx = Capability;
    type WorkbenchCtx = Capability;
    type RuntimeInternalCtx = Capability;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }
    fn revocation_signal(&self, caller: &Self::Caller) -> Option<watch::Receiver<bool>> {
        Some(caller.revocation.clone())
    }
    fn authorize_public(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(Capability {
            context,
            revocation: caller.revocation.clone(),
        })
    }
    fn authorize_local_owner(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_relay_device(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_trusted_relay(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_workbench(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_runtime_internal(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

pub(crate) fn rpc_client(state: &RoutinesServiceState) -> RoutinesServiceClient {
    let (_revocation, revocation_rx) = watch::channel(false);
    let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let router = Arc::new(
        RpcRouter::new(TestAuthorizer).with_service(RoutinesServiceServer::new(RoutinesRpc::new(
            Arc::new(state.clone()),
        ))),
    );
    router.spawn_dispatch(
        server_session,
        Arc::new(TestCaller {
            revocation: revocation_rx,
        }),
    );
    RoutinesServiceClient::new(RpcClient::new(client_session))
}
