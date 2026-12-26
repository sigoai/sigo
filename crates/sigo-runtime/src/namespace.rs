//! `bots.sqlite` holds five namespaces with one owner each. Their migration ledgers are checked
//! one by one here, so drift in one of them fails only the services of that namespace.

use std::path::Path;

use sigo_bots::BotsStore;
use sigo_host_state::{DegradedCapability, DegradedCode};
use sigo_rpc::{RpcCall, RpcHandlerFuture, ServiceDispatcher, Trailer};
use sigo_store::{
    MigrationDrift, SchemaPlan, SqliteStore, StoreConfig, StoreError, open_query_only_existing,
    rehearse_and_apply, verify_migration_ledger,
};
use sigo_types::error::DomainError;

use crate::rpc_auth::{DaemonPeer, RuntimeAuthorizer};

pub(crate) const BOTS_DB_FILE: &str = "bots.sqlite";

/// The owner of one namespace, or the drift that keeps it from touching its tables.
#[derive(Clone)]
pub(crate) enum Namespace<T> {
    Ready(T),
    Drifted(MigrationDrift),
}

impl<T> Namespace<T> {
    pub(crate) fn ready(&self) -> Option<&T> {
        match self {
            Self::Ready(owner) => Some(owner),
            Self::Drifted(_) => None,
        }
    }

    /// The owner, or the domain error every call to this namespace returns.
    pub(crate) fn require(&self) -> Result<&T, DomainError> {
        match self {
            Self::Ready(owner) => Ok(owner),
            Self::Drifted(drift) => Err(drift.clone().into()),
        }
    }

    pub(crate) fn drift(&self) -> Option<&MigrationDrift> {
        match self {
            Self::Ready(_) => None,
            Self::Drifted(drift) => Some(drift),
        }
    }

    /// Opens the next stage of the owner; a drifted namespace stays drifted.
    pub(crate) async fn try_map<U, E>(
        self,
        open: impl AsyncFnOnce(T) -> Result<U, E>,
    ) -> Result<Namespace<U>, E> {
        match self {
            Self::Ready(owner) => open(owner).await.map(Namespace::Ready),
            Self::Drifted(drift) => Ok(Namespace::Drifted(drift)),
        }
    }
}

/// Separates drift, which stops one namespace, from the errors that stop the whole Runtime.
fn isolate_drift<T>(result: Result<T, StoreError>) -> Result<Namespace<T>, StoreError> {
    match result {
        Ok(owner) => Ok(Namespace::Ready(owner)),
        Err(StoreError::MigrationDrift(drift)) => {
            tracing::error!(namespace = drift.namespace, version = drift.version, %drift, "Migration drift");
            Ok(Namespace::Drifted(*drift))
        }
        Err(err) => Err(err),
    }
}

/// `bots.sqlite` with every namespace either migrated to this build or known to be drifted.
pub(crate) struct BotsDatabase {
    pub(crate) sqlite: SqliteStore,
    pub(crate) bots: Namespace<BotsStore>,
    pub(crate) model_access: Namespace<()>,
    pub(crate) connectors: Namespace<()>,
    pub(crate) routines: Namespace<()>,
    pub(crate) skills: Namespace<()>,
}

impl BotsDatabase {
    pub(crate) fn open(path: &Path) -> Result<Self, StoreError> {
        let bots = isolate_drift(BotsStore::open_path(path.to_path_buf()))?;
        let sqlite = match bots.ready() {
            Some(store) => store.sqlite().clone(),
            None => SqliteStore::open(path, None, StoreConfig::default())?,
        };
        let [model_access, connectors, routines, skills] = capability_plans().map(|plan| {
            let db_path = path.to_path_buf();
            isolate_drift(sqlite.write(move |conn| {
                rehearse_and_apply(&db_path, conn, &plan)?;
                Ok(())
            }))
        });
        Ok(Self {
            model_access: model_access?,
            connectors: connectors?,
            routines: routines?,
            skills: skills?,
            bots,
            sqlite,
        })
    }

