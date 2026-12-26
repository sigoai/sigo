use sigo_rpc::{RpcAuthorizer, RpcCapability, RpcContext, StatusCode, Trailer};
use sigo_types::error::codes;

/// This peer is constructed only for the child end of the inherited socketpair.
pub(super) struct RuntimePeer;

pub(super) enum Denied {}

impl RpcCapability for Denied {
    fn revalidate(&self) -> Result<(), Trailer> {
        match *self {}
    }
}

impl RpcCapability for RuntimePeer {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

fn denied() -> Trailer {
    Trailer::error(
        StatusCode::PermissionDenied,
        codes::PERMISSION_DENIED,
        "Only Runtime control calls are available on this channel.",
    )
}

impl RpcAuthorizer for RuntimePeer {
    type Caller = Self;
    type PublicCtx = Denied;
    type LocalOwnerCtx = Denied;
    type RelayDeviceCtx = Denied;
    type TrustedRelayCtx = Denied;
    type WorkbenchCtx = Denied;
    type RuntimeInternalCtx = Self;

    fn caller_kind(&self, _: &Self) -> &'static str {
        "runtime"
    }

    fn authorize_public(&self, _: &Self, _: RpcContext) -> Result<Denied, Trailer> {
        Err(denied())
    }

    fn authorize_local_owner(&self, _: &Self, _: RpcContext) -> Result<Denied, Trailer> {
        Err(denied())
    }

    fn authorize_relay_device(&self, _: &Self, _: RpcContext) -> Result<Denied, Trailer> {
        Err(denied())
    }

    fn authorize_trusted_relay(&self, _: &Self, _: RpcContext) -> Result<Denied, Trailer> {
        Err(denied())
    }

    fn authorize_workbench(&self, _: &Self, _: RpcContext) -> Result<Denied, Trailer> {
        Err(denied())
    }

    fn authorize_runtime_internal(&self, _: &Self, _: RpcContext) -> Result<Self, Trailer> {
        Ok(Self)
    }

    fn authorize_remote_write(&self, _: &Self) -> Result<(), Trailer> {
        Err(denied())
    }
}
