//! Constructor-injected narrow ports, configuration, and authorization capability contract.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_rpc::RpcCapability;
use sigo_types::BoxFuture;
use sigo_types::id::EnvironmentId;
use sigo_types::time::{Clock, SystemClock};
use tokio_util::task::TaskTracker;

use crate::catalog::{self, CatalogEntry};

/// Opaque lease guard keeping the Runtime process alive while a long-running handler runs.
pub struct ActivityLease {
    _inner: Box<dyn Send + Sync>,
}

impl ActivityLease {
    pub fn new<T: Send + Sync + 'static>(inner: T) -> Self {
        Self {
            _inner: Box::new(inner),
        }
    }
}

/// Narrow port for Runtime activity leases.
pub trait ActivityPort: Send + Sync {
    fn acquire_lease(&self) -> ActivityLease;
}

/// The Sigo service that sends the browser back after a sign-in and names Sigo to other services.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountService {
    /// Without a slash at the end.
    pub origin: String,
    /// Sigo's own service. Any other one may be out of reach for the services an owner signs in to,
    /// so there the Host daemon registers itself.
    pub official: bool,
}

/// Narrow port for the account service of this computer, which changes when the owner links it to
/// another one.
pub trait AccountServicePort: Send + Sync {
    fn current(&self) -> BoxFuture<'_, AccountService>;
}

/// The limit that the plan of the owner sets (ADR-0046).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddedServerPlan {
    /// Name of the plan, as the owner knows it.
    pub name: String,
    /// How many servers the owner may add by address. Services of the catalog do not count.
    pub servers: u32,
}

/// Narrow port for the plan of the owner.
pub trait PlanPort: Send + Sync {
    /// `None` sets no limit.
    fn added_servers(&self) -> BoxFuture<'_, Option<AddedServerPlan>>;
}

/// Allows everything, as Workspaces do, until there are subscriptions that set a plan.
struct NoPlan;

impl PlanPort for NoPlan {
    fn added_servers(&self) -> BoxFuture<'_, Option<AddedServerPlan>> {
        Box::pin(std::future::ready(None))
    }
}

/// Authorization capability used by the generated `ConnectorsService` implementation.
pub trait WorkbenchCall: RpcCapability + Sync {}

/// Construction-time configuration for the Connectors service.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub environment_id: EnvironmentId,
    pub clock: Arc<dyn Clock>,
    pub tasks: TaskTracker,
    pub catalog: Vec<CatalogEntry>,
    pub account_service: Arc<dyn AccountServicePort>,
    pub plan: Arc<dyn PlanPort>,
}

impl Config {
    pub fn new(
        environment_id: EnvironmentId,
        state_dir: PathBuf,
        tasks: TaskTracker,
        account_service: Arc<dyn AccountServicePort>,
    ) -> Self {
        Self {
            state_dir,
            environment_id,
            clock: Arc::new(SystemClock),
            tasks,
            catalog: catalog::bundled(),
            account_service,
            plan: Arc::new(NoPlan),
        }
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    pub fn with_plan(mut self, plan: Arc<dyn PlanPort>) -> Self {
        self.plan = plan;
        self
    }

    /// Replaces the catalog of this release, so a test can point it at a fake service.
    pub fn with_catalog(mut self, catalog: Vec<CatalogEntry>) -> Self {
        self.catalog = catalog;
        self
    }
}
