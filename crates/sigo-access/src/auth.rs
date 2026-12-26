//! Authorization of every generated RPC service of the Host daemon (ADR-0081 section 4).
//!
//! [`DaemonAuthorizer`] is the only place that creates the capability types below. Their fields are
//! private, so a handler that receives one knows that the check has passed.

use std::sync::Arc;

use sigo_rpc::{RpcAuthorizer, RpcCapability, RpcContext, StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::id::{DeviceId, WorkbenchSession};
use tokio::sync::watch;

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

impl RpcCapability for PublicCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl RpcCapability for LocalOwnerCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        // The credentials of a local connection never change.
        Ok(())
    }
}

impl RpcCapability for RelayDeviceCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        // The policy admits untrusted devices, so there is no trust to lose.
        Ok(())
    }
}

impl RpcCapability for TrustedRelayCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        self.device.require_trusted(&self.access)
    }
}

impl RpcCapability for WorkbenchCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        self.caller.require_workbench_access(&self.access)
    }
}

impl RpcCapability for RuntimeInternalCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        match *self {}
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
    pub fn check_workbench(&self, caller: &SessionCaller) -> Result<(), Trailer> {
        caller.require_workbench_access(&self.access)
    }
}

impl RpcAuthorizer for DaemonAuthorizer {
    type Caller = SessionCaller;
    type PublicCtx = PublicCtx;
    type LocalOwnerCtx = LocalOwnerCtx;
    type RelayDeviceCtx = RelayDeviceCtx;
    type TrustedRelayCtx = TrustedRelayCtx;
    type WorkbenchCtx = WorkbenchCtx;
    type RuntimeInternalCtx = RuntimeInternalCtx;

    fn caller_kind(&self, caller: &SessionCaller) -> &'static str {
        caller.kind()
    }

    fn revocation_signal(&self, caller: &SessionCaller) -> Option<watch::Receiver<bool>> {
        caller
            .relay_context()
            .and_then(|relay| relay.revocation_receiver())
    }

    fn authorize_public(
        &self,
        caller: &SessionCaller,
        context: RpcContext,
    ) -> Result<PublicCtx, Trailer> {
        Ok(PublicCtx {
            call: context,
            trusted: caller.is_authorized_workbench_caller(&self.access),
        })
    }

    fn authorize_local_owner(
        &self,
        caller: &SessionCaller,
        context: RpcContext,
    ) -> Result<LocalOwnerCtx, Trailer> {
        let peer = caller.require_owner_peer()?.clone();
        Ok(LocalOwnerCtx {
            call: context,
            peer,
        })
    }

    fn authorize_relay_device(
        &self,
        caller: &SessionCaller,
        context: RpcContext,
    ) -> Result<RelayDeviceCtx, Trailer> {
        let device = Arc::clone(caller.require_relay_device()?);
        Ok(RelayDeviceCtx {
            call: context,
            device,
        })
    }

    fn authorize_trusted_relay(
        &self,
        caller: &SessionCaller,
        context: RpcContext,
    ) -> Result<TrustedRelayCtx, Trailer> {
        let device = Arc::clone(caller.require_trusted_relay_device(&self.access)?);
        Ok(TrustedRelayCtx {
            call: context,
            device,
            access: self.access.clone(),
        })
    }

    fn authorize_workbench(
        &self,
        caller: &SessionCaller,
        context: RpcContext,
    ) -> Result<WorkbenchCtx, Trailer> {
        self.check_workbench(caller)?;
        Ok(WorkbenchCtx {
            call: context,
            caller: caller.clone(),
            access: self.access.clone(),
        })
    }

    fn authorize_runtime_internal(
        &self,
        _caller: &SessionCaller,
        _context: RpcContext,
    ) -> Result<RuntimeInternalCtx, Trailer> {
        Err(Trailer::error(
            StatusCode::PermissionDenied,
            codes::PERMISSION_DENIED,
            "Only the Host daemon may call this procedure.",
        ))
    }

    fn authorize_remote_write(&self, caller: &SessionCaller) -> Result<(), Trailer> {
        if matches!(caller, SessionCaller::Relay(_)) && !self.allow_remote_writes {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::REMOTE_WRITE_DISABLED,
                "Remote writes are turned off on this Computer.",
            ));
        }
        Ok(())
    }
}
