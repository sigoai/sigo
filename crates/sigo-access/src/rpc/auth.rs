//! RPC authorization and revalidation project the Access decision at the transport edge.

use super::{
    DaemonAuthorizer, LocalOwnerCtx, PublicCtx, RelayDeviceCtx, RuntimeInternalCtx, SessionCaller,
    TrustedRelayCtx, WorkbenchCtx,
};
use sigo_rpc::RpcContext;
use sigo_rpc::{RpcAuthorizer, RpcCapability, StatusCode, Trailer};
use sigo_types::error::codes;
use std::sync::Arc;
use tokio::sync::watch;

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
        self.device
            .require_trusted(&self.access)
            .map_err(Into::into)
    }
}

impl RpcCapability for WorkbenchCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        self.caller
            .require_workbench_access(&self.access)
            .map_err(Into::into)
    }
}

impl RpcCapability for RuntimeInternalCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        match *self {}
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