    fn drifts(&self) -> Vec<MigrationDrift> {
        [
            self.bots.drift(),
            self.model_access.drift(),
            self.connectors.drift(),
            self.routines.drift(),
            self.skills.drift(),
        ]
        .into_iter()
        .flatten()
        .cloned()
        .collect()
    }
}

/// Migrates the copy of `bots.sqlite` at `path` the way a Runtime start does, and returns the
/// namespaces that would be unavailable after the upgrade.
pub fn rehearse_bots_store(path: &Path) -> Result<Vec<MigrationDrift>, StoreError> {
    let database = BotsDatabase::open(path)?;
    let drifts = database.drifts();
    database.sqlite.close();
    Ok(drifts)
}

/// Checks the ledger of every namespace in `bots.sqlite` without writing, for the Host daemon,
/// which reports drift while no Runtime runs.
pub(crate) fn drifted_capabilities(state_dir: &Path) -> Vec<DegradedCapability> {
    let path = state_dir.join(BOTS_DB_FILE);
    if !path.exists() {
        return Vec::new();
    }
    // A file that does not open is reported by the daemon's own store check.
    let Ok(conn) = open_query_only_existing(&path, -1024, std::time::Duration::from_millis(500))
    else {
        return Vec::new();
    };
    std::iter::once(sigo_bots::verify_bots_ledger(&path, &conn))
        .chain(
            capability_plans()
                .iter()
                .map(|plan| verify_migration_ledger(&path, &conn, plan)),
        )
        .filter_map(Result::err)
        .filter_map(|err| err.migration_drift().map(degraded_capability))
        .collect()
}

/// Query the Connector namespace without creating a database or opening a writer.
pub(crate) fn inspect_connectors(state_dir: &Path) -> Vec<sigo_connectors::ConnectorDegradation> {
    let path = state_dir.join(BOTS_DB_FILE);
    if !path.exists() {
        return Vec::new();
    }
    let Ok(conn) = open_query_only_existing(&path, -1024, std::time::Duration::from_millis(500))
    else {
        return Vec::new();
    };
    sigo_connectors::ConnectorsServiceState::inspect_connector_degradations(state_dir, &path, &conn)
}

pub(crate) async fn inspect_connectors_async(
    state_dir: &Path,
) -> Vec<sigo_connectors::ConnectorDegradation> {
    let state_dir = state_dir.to_owned();
    let path = state_dir.join(BOTS_DB_FILE);
    sigo_store::store::read_existing_async(
        path.clone(),
        std::time::Duration::from_millis(500),
        move |conn| {
            Ok::<_, StoreError>(
                sigo_connectors::ConnectorsServiceState::inspect_connector_degradations(
                    &state_dir, &path, conn,
                ),
            )
        },
    )
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}

/// The namespaces next to `bots`, which opens through its own store.
fn capability_plans() -> [SchemaPlan; 4] {
    [
        sigo_model_access::schema_plan(),
        sigo_connectors::schema_plan(),
        sigo_routines::schema_plan(),
        sigo_skills::schema_plan(),
    ]
}

fn degraded_capability(drift: &MigrationDrift) -> DegradedCapability {
    DegradedCapability {
        module: format!("{}_store", drift.namespace),
        code: DegradedCode::StoreDegraded,
        message: drift.summary(),
        recovery_action: drift.recovery_action(),
    }
}

/// Stands in for a service whose namespace is drifted: every call fails with the drift.
pub(crate) struct DriftedService {
    service_name: &'static str,
    drift: MigrationDrift,
}

impl DriftedService {
    pub(crate) fn new(service_name: &'static str, drift: &MigrationDrift) -> Self {
        Self {
            service_name,
            drift: drift.clone(),
        }
    }
}

impl ServiceDispatcher<RuntimeAuthorizer> for DriftedService {
    fn service_name(&self) -> &'static str {
        self.service_name
    }

    fn dispatch(
        &self,
        _method: &str,
        _authorizer: &RuntimeAuthorizer,
        _caller: &DaemonPeer,
        _call: RpcCall,
    ) -> Result<Option<RpcHandlerFuture>, Trailer> {
        Err(DomainError::from(self.drift.clone()).into())
    }
}
