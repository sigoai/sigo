//! Authorization of every generated RPC service hosted inside `sigo-runtime` (ADR-0081).
//!
//! `sigo-runtime` accepts connections solely over the inherited private Unix socketpair created by
//! `sigo-daemon`. `sigo-daemon` enforces external workbench authorization before forwarding
//! external RPCs, so `RuntimeAuthorizer` admits `AUTH_POLICY_WORKBENCH` and
//! `AUTH_POLICY_INTERNAL_RUNTIME` from [`DaemonPeer`] and refuses every other policy.

use sigo_rpc::{RpcAuthorizer, RpcCapability, RpcContext, StatusCode, Trailer, WorkbenchCall};
use sigo_types::error::codes;

/// The sole peer on the inherited private Unix socketpair: the parent `Host daemon`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct DaemonPeer;

/// `AUTH_POLICY_PUBLIC_NEGOTIATION`: unreachable inside `sigo-runtime`.
pub(crate) enum PublicCtx {}

/// `AUTH_POLICY_LOCAL_OWNER`: unreachable inside `sigo-runtime`.
pub(crate) enum LocalOwnerCtx {}

/// `AUTH_POLICY_RELAY_DEVICE`: unreachable inside `sigo-runtime`.
pub(crate) enum RelayDeviceCtx {}

/// `AUTH_POLICY_TRUSTED_RELAY_DEVICE`: unreachable inside `sigo-runtime`.
pub(crate) enum TrustedRelayCtx {}

/// `AUTH_POLICY_WORKBENCH`: forwarded from `Host daemon` after workbench authorization.
pub(crate) struct WorkbenchCtx {
    call: RpcContext,
}

/// `AUTH_POLICY_INTERNAL_RUNTIME`: private control RPC sent by `Host daemon`.
pub(crate) struct RuntimeInternalCtx {
    call: RpcContext,
}

impl RuntimeInternalCtx {
    pub(crate) fn call(&self) -> &RpcContext {
        &self.call
    }
}

impl WorkbenchCall for WorkbenchCtx {
    fn rpc_context(&self) -> &RpcContext {
        &self.call
    }

    fn record_activity(&self) {}

    fn session_id(&self) -> sigo_types::id::WorkbenchSession {
        sigo_types::id::WorkbenchSession::Runtime
    }
}

impl RpcCapability for PublicCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        match *self {}
    }
}

impl RpcCapability for LocalOwnerCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        match *self {}
    }
}

impl RpcCapability for RelayDeviceCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        match *self {}
    }
}

impl RpcCapability for TrustedRelayCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        match *self {}
    }
}

impl RpcCapability for WorkbenchCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl RpcCapability for RuntimeInternalCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

/// Maps `.proto` auth policies onto [`DaemonPeer`] inside the `sigo-runtime` process.
pub(crate) struct RuntimeAuthorizer;

fn unsupported_policy() -> Trailer {
    Trailer::error(
        StatusCode::PermissionDenied,
        codes::PERMISSION_DENIED,
        "This RPC policy is not served by the Runtime process.",
    )
}

impl RpcAuthorizer for RuntimeAuthorizer {
    type Caller = DaemonPeer;
    type PublicCtx = PublicCtx;
    type LocalOwnerCtx = LocalOwnerCtx;
    type RelayDeviceCtx = RelayDeviceCtx;
    type TrustedRelayCtx = TrustedRelayCtx;
    type WorkbenchCtx = WorkbenchCtx;
    type RuntimeInternalCtx = RuntimeInternalCtx;

    fn caller_kind(&self, _caller: &DaemonPeer) -> &'static str {
        "daemon"
    }

    fn authorize_public(
        &self,
        _caller: &DaemonPeer,
        _context: RpcContext,
    ) -> Result<PublicCtx, Trailer> {
        Err(unsupported_policy())
    }

    fn authorize_local_owner(
        &self,
        _caller: &DaemonPeer,
        _context: RpcContext,
    ) -> Result<LocalOwnerCtx, Trailer> {
        Err(unsupported_policy())
    }

    fn authorize_relay_device(
        &self,
        _caller: &DaemonPeer,
        _context: RpcContext,
    ) -> Result<RelayDeviceCtx, Trailer> {
        Err(unsupported_policy())
    }

    fn authorize_trusted_relay(
        &self,
        _caller: &DaemonPeer,
        _context: RpcContext,
    ) -> Result<TrustedRelayCtx, Trailer> {
        Err(unsupported_policy())
    }

    fn authorize_workbench(
        &self,
        _caller: &DaemonPeer,
        context: RpcContext,
    ) -> Result<WorkbenchCtx, Trailer> {
        Ok(WorkbenchCtx { call: context })
    }

    fn authorize_runtime_internal(
        &self,
        _caller: &DaemonPeer,
        context: RpcContext,
    ) -> Result<RuntimeInternalCtx, Trailer> {
        Ok(RuntimeInternalCtx { call: context })
    }

    fn authorize_remote_write(&self, _caller: &DaemonPeer) -> Result<(), Trailer> {
        Ok(())
    }
}
