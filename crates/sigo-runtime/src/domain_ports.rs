//! Runtime-side port adapters wiring the Layer 3 Model Access and Connectors crates to the
//! Bots store and Runtime activity tracker (ADR-0082 section 3).

use std::path::Path;
use std::sync::Arc;

use sigo_access::OfflineAccess;
use sigo_bots::BotsStore;
use sigo_connectors::{AccountService, ActivityLease as ConnectorsActivityLease};
use sigo_model_access::ActivityLease as ModelAccessActivityLease;
use sigo_service_client::{DEFAULT_SERVICE_ORIGIN, RuntimeRelay, ServiceOrigin};
use sigo_types::BoxFuture;
use sigo_types::error::{DomainError, IntoDomainError};
use sigo_types::id::BotId;
use sigo_types::time::UnixMs;

use crate::namespace::Namespace;
use crate::rpc_auth::WorkbenchCtx;
use crate::wake::RuntimeActivityTracker;

/// Narrow `BotExistsPort` adapter backed by the Runtime `BotsStore`.
pub(crate) struct BotStoreExistsPort {
    store: Namespace<BotsStore>,
}

impl BotStoreExistsPort {
    pub(crate) fn new(store: Namespace<BotsStore>) -> Self {
        Self { store }
    }
}

impl sigo_model_access::BotExistsPort for BotStoreExistsPort {
    fn bot_exists<'a>(&'a self, bot_id: &'a BotId) -> BoxFuture<'a, Result<bool, DomainError>> {
        Box::pin(async move { self.store.require()?.bot_exists(bot_id).await })
    }
}

/// Adapts the Runtime activity tracker to the Model Access activity port.
pub(crate) struct ModelAccessActivityPort {
    tracker: RuntimeActivityTracker,
}

impl ModelAccessActivityPort {
    pub(crate) fn new(tracker: RuntimeActivityTracker) -> Self {
        Self { tracker }
    }
}

impl sigo_model_access::ActivityPort for ModelAccessActivityPort {
    fn acquire_lease(&self) -> ModelAccessActivityLease {
        ModelAccessActivityLease::new(self.tracker.acquire_lease())
    }

    fn set_next_wake_at_ms(&self, wake_at: Option<UnixMs>) {
        self.tracker.set_next_wake_at_ms(wake_at.map(|time| time.0));
    }
}

/// Adapts the Runtime activity tracker to the Connectors activity port.
pub(crate) struct ConnectorsActivityPort {
    tracker: Arc<RuntimeActivityTracker>,
}

impl ConnectorsActivityPort {
    pub(crate) fn new(tracker: RuntimeActivityTracker) -> Self {
        Self {
            tracker: Arc::new(tracker),
        }
    }
}

impl sigo_connectors::ActivityPort for ConnectorsActivityPort {
    fn acquire_lease(&self) -> ConnectorsActivityLease {
        ConnectorsActivityLease::new(self.tracker.acquire_lease())
    }
}

/// The account service that this computer is linked to, or the default one without a link: the way
/// back from a sign-in needs no account.
pub(crate) struct LinkedAccountService {
    host: Arc<dyn RuntimeRelay>,
}

impl LinkedAccountService {
    pub(crate) fn new(host: Arc<dyn RuntimeRelay>) -> Self {
        Self { host }
    }
}

impl sigo_connectors::AccountServicePort for LinkedAccountService {
    fn current(&self) -> BoxFuture<'_, AccountService> {
        Box::pin(async move {
            let linked = self.host.linked_identity().await.ok().flatten();
            let origin = linked
                .map(|identity| identity.service_origin)
                .or_else(|| ServiceOrigin::from_env().ok())
                .map_or_else(
                    || DEFAULT_SERVICE_ORIGIN.to_owned(),
                    |origin| origin.as_str().to_owned(),
                );
            AccountService {
                official: origin == DEFAULT_SERVICE_ORIGIN,
                origin,
            }
        })
    }
}

/// Reads the revocation epoch that the Host daemon and the CLI advance in `access.sqlite`.
pub(crate) struct AccessRevocationEpoch {
    access: OfflineAccess,
}

impl AccessRevocationEpoch {
    pub(crate) fn new(state_dir: &Path) -> Self {
        Self {
            access: OfflineAccess::new(sigo_access::Config::new(state_dir)),
        }
    }
}

impl sigo_bots::RevocationEpochPort for AccessRevocationEpoch {
    fn revocation_epoch(&self) -> BoxFuture<'_, Result<i64, DomainError>> {
        Box::pin(async move {
            self.access
                .revocation_epoch_async()
                .await
                .map_err(IntoDomainError::into_domain_error)
        })
    }
}

impl sigo_model_access::WorkbenchCall for WorkbenchCtx {}

impl sigo_connectors::WorkbenchCall for WorkbenchCtx {}
