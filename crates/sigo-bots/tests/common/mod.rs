#![allow(
    dead_code,
    reason = "shared by several test targets; each target uses a different subset"
)]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use sigo_bots::{ActivityLease, ActivityPort, BotsServiceState, BotsStore, Config};
use sigo_rpc::{RpcAuthorizer, RpcCapability, RpcContext, StatusCode, Trailer, WorkbenchCall};
use sigo_types::time::{FakeClock, SystemClock, UnixMs};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

struct LeaseGuard {
    active: Arc<AtomicUsize>,
}

impl Drop for LeaseGuard {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Clone)]
pub(crate) struct FakeActivity {
    active: Arc<AtomicUsize>,
}

impl FakeActivity {
    pub(crate) fn new() -> Self {
        Self {
            active: Arc::new(AtomicUsize::new(0)),
        }
    }

    pub(crate) fn active_leases(&self) -> usize {
        self.active.load(Ordering::SeqCst)
    }
}

impl ActivityPort for FakeActivity {
    fn acquire_lease(&self) -> ActivityLease {
        self.active.fetch_add(1, Ordering::SeqCst);
        Box::new(LeaseGuard {
            active: Arc::clone(&self.active),
        })
    }
}

pub(crate) struct SavedSocket(pub Option<PathBuf>);

impl sigo_bots::SavedCoreSelectionPort for SavedSocket {
    fn saved_core_socket(
        &self,
    ) -> sigo_types::BoxFuture<'_, sigo_service_client::ServiceResult<Option<PathBuf>>> {
        Box::pin(async { Ok(self.0.clone()) })
    }
}

pub(crate) async fn open_state(
    state_dir: &Path,
    environment_id: &str,
    environment_name: Option<&str>,
    activity: &FakeActivity,
    clock: Option<Arc<FakeClock>>,
    saved: SavedSocket,
) -> Arc<BotsServiceState> {
    let store = BotsStore::open_in_state_dir(state_dir).await.unwrap();
    let mut config = Config::new(
        state_dir,
        environment_id.parse().unwrap(),
        environment_name.map(ToOwned::to_owned),
        store,
        Arc::new(activity.clone()),
        CancellationToken::new(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(saved),
    );
    if let Some(clock) = clock {
        config = config.with_clock(clock);
    } else {
        config = config.with_clock(Arc::new(SystemClock));
    }
    Arc::new(BotsServiceState::open(config).await.unwrap())
}

#[derive(Clone)]
pub(crate) struct TestCaller {
    pub revocation: watch::Receiver<bool>,
}

pub(crate) struct Capability {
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

impl WorkbenchCall for Capability {
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }

    fn record_activity(&self) {}

    fn session_id(&self) -> sigo_types::id::WorkbenchSession {
        sigo_types::id::WorkbenchSession::Local
    }
}

pub(crate) struct TestAuthorizer;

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

pub(crate) fn clock() -> Arc<FakeClock> {
    Arc::new(FakeClock::new(UnixMs(1_760_000_000_000)))
}
