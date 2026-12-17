//! Runtime-side port adapters wiring the Layer 3 Model Access and Connectors crates to the
//! Bots store and Runtime activity tracker (ADR-0082 section 3).

use sigo_connectors::ActivityLease as ConnectorsActivityLease;
use sigo_model_access::ActivityLease as ModelAccessActivityLease;
use sigo_types::error::{DomainError, ErrorKind};
use sigo_types::id::BotId;
use sigo_types::time::UnixMs;

use crate::rpc_auth::WorkbenchCtx;
use crate::store::BotStore;
use crate::wake::RuntimeActivityTracker;

/// Narrow `BotExistsPort` adapter backed by the Runtime `BotStore`.
pub(crate) struct BotStoreExistsPort {
    store: BotStore,
}

impl BotStoreExistsPort {
    pub(crate) fn new(store: BotStore) -> Self {
        Self { store }
    }
}

impl sigo_model_access::BotExistsPort for BotStoreExistsPort {
    fn bot_exists(&self, bot_id: &BotId) -> Result<bool, DomainError> {
        self.store
            .get_bot(bot_id.as_str())
            .map(|bot| bot.is_some())
            .map_err(|err| DomainError::new(ErrorKind::Internal, "", err.to_string()))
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
    tracker: RuntimeActivityTracker,
}

impl ConnectorsActivityPort {
    pub(crate) fn new(tracker: RuntimeActivityTracker) -> Self {
        Self { tracker }
    }
}

impl sigo_connectors::ActivityPort for ConnectorsActivityPort {
    fn acquire_lease(&self) -> ConnectorsActivityLease {
        ConnectorsActivityLease::new(self.tracker.acquire_lease())
    }
}

impl sigo_model_access::WorkbenchCall for WorkbenchCtx {}

impl sigo_connectors::WorkbenchCall for WorkbenchCtx {}
