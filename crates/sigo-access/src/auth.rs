//! Authorization of every generated RPC service of the Host daemon (ADR-0081 section 4).
//!
//! [`DaemonAuthorizer`] is the only place that creates the capability types below. Their fields are
//! private, so a handler that receives one knows that the check has passed.

use std::sync::Arc;

use sigo_rpc::RpcContext;
use sigo_types::error::DomainError;

#[path = "rpc/auth.rs"]
mod rpc_auth;
use sigo_types::id::{DeviceId, WorkbenchSession};

use crate::caller::{RelayDeviceContext, SessionCaller};
use crate::manager::AccessManager;
use sigo_types::peer::PeerCredentials;

/// `AUTH_POLICY_PUBLIC_NEGOTIATION`: any caller, with no trust implied.
pub struct PublicCtx {
    call: RpcContext,
    trusted: bool,
}

/// `AUTH_POLICY_LOCAL_OWNER`: the local owner, over the Unix socket or the loopback workbench.
pub struct LocalOwnerCtx {
    call: RpcContext,
    peer: PeerCredentials,
}

/// `AUTH_POLICY_RELAY_DEVICE`: a device on a Relay channel that may not be trusted.
pub struct RelayDeviceCtx {
    call: RpcContext,
    device: Arc<RelayDeviceContext>,
}

/// `AUTH_POLICY_TRUSTED_RELAY_DEVICE`: a trusted device on a Relay channel.
pub struct TrustedRelayCtx {
    call: RpcContext,
    device: Arc<RelayDeviceContext>,
    access: AccessManager,
}

/// `AUTH_POLICY_WORKBENCH`: the local owner or a trusted device.
pub struct WorkbenchCtx {
    call: RpcContext,
    caller: SessionCaller,
    access: AccessManager,
}

/// `AUTH_POLICY_INTERNAL_RUNTIME`: no caller of the Host daemon can ever have it.
pub enum RuntimeInternalCtx {}

impl PublicCtx {
    pub fn call(&self) -> &RpcContext {
        &self.call
    }

    /// Whether the caller is the local owner or a trusted device. Everyone else may read only what
    /// it needs to negotiate the protocol and to wait for approval.
    pub fn is_trusted(&self) -> bool {
        self.trusted
    }
}

impl LocalOwnerCtx {
    pub fn call(&self) -> &RpcContext {
        &self.call
    }

    pub fn peer(&self) -> &PeerCredentials {
        &self.peer
    }
}

impl sigo_rpc::TerminalOwnerCall for LocalOwnerCtx {
    fn terminal_peer(&self) -> PeerCredentials {
        self.peer.clone()
    }

    fn owner_rpc_context(&self) -> Option<&RpcContext> {
        Some(&self.call)
    }
}

impl sigo_rpc::LocalOwnerCall for LocalOwnerCtx {
    fn rpc_context(&self) -> &RpcContext {
        &self.call
    }

    fn local_peer(&self) -> PeerCredentials {
        self.peer.clone()
    }
}

impl sigo_rpc::TrustedRelayCall for TrustedRelayCtx {
    fn rpc_context(&self) -> &RpcContext {
        &self.call
    }

    fn relay_device_id(&self) -> &DeviceId {
        &self.device.device_id
    }

    fn relay_device_public_key(&self) -> [u8; sigo_channel::limits::POINT_SIZE] {
        self.device.public_key
    }
}

impl RelayDeviceCtx {
    pub fn call(&self) -> &RpcContext {
        &self.call
    }

    pub fn device(&self) -> &Arc<RelayDeviceContext> {
        &self.device
    }
}

impl TrustedRelayCtx {
    pub fn call(&self) -> &RpcContext {
        &self.call
    }

    pub fn device(&self) -> &Arc<RelayDeviceContext> {
        &self.device
    }
}

impl WorkbenchCtx {
    pub fn call(&self) -> &RpcContext {
        &self.call
    }

    pub fn caller(&self) -> &SessionCaller {
        &self.caller
    }
}

impl sigo_rpc::WorkbenchCall for WorkbenchCtx {
    fn is_local_owner(&self) -> bool {
        self.caller.is_local_owner()
    }

    fn rpc_context(&self) -> &RpcContext {
        &self.call
    }

    fn record_activity(&self) {
        if let Some(relay) = self.caller.relay_context() {
            relay.record_activity(&self.access);
        }
    }

    fn session_id(&self) -> WorkbenchSession {
        match &self.caller {
            SessionCaller::Relay(relay) => WorkbenchSession::Relay(relay.device_id.clone()),
            SessionCaller::Local(_) => WorkbenchSession::Local,
        }
    }
}

/// Maps the policies of the `.proto` files onto [`SessionCaller`].
pub struct DaemonAuthorizer {
    access: AccessManager,
    allow_remote_writes: bool,
}

impl DaemonAuthorizer {
    pub fn new(access: AccessManager, allow_remote_writes: bool) -> Self {
        Self {
            access,
            allow_remote_writes,
        }
    }

    /// Checks `AUTH_POLICY_WORKBENCH` for Runtime-forwarded calls without constructing an `RpcContext`.
    pub fn check_workbench(&self, caller: &SessionCaller) -> Result<(), DomainError> {
        caller.require_workbench_access(&self.access)
    }
}
