//! Capability contexts: the proof of authorization that a generated handler receives (ADR-0081
//! section 4).

use crate::server::RpcContext;
use crate::wire::Trailer;

/// Proof that one caller passed one [`AuthPolicy`](crate::AuthPolicy).
pub trait RpcCapability: Send + 'static {
    /// Checks again that the caller may make this call.
    ///
    /// The generated dispatcher authorizes a call before it reads the request, and the client decides
    /// when that request arrives. The dispatcher therefore calls this between the two, so a caller
    /// that loses its access while it holds the request back never reaches the handler.
    fn revalidate(&self) -> Result<(), Trailer>;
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
