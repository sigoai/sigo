//! Capability contexts: the proof of authorization that a generated handler receives (ADR-0081
//! section 4).

use sigo_types::error::codes;
use sigo_types::id::{DeviceId, WorkbenchSession};
use sigo_types::peer::PeerCredentials;
use tokio::sync::watch;

use crate::server::RpcContext;
use crate::wire::{AuthPolicy, StatusCode, Trailer};

/// Proof that one caller passed one [`AuthPolicy`](crate::AuthPolicy).
pub trait RpcCapability: Send + 'static {
    /// Checks again that the caller may make this call.
    ///
    /// The generated dispatcher authorizes a call before it reads the request, and the client decides
    /// when that request arrives. The dispatcher therefore calls this between the two, so a caller
    /// that loses its access while it holds the request back never reaches the handler.
    fn revalidate(&self) -> Result<(), Trailer>;
}

/// Capability context used by Workbench services that need the RPC context and session hooks.
pub trait WorkbenchCall: RpcCapability + Sync {
    /// True only for the local OS owner on the local Unix socket.
    fn is_local_owner(&self) -> bool {
        false
    }

    fn rpc_context(&self) -> &RpcContext;
    fn record_activity(&self);
    fn session_id(&self) -> WorkbenchSession;
}

/// Capability context that hands its peer identity to a terminal approval port.
pub trait TerminalOwnerCall {
    fn terminal_peer(&self) -> PeerCredentials;

    /// RPC context of this Local-owner call, when the capability carries one.
    fn owner_rpc_context(&self) -> Option<&RpcContext> {
        None
    }
}

/// Capability context for `AUTH_POLICY_LOCAL_OWNER` handlers that need the call context or peer.
pub trait LocalOwnerCall: RpcCapability + Sync {
    fn rpc_context(&self) -> &RpcContext;
    fn local_peer(&self) -> PeerCredentials;
}

/// Capability context for `AUTH_POLICY_TRUSTED_RELAY_DEVICE` handlers that need their own context
/// and authenticated device identity.
pub trait TrustedRelayCall: RpcCapability + Sync {
    fn rpc_context(&self) -> &RpcContext;
    fn relay_device_id(&self) -> &DeviceId;
    fn relay_device_public_key(&self) -> [u8; sigo_channel::limits::POINT_SIZE];
}

/// Turns a caller into the capability that the policy of a method requires, or rejects the call.
///
/// Every policy has its own context type, and a generated handler takes that type as its first
/// argument, so a handler cannot run, or even compile, behind a weaker check.
///
/// The methods are synchronous and must not block. A rejected call is never boxed and its request is
/// never read.
pub trait RpcAuthorizer: Send + Sync + 'static {
    /// Who is on the other side of a connection. It does not change between calls.
    type Caller: Send + Sync + 'static;

    type PublicCtx: RpcCapability;
    type LocalOwnerCtx: RpcCapability;
    type RelayDeviceCtx: RpcCapability;
    type TrustedRelayCtx: RpcCapability;
    type WorkbenchCtx: RpcCapability;
    type RuntimeInternalCtx: RpcCapability;

    /// Kind of peer for the tracing span, such as `local` or `relay`. Never an identity.
    fn caller_kind(&self, caller: &Self::Caller) -> &'static str;

    /// Optional revocation signal for `caller`. When the watched value becomes `true`, every active
    /// call and raw stream of this caller is cancelled immediately.
    fn revocation_signal(&self, _caller: &Self::Caller) -> Option<watch::Receiver<bool>> {
        None
    }

    fn authorize_public(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer>;

    fn authorize_local_owner(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer>;

    fn authorize_relay_device(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer>;

    fn authorize_trusted_relay(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer>;

    fn authorize_workbench(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer>;

    fn authorize_runtime_internal(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer>;

    /// Extra check for a method with `requires_remote_write`, after its policy has passed.
    fn authorize_remote_write(&self, caller: &Self::Caller) -> Result<(), Trailer>;
}

/// Checks `caller` against a declarative [`AuthPolicy`] using `authorizer`.
pub(crate) fn authorize_policy<A: RpcAuthorizer>(
    authorizer: &A,
    policy: AuthPolicy,
    caller: &A::Caller,
    context: RpcContext,
) -> Result<(), Trailer> {
    match policy {
        AuthPolicy::Unspecified => Err(Trailer::error(
            StatusCode::PermissionDenied,
            codes::PERMISSION_DENIED,
            "Unspecified authorization policy.",
        )),
        AuthPolicy::PublicNegotiation => authorizer.authorize_public(caller, context).map(|_| ()),
        AuthPolicy::LocalOwner => authorizer
            .authorize_local_owner(caller, context)
            .map(|_| ()),
        AuthPolicy::RelayDevice => authorizer
            .authorize_relay_device(caller, context)
            .map(|_| ()),
        AuthPolicy::TrustedRelayDevice => authorizer
            .authorize_trusted_relay(caller, context)
            .map(|_| ()),
        AuthPolicy::Workbench => authorizer.authorize_workbench(caller, context).map(|_| ()),
        AuthPolicy::InternalRuntime => authorizer
            .authorize_runtime_internal(caller, context)
            .map(|_| ()),
    }
}
